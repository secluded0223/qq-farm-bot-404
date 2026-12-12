import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

const { version } = require('../../../package.json');
const { getRuntimeConfig } = require('../../config/config');
const { PLATFORM_ADMIN_USERNAME } = require('../../config/tenant-plans');
const { getSchedulerRegistrySnapshot } = require('../../services/scheduler');
const { createModuleLogger } = require('../../services/logger');
const adminStore = require('../../models/admin-store');
const tenantsStore = require('../../models/store/tenants');
const plansStore = require('../../models/store/plans');
const security = require('../../models/auth-security');
const { getActiveWebBuildId } = require('./web-version');

const {
    getClientIp,
    issueToken,
    createAuthRequired,
    createTenantWriteGuard,
    getAccId,
    handleApiError,
} = require('./middleware');

const adminLogger = createModuleLogger('admin');

/** 租户登录失败计数按「用户名」隔离，避免攻击者用别人的用户名把平台管理员一起锁掉。 */
const TENANT_MAX_ATTEMPTS = 5;
const TENANT_LOCK_MS = 15 * 60 * 1000;
const tenantAttempts: Map<string, { count: number; lockedUntil: number }> = new Map();

function checkTenantLock(username: string): { locked: boolean; remainingMs?: number } {
    const record = tenantAttempts.get(username);
    if (!record) return { locked: false };
    if (record.lockedUntil && Date.now() < record.lockedUntil) {
        return { locked: true, remainingMs: record.lockedUntil - Date.now() };
    }
    if (record.lockedUntil && Date.now() >= record.lockedUntil) tenantAttempts.delete(username);
    return { locked: false };
}

function recordTenantFailure(username: string): { locked: boolean; remainingAttempts: number } {
    const record = tenantAttempts.get(username) || { count: 0, lockedUntil: 0 };
    record.count += 1;
    if (record.count >= TENANT_MAX_ATTEMPTS) {
        record.lockedUntil = Date.now() + TENANT_LOCK_MS;
        tenantAttempts.set(username, record);
        return { locked: true, remainingAttempts: 0 };
    }
    tenantAttempts.set(username, record);
    return { locked: false, remainingAttempts: TENANT_MAX_ATTEMPTS - record.count };
}

/**
 * 清掉某个用户名的登录失败计数。
 *
 * 管理员重置密码后必须调用：重置的目的是「让用户能重新进来」，
 * 但如果他之前连错 5 次正处在 15 分钟锁定里，新密码一样用不了。
 */
function clearTenantLoginLock(username: unknown): void {
    const key = String(username || '').trim().toLowerCase();
    if (key) tenantAttempts.delete(key);
}

function tenantAccountCount(tenantId: string): number {
    try {
        const data = require('../../models/store').getAccounts();
        const list: any[] = Array.isArray(data?.accounts) ? data.accounts : [];
        return list.filter(account => String(account?.tenantId || '') === tenantId).length;
    }
    catch {
        return 0;
    }
}

function tenantView(tenant: any): any {
    const isExpired = tenantsStore.isExpired(tenant);
    const isInGrace = isExpired && tenantsStore.isInGrace(tenant);
    // 套餐名来自 data/plans.json，前端不再自己拼 key，自定义套餐也能显示中文名。
    const plan = tenant.plan ? plansStore.getPlan(tenant.plan) : null;
    return {
        role: 'tenant',
        username: tenant.username,
        tenantId: tenant.id,
        tenantName: tenant.name,
        plan: tenant.plan,
        planLabel: plan?.label || null,
        maxAccounts: tenant.maxAccounts,
        accountCount: tenantAccountCount(tenant.id),
        subscribed: tenantsStore.isSubscribed(tenant),
        expiresAt: tenant.expiresAt,
        status: tenant.status,
        isExpired,
        isInGrace,
        readOnly: isExpired,
        mustChangePassword: tenant.mustChangePassword === true,
    };
}

function mountAuthRoutes(app: Application, ctx: AdminContext): void {
    const authRequired = createAuthRequired(ctx);
    const writeGuard = createTenantWriteGuard();

    app.post('/api/login', (req: Request, res: Response) => {
        const { username, password } = req.body || {};
        if (!username || !password) {
            return res.status(401).json({ ok: false, error: '请输入用户名和密码' });
        }

        const clientIp = getClientIp(req);
        const name = String(username).trim();

        // 平台管理员：用户名固定，账号数不限。
        if (name.toLowerCase() === PLATFORM_ADMIN_USERNAME) {
            const result = adminStore.validateAdmin(name, String(password), clientIp);
            if (result?.error) {
                const statusCode = result.error === 'rate_limit' ? 429 : result.error === 'locked' ? 423 : 401;
                adminLogger.warn('登录失败', { username: name, error: result.error, ip: clientIp });
                return res.status(statusCode).json({
                    ok: false,
                    error: result.message,
                    errorType: result.error,
                    remainingMs: result.remainingMs,
                });
            }
            const token = issueToken();
            ctx.tokens.add(token, { role: 'admin', username: result.username });
            adminLogger.info('平台管理员登录成功', { username: result.username, ip: clientIp });
            return res.json({
                ok: true,
                data: {
                    token,
                    role: 'admin',
                    user: {
                        role: 'admin',
                        username: result.username,
                        maxAccounts: -1,
                        accountCount: null,
                        plan: null,
                        subscribed: true,
                        expiresAt: null,
                        status: 'active',
                        isExpired: false,
                        isInGrace: false,
                        readOnly: false,
                    },
                    mustChangePassword: result.mustChangePassword === true,
                },
            });
        }

        // 租户登录：先限流，再查租户，最后验密；任何失败都回同一句文案，避免枚举用户名。
        const rateLimit = security.checkRateLimit(clientIp);
        if (!rateLimit.allowed) {
            return res.status(429).json({ ok: false, error: '请求过于频繁，请稍后再试', errorType: 'rate_limit', remainingMs: rateLimit.remainingMs });
        }
        const lock = checkTenantLock(name.toLowerCase());
        if (lock.locked) {
            return res.status(423).json({
                ok: false,
                error: `登录失败次数过多，请 ${Math.ceil((lock.remainingMs || 0) / 60000)} 分钟后再试`,
                errorType: 'locked',
                remainingMs: lock.remainingMs,
            });
        }

        const tenant = tenantsStore.getTenantByUsername(name);
        const passwordOk = !!tenant && security.verifyPassword(String(password), tenant.passwordHash);
        if (!tenant || !passwordOk) {
            const attempt = recordTenantFailure(name.toLowerCase());
            adminLogger.warn('租户登录失败', { username: name, ip: clientIp });
            if (attempt.locked) {
                return res.status(423).json({
                    ok: false,
                    error: `登录失败次数过多，请 ${Math.ceil(TENANT_LOCK_MS / 60000)} 分钟后再试`,
                    errorType: 'locked',
                });
            }
            return res.status(401).json({
                ok: false,
                error: `用户名或密码错误，剩余尝试次数: ${attempt.remainingAttempts}`,
                errorType: 'invalid_credentials',
            });
        }

        tenantAttempts.delete(name.toLowerCase());

        if (tenant.status === 'disabled') {
            return res.status(403).json({ ok: false, error: '该用户已停用，请联系平台管理员', errorType: 'TENANT_DISABLED' });
        }

        const token = issueToken();
        ctx.tokens.add(token, { role: 'tenant', username: tenant.username, tenantId: tenant.id });
        adminLogger.info('租户登录成功', { username: tenant.username, tenantId: tenant.id, ip: clientIp });
        const view = tenantView(tenant);
        return res.json({
            ok: true,
            data: {
                token,
                role: 'tenant',
                user: view,
                mustChangePassword: view.mustChangePassword,
            },
        });
    });

    app.post('/api/user/change-password', authRequired, async (req: Request, res: Response) => {
        const { oldPassword, newPassword } = req.body || {};
        if (!oldPassword || !newPassword) {
            return res.status(400).json({ ok: false, error: '请提供原密码和新密码' });
        }
        const identity = (req as any).identity;

        if (identity?.kind === 'tenant') {
            const tenant = tenantsStore.getTenant(identity.tenantId);
            if (!tenant) return res.status(404).json({ ok: false, error: '用户不存在' });
            if (!security.verifyPassword(String(oldPassword), tenant.passwordHash)) {
                return res.json({ ok: false, error: '当前密码错误' });
            }
            const validation = security.validatePasswordStrength(String(newPassword));
            if (!validation.valid) {
                return res.json({ ok: false, error: validation.errors.join('；') });
            }
            try {
                tenantsStore.updateTenant(tenant.id, { password: String(newPassword), mustChangePassword: false });
            }
            catch (e: any) {
                return res.json({ ok: false, error: e?.message || '修改失败' });
            }
            ctx.tokens.deleteByTenant(tenant.id);
            try {
                require('./socket').disconnectTenantSockets(ctx, tenant.id);
            }
            catch {
                // socket 未初始化时忽略
            }
            return res.json({ ok: true, message: '密码修改成功，请重新登录' });
        }

        const result = adminStore.changePassword(String(oldPassword), String(newPassword));
        if (result.ok) {
            ctx.tokens.clear();
            ctx.io?.disconnectSockets(true);
        }
        return res.json(result);
    });

    app.use('/api', (req: Request, res: Response, next: any) => {
        if (req.path === '/login' || req.path === '/game-version') return next();
        // 自助注册：用户还没有账号，当然也没有 token，必须免登录。
        if (req.path === '/register') return next();
        // 支付平台的回调与浏览器跳回没有我们的 token，必须免登录：
        // 前者靠签名验真，后者只做跳转不做任何状态变更。
        if (req.path.startsWith('/pay/notify/') || req.path.startsWith('/pay/return/')) return next();
        return authRequired(req, res, (error?: any) => {
            if (error) return next(error);
            return writeGuard(req, res, next);
        });
    });

    app.get('/api/ping', (_req: Request, res: Response) => {
        res.json({ ok: true, data: { ok: true, uptime: process.uptime(), version, webBuildId: getActiveWebBuildId() } });
    });

    app.get('/api/game-version', async (_req: Request, res: Response) => {
        const { clientVersion, wxClientVersion } = getRuntimeConfig();
        const { getServiceSummary } = require('../../session/ipc');
        res.json({ ok: true, clientVersion, wxClientVersion, botVersion: version, serviceSummary: await getServiceSummary() });
    });

    app.get('/api/auth/validate', (_req: Request, res: Response) => {
        res.json({ ok: true, data: { valid: true } });
    });

    app.get('/api/scheduler', async (req: Request, res: Response) => {
        try {
            const id = getAccId(ctx, req);
            if (ctx.provider && typeof ctx.provider.getSchedulerStatus === 'function') {
                const data = await ctx.provider.getSchedulerStatus(id);
                return res.json({ ok: true, data });
            }
            return res.json({
                ok: true,
                data: {
                    runtime: getSchedulerRegistrySnapshot(),
                    worker: null,
                    workerError: 'DataProvider does not support scheduler status',
                },
            });
        } catch (e: any) {
            return handleApiError(res, e);
        }
    });

    app.post('/api/logout', (req: Request, res: Response) => {
        const token = (req as any).adminToken;
        if (token) ctx.tokens.delete(token);
        if (ctx.io && token) {
            for (const socket of ctx.io.sockets.sockets.values()) {
                if (String((socket.data as any).adminToken || '') === String(token)) socket.disconnect(true);
            }
        }
        res.json({ ok: true });
    });

    app.get('/api/user/me', (req: Request, res: Response) => {
        const identity = (req as any).identity;
        if (identity?.kind === 'tenant') {
            const tenant = tenantsStore.getTenant(identity.tenantId);
            if (!tenant) return res.status(404).json({ ok: false, error: '用户不存在' });
            return res.json({ ok: true, data: tenantView(tenant) });
        }
        const info = adminStore.getAdminInfo();
        return res.json({
            ok: true,
            data: {
                role: 'admin',
                username: info.username,
                tenantId: null,
                tenantName: null,
                plan: null,
                maxAccounts: -1,
                accountCount: null,
                subscribed: true,
                expiresAt: null,
                status: 'active',
                isExpired: false,
                isInGrace: false,
                readOnly: false,
                mustChangePassword: info.mustChangePassword === true,
            },
        });
    });
}

module.exports = { mountAuthRoutes, tenantView, clearTenantLoginLock };
