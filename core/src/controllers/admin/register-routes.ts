import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

/**
 * 外部自助注册。
 *
 * 目标是让客户自己建号，不用管理员一个一个手开。注册出来的租户是**未订阅**状态
 * （plan=null / maxAccounts=0），要开通得自己去「套餐」页下单或找管理员发激活码——
 * 这跟后台手工建号的语义完全一致，没有额外给额度。
 *
 * 防护只留真正有用的两层，都不依赖 IP 做业务判定：
 *
 * 1. 全站速率闸。目的不是「防批量注册」，而是防有人拿注册接口打爆 CPU：
 *    createTenant 内部是 pbkdf2Sync（10 万次迭代、同步阻塞事件循环），
 *    几十个并发就能把主线程卡死，全站面板一起不可用。
 * 2. 先粗筛后算哈希。字段缺失、超长在进入 createTenant 之前就拒掉，
 *    不让垃圾请求走到 PBKDF2 那一步。
 *
 * 刻意不做 IP 限流、图形验证码、设备指纹：
 * 秒拨 IP 几毛钱一条、家宽会换、NAT 后面几十个真实客户共用一个出口，
 * 按 IP 做准入既挡不住刷子，又会误伤正常用户。注册本身不给额度，
 * 刷出来也跑不了号，没有收益。
 */

const { createModuleLogger } = require('../../services/logger');
const tenantsStore = require('../../models/store/tenants');
const { getClientIp, issueToken } = require('./middleware');
const { tenantView } = require('./auth-routes');

const adminLogger = createModuleLogger('admin');

/** 全站注册闸门：窗口内最多放行这么多次，超了排队等下一窗口。 */
const REGISTER_WINDOW_MS = 60 * 1000;
const REGISTER_MAX_PER_WINDOW = 60;

/** 与 tenantsStore 的 USERNAME_PATTERN 保持一致，这里只用于「进 PBKDF2 之前」的粗筛。 */
const USERNAME_MAX_LENGTH = 32;
const PASSWORD_MAX_LENGTH = 128;

let windowStart = 0;
let windowCount = 0;

function takeRegisterSlot(now = Date.now()): { allowed: boolean; retryAfterMs: number } {
    if (now - windowStart >= REGISTER_WINDOW_MS) {
        windowStart = now;
        windowCount = 0;
    }
    if (windowCount >= REGISTER_MAX_PER_WINDOW) {
        return { allowed: false, retryAfterMs: Math.max(0, REGISTER_WINDOW_MS - (now - windowStart)) };
    }
    windowCount += 1;
    return { allowed: true, retryAfterMs: 0 };
}

/** createTenant 抛的是带 code 的 Error，这里按语义翻译成 HTTP 状态，别一律 500。 */
function registerError(res: Response, error: any): void {
    const code = String(error?.code || '');
    const message = String(error?.message || '注册失败，请稍后重试');
    if (code === 'CONFLICT') {
        res.status(409).json({ ok: false, error: message, errorType: code });
        return;
    }
    if (code === 'INVALID_ARGUMENT') {
        res.status(400).json({ ok: false, error: message, errorType: code });
        return;
    }
    res.status(500).json({ ok: false, error: message });
}

function mountRegisterRoutes(app: Application, ctx: AdminContext): void {
    app.post('/api/register', (req: Request, res: Response) => {
        const body = (req.body && typeof req.body === 'object') ? req.body : {};
        const username = String(body.username || '').trim();
        const password = String(body.password || '');

        // 1. 全站闸门：超了直接拒，连查库都不做。
        const slot = takeRegisterSlot();
        if (!slot.allowed) {
            return res.status(429).json({
                ok: false,
                error: `注册请求过于频繁，请 ${Math.max(1, Math.ceil(slot.retryAfterMs / 1000))} 秒后重试`,
                errorType: 'rate_limit',
                remainingMs: slot.retryAfterMs,
            });
        }

        // 2. 粗筛。空值、超长在这里就挡住，不进 createTenant、不算 PBKDF2。
        if (!username || !password) {
            return res.status(400).json({ ok: false, error: '请输入用户名和密码', errorType: 'INVALID_ARGUMENT' });
        }
        if (username.length > USERNAME_MAX_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
            return res.status(400).json({ ok: false, error: '用户名或密码过长', errorType: 'INVALID_ARGUMENT' });
        }

        // 3. 建租户：用户名规则、保留字、密码强度、哈希都在 store 里统一把关。
        //    mustChangePassword=false —— 密码是用户自己设的，不该再逼他改一次。
        let tenant: any;
        try {
            tenant = tenantsStore.createTenant({ username, password, mustChangePassword: false });
        }
        catch (error: any) {
            return registerError(res, error);
        }

        // 4. 注册即登录，省掉「注册完再回登录页输一遍」。
        const token = issueToken();
        ctx.tokens.add(token, { role: 'tenant', username: tenant.username, tenantId: tenant.id });
        adminLogger.info('用户自助注册', { username: tenant.username, tenantId: tenant.id, ip: getClientIp(req) });

        res.json({
            ok: true,
            data: {
                token,
                role: 'tenant',
                user: tenantView(tenant),
                // 未订阅是正常起点，不是错误；前端据此决定注册后跳哪。
                mustSubscribe: !tenantsStore.isSubscribed(tenant),
            },
        });
    });
}

module.exports = { mountRegisterRoutes };
