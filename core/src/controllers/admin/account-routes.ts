import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

/**
 * Account CRUD routes, account-logs, logs, and settings routes.
 */

const store = require('../../models/store');
const { addOrUpdateAccount, deleteAccount } = store;
const { findAccountByRef } = require('../../services/account-resolver');
const { updateRuntimeConfig, getRuntimeConfig, getDefaultSystemConfig, getDevicePresets, getTimeZoneOptions } = require('../../config/config');
const { readLedger } = require('../../services/currency-ledger');
const { readFarmLedger, readRanchLedger } = require('../../services/operation-ledger');

const {
    getAccId,
    getScopedAccountIds,
    getScopedAccountList,
    handleApiError,
    getAccountList,
    resolveAccId,
} = require('./middleware');
const { countTenantAccounts } = require('../../services/account-ownership');
const { assertCanAddAccount } = require('../../services/tenant-quota');
const tenantsStore = require('../../models/store/tenants');

/** 凭据只留在服务端：列表接口不回 code / refreshtoken / accesstoken / loginBuffer。 */
function publicAccount(account: any): any {
    if (!account || typeof account !== 'object') return account;
    const { code, refreshtoken, accesstoken, loginBuffer, ...rest } = account;
    return {
        ...rest,
        hasWxCredential: !!String(refreshtoken || '').trim(),
    };
}

function assertQuota(tenantId: string, currentCount: number): void {
    assertCanAddAccount(tenantId, currentCount);
}

/** 同一个游戏号不允许被两个租户同时挂：uin / wxid 全局唯一。 */
function assertCredentialUnique(accounts: any[], uin: string, wxid: string, exceptId: string): void {
    for (const account of accounts) {
        if (!account || String(account.id) === exceptId) continue;
        if (uin && String(account.uin || '') === uin) {
            throw Object.assign(new Error('该游戏账号已被其他用户绑定'), { code: 'CONFLICT' });
        }
        if (wxid && String(account.wxid || '') === wxid) {
            throw Object.assign(new Error('该微信账号已被其他用户绑定'), { code: 'CONFLICT' });
        }
    }
}

/**
 * 微信扫码流程里，后端在签发 Code 时暂存了滚动凭证。
 * 账号提交时按 uin(openid) 取回并挂到账号上，后续启动/保活才有东西可续。
 */
function attachScanCredential(body: any): any {
    const payload = body && typeof body === 'object' ? body : {};
    if (String(payload.platform || '') !== 'wx') return payload;
    if (!String(payload.code || '').trim()) return payload;
    const ref = payload.uin || payload.qq || payload.wxid || payload.openid;
    if (!ref) return payload;
    try {
        const { takeScanCredential } = require('../../services/wx-credential');
        const credential = takeScanCredential(ref);
        if (!credential) return payload;
        return {
            ...payload,
            refreshtoken: credential.refreshtoken,
            accesstoken: credential.accesstoken,
            loginBuffer: credential.loginBuffer,
            expires_in: credential.expires_in,
            expires_at: credential.expires_at,
        };
    } catch {
        return payload;
    }
}

function mountAccountRoutes(app: Application, ctx: AdminContext): void {

    // API: 账号管理（租户只能看到自己名下的账号，凭据字段一律脱敏）
    app.get('/api/accounts', (req: Request, res: Response) => {
        try {
            const full = ctx.provider.getAccounts() || { accounts: [] };
            const scopedIds = new Set(getScopedAccountList(ctx, req).map((account: any) => String(account.id || '')));
            const accounts = (Array.isArray(full.accounts) ? full.accounts : [])
                .filter((account: any) => scopedIds.has(String(account.id || '')))
                .map(publicAccount);
            res.json({ ok: true, data: { ...full, accounts } });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // API: 更新账号备注（兼容旧接口）
    app.post('/api/account/remark', (req: Request, res: Response) => {
        try {
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            const rawRef = body.id || body.accountId || body.uin || req.headers['x-account-id'];
            const accountList = getScopedAccountList(ctx, req);
            const target = findAccountByRef(accountList, rawRef);
            if (!target || !target.id) {
                return res.status(404).json({ ok: false, error: 'Account not found' });
            }

            const remark = String(body.remark !== undefined ? body.remark : body.name || '').trim();
            if (!remark) {
                return res.status(400).json({ ok: false, error: 'Missing remark' });
            }

            const accountId = String(target.id);
            const data = addOrUpdateAccount({ id: accountId, name: remark });
            if (ctx.provider && typeof ctx.provider.setRuntimeAccountName === 'function') {
                ctx.provider.setRuntimeAccountName(accountId, remark);
            }
            if (ctx.provider && ctx.provider.addAccountLog) {
                ctx.provider.addAccountLog('update', `更新账号备注: ${remark}`, accountId, remark);
            }
            res.json({ ok: true, data });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/accounts', (req: Request, res: Response) => {
        try {
            const rawBody = (req.body && typeof req.body === 'object') ? req.body : {};
            const requestedName = typeof rawBody.name === 'string' ? rawBody.name.trim() : '';
            const body = typeof rawBody.name === 'string' ? { ...rawBody, name: requestedName } : rawBody;
            if (!requestedName) {
                return res.status(400).json({ ok: false, error: '账号备注不能为空' });
            }
            const visibleAccounts = getScopedAccountList(ctx, req);
            const remarkMatchedAccount = !body.id && requestedName
                ? visibleAccounts.find((account: any) => String(account.name || '').trim() === requestedName)
                : null;
            const isRemarkRelogin = !!remarkMatchedAccount;
            const updateRef = body.id || (remarkMatchedAccount && remarkMatchedAccount.id) || '';
            const isUpdate = !!updateRef;

            const resolvedUpdateId = isUpdate ? resolveAccId(ctx, updateRef, req) : '';
            if (isUpdate && !resolvedUpdateId) {
                throw Object.assign(new Error('账号不存在'), { code: 'ACCOUNT_NOT_FOUND' });
            }

            // 归属只由服务端决定：租户会话强制写自己的 tenantId；
            // 平台管理员必须在 body 显式指定，未指定则视为未归属（仅平台可见）。
            const identity = (req as any).identity;
            let targetTenantId = '';
            if (identity?.kind === 'tenant') {
                targetTenantId = identity.tenantId;
            }
            else if (rawBody.tenantId !== undefined && String(rawBody.tenantId).trim()) {
                targetTenantId = String(rawBody.tenantId).trim();
                if (!tenantsStore.getTenant(targetTenantId)) {
                    throw Object.assign(new Error('目标用户不存在'), { code: 'INVALID_ARGUMENT' });
                }
            }

            if (!isUpdate && targetTenantId) {
                assertQuota(targetTenantId, countTenantAccounts(targetTenantId, getAccountList(ctx)));
            }
            assertCredentialUnique(
                getAccountList(ctx),
                String(body.uin || ''),
                String(body.wxid || ''),
                isUpdate ? resolvedUpdateId : '',
            );

            const basePayload: any = isUpdate ? { ...body, id: resolvedUpdateId } : { ...body };
            if (!isUpdate && targetTenantId) basePayload.tenantId = targetTenantId;
            // 扫码时后端暂存了 refreshtoken 等续期凭证；账号真正入库时挂上去，之后才能自动续签。
            // 只在带 code 的登录动作里挂，避免单纯改备注时多出字段。
            const payload = attachScanCredential(basePayload);
            let wasRunning = false;
            if (isUpdate && ctx.provider.isAccountRunning) {
                wasRunning = ctx.provider.isAccountRunning(payload.id);
            }

            // 检查是否仅修改了备注信息
            let onlyRemarkChanged = false;
            if (isUpdate) {
                const oldAccounts = ctx.provider.getAccounts();
                const oldAccount = oldAccounts.accounts.find((a: any) => a.id === payload.id);
                if (oldAccount) {
                    // 检查 payload 中是否只包含 id 和 name 字段
                    const payloadKeys = Object.keys(payload);
                    const onlyIdAndName = payloadKeys.length === 2 && payloadKeys.includes('id') && payloadKeys.includes('name');
                    if (onlyIdAndName) {
                        onlyRemarkChanged = true;
                    }
                }
            }

            const data = addOrUpdateAccount(payload);
            if (ctx.provider.addAccountLog) {
                const accountId = isUpdate ? String(payload.id) : String((data.accounts.at(-1) || {}).id || '');
                const accountName = payload.name || '';
                ctx.provider.addAccountLog(
                    isUpdate ? 'update' : 'add',
                    isRemarkRelogin
                        ? `通过备注重新登录账号: ${accountName || accountId}`
                        : isUpdate ? `更新账号: ${accountName || accountId}` : `添加账号: ${accountName || accountId}`,
                    accountId,
                    accountName
                );
            }
            // 如果是新增，自动启动
            if (!isUpdate) {
                const newAcc = data.accounts.at(-1);
                if (newAcc) void Promise.resolve(ctx.provider.startAccount(newAcc.id)).catch(() => {});
            } else if (isRemarkRelogin) {
                // Adding with an existing remark is a relogin operation, including for stopped accounts.
                ctx.provider.restartAccount(payload.id);
            } else if (wasRunning && !onlyRemarkChanged) {
                // 如果是更新，且之前在运行，且不是仅修改备注，则重启
                ctx.provider.restartAccount(payload.id);
            } else if (!onlyRemarkChanged && String(payload.code || '').trim()) {
                // 编辑里重新扫码（带 code）等价于重新登录：账号本来是停的，也要直接拉起来，
                // 否则用户扫完码还得再点一次「启动」。
                void Promise.resolve(ctx.provider.startAccount(payload.id)).catch(() => {});
            }
            res.json({ ok: true, data });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // API: 批量续期微信授权。返回每个账号的结果，前端据此提示成功/失败数量。
    async function refreshWxCredentials(req: Request, res: Response): Promise<void> {
        try {
            const { hasWxCredential, refreshAccountCredential } = require('../../services/wx-credential');
            const accounts = getScopedAccountList(ctx, req);
            const wxAccounts = accounts.filter((account: any) => String(account.platform || '') === 'wx');
            const targetAccounts = wxAccounts.filter((account: any) => hasWxCredential(account));
            if (targetAccounts.length === 0) {
                res.json({
                    ok: false,
                    error: wxAccounts.length === 0 ? '当前没有微信账号' : '没有可续期的微信账号，请重新扫码登录',
                    data: { total: 0, success: 0, failed: 0, skipped: wxAccounts.length },
                });
                return;
            }
            const results: any[] = [];
            for (const account of targetAccounts) {
                const result = await refreshAccountCredential(account.id);
                results.push({
                    accountId: String(account.id),
                    name: result.accountName,
                    ok: result.ok,
                    error: result.ok ? '' : (result.error || '续期失败'),
                });
            }
            const success = results.filter(item => item.ok).length;
            const failed = results.length - success;
            if (ctx.provider.addAccountLog) {
                const detail = results.map(item => `${item.name}${item.ok ? '✓' : '✗'}`).join('、');
                ctx.provider.addAccountLog(failed === 0 ? 'refresh_wx_credentials' : 'refresh_wx_credentials_failed', `续期微信授权：成功 ${success} 个，失败 ${failed} 个（${detail}）`, '', '');
            }
            res.json({
                ok: failed === 0,
                ...(failed > 0 ? { error: `${failed} 个账号续期失败` } : {}),
                data: {
                    total: results.length,
                    success,
                    failed,
                    skipped: wxAccounts.length - targetAccounts.length,
                    results,
                },
            });
        } catch (e: any) {
            handleApiError(res, e);
        }
    }
    app.post('/api/accounts/refresh-wx-credentials', refreshWxCredentials);
    app.post('/api/accounts/refresh-wx-codes', refreshWxCredentials);

    // API: 单账号续期
    app.post('/api/accounts/:id/refresh-wx-credential', async (req: Request, res: Response) => {
        try {
            const { refreshAccountCredential } = require('../../services/wx-credential');
            const accountId = resolveAccId(ctx, req.params.id, req);
            if (!accountId) throw Object.assign(new Error('账号不存在'), { code: 'ACCOUNT_NOT_FOUND' });
            const result = await refreshAccountCredential(accountId);
            res.status(result.ok ? 200 : 400).json({
                ok: result.ok,
                ...(result.ok ? {} : { error: result.error || '续期失败' }),
                data: result,
            });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // API: 一键抓微信小程序 Code（本地 mitmproxy 抓包，阻断握手避免 Code 被消费）
    const wxCodeCapture = require('../../services/wx-code-capture');
    app.post('/api/wx-code/start', async (_req: Request, res: Response) => {
        try {
            const status = await wxCodeCapture.start();
            if (status.phase === 'error') {
                res.status(400).json({ ok: false, error: status.message, data: status });
                return;
            }
            res.json({ ok: true, data: status });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });
    app.get('/api/wx-code/status', (_req: Request, res: Response) => {
        try {
            res.json({ ok: true, data: wxCodeCapture.getStatus() });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });
    app.post('/api/wx-code/cancel', (_req: Request, res: Response) => {
        try {
            res.json({ ok: true, data: wxCodeCapture.cancel() });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.delete('/api/accounts/:id', (req: Request, res: Response) => {
        try {
            const resolvedId = resolveAccId(ctx, req.params.id, req);
            if (!resolvedId) throw Object.assign(new Error('账号不存在'), { code: 'ACCOUNT_NOT_FOUND' });

            const before = ctx.provider.getAccounts();
            const target = findAccountByRef(before.accounts || [], req.params.id);
            ctx.provider.stopAccount(resolvedId);
            const data = deleteAccount(resolvedId);
            if (ctx.provider.addAccountLog) {
                ctx.provider.addAccountLog('delete', `删除账号: ${(target && target.name) || req.params.id}`, resolvedId, target ? target.name : '');
            }
            res.json({ ok: true, data });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // API: 账号日志（租户只能看到自己账号产生的记录）
    app.get('/api/account-logs', (req: Request, res: Response) => {
        try {
            const limit = Number.parseInt(req.query.limit as string) || 100;
            let list: any[] = ctx.provider.getAccountLogs ? ctx.provider.getAccountLogs(Math.max(limit * 4, 200)) : [];
            if (!Array.isArray(list)) list = [];
            const identity = (req as any).identity;
            if (identity?.kind === 'tenant') {
                const ids = new Set(getScopedAccountIds(ctx, req));
                list = list.filter(item => ids.has(String(item?.accountId || ''))).slice(0, limit);
            }
            else {
                list = list.slice(0, limit);
            }

            // 与当前 web 前端保持一致：直接返回数组
            res.json(list);
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // API: 日志
    app.get('/api/logs', (req: Request, res: Response) => {
        const queryAccountIdRaw = (req.query.accountId || '').toString().trim();
        const id = queryAccountIdRaw ? (queryAccountIdRaw === 'all' ? '' : resolveAccId(ctx, queryAccountIdRaw, req)) : getAccId(ctx, req);
        // 如果没有指定账号ID，获取所有账号的日志
        if (!id) {
            const accountIds = getScopedAccountIds(ctx, req);
            const allLogs: any[] = [];
            const options = {
                limit: Number.parseInt(req.query.limit as string) || 100,
                tag: req.query.tag || '',
                module: req.query.module || '',
                event: req.query.event || '',
                keyword: req.query.keyword || '',
                isWarn: req.query.isWarn,
                timeFrom: req.query.timeFrom || '',
                timeTo: req.query.timeTo || '',
            };

            for (const accId of accountIds) {
                const logs = ctx.provider.getLogs(accId, options);
                if (Array.isArray(logs)) {
                    allLogs.push(...logs);
                }
            }

            // 按时间排序并限制数量
            allLogs.sort((a: any, b: any) => (b.time || 0) - (a.time || 0));
            const limitedLogs = allLogs.slice(0, options.limit);

            return res.json({ ok: true, data: limitedLogs });
        }

        // 指定了账号ID且通过权限检查，返回该账号的日志
        const options = {
            limit: Number.parseInt(req.query.limit as string) || 100,
            tag: req.query.tag || '',
            module: req.query.module || '',
            event: req.query.event || '',
            keyword: req.query.keyword || '',
            isWarn: req.query.isWarn,
            timeFrom: req.query.timeFrom || '',
            timeTo: req.query.timeTo || '',
        };
        const list = ctx.provider.getLogs(id, options);
        res.json({ ok: true, data: list });
    });

    // API: 清空当前账号运行日志
    app.delete('/api/logs', (req: Request, res: Response) => {
        const id = getAccId(ctx, req);
        if (!id) return res.status(400).json({ ok: false, error: 'Missing x-account-id' });

        try {
            const data = ctx.provider.clearLogs(id);

            if (ctx.io && ctx.provider && typeof ctx.provider.getLogs === 'function') {
                const accountLogs = ctx.provider.getLogs(id, { limit: 100 });
                ctx.io.to(`account:${id}`).emit('logs:snapshot', {
                    accountId: id,
                    logs: Array.isArray(accountLogs) ? accountLogs : [],
                });

                const identity = (req as any).identity;
                if (identity?.kind === 'tenant') {
                    // 租户只收到自己账号的聚合快照，绝不广播全局日志。
                    const scopedIds = getScopedAccountIds(ctx, req);
                    const merged: any[] = [];
                    for (const accId of scopedIds) {
                        const part = ctx.provider.getLogs(accId, { limit: 100 });
                        if (Array.isArray(part)) merged.push(...part);
                    }
                    merged.sort((a: any, b: any) => Number(b.time || 0) - Number(a.time || 0));
                    ctx.io.to(`tenant:${identity.tenantId}`).emit('logs:snapshot', {
                        accountId: 'all',
                        logs: merged.slice(0, 100),
                    });
                }
                else {
                    const allLogs = ctx.provider.getLogs('', { limit: 100 });
                    ctx.io.to('account:all').emit('logs:snapshot', {
                        accountId: 'all',
                        logs: Array.isArray(allLogs) ? allLogs : [],
                    });
                }
            }

            res.json({ ok: true, data });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // API: 设置页统一保存（单次写入；运行中账号等待 worker revision ACK）
    app.post('/api/settings/save', async (req: Request, res: Response) => {
        const id = getAccId(ctx, req);
        if (!id) {
            return res.status(400).json({ ok: false, error: 'Missing x-account-id' });
        }

        try {
            const data = await ctx.provider.saveSettings(id, req.body || {});
            const unconfirmed = data && data.status === 'unconfirmed';
            res.status(unconfirmed ? 202 : 200).json({
                ok: !unconfirmed,
                saved: !!(data && data.saved),
                stopped: !!(data && data.status === 'stopped'),
                confirmed: !!(data && data.confirmed),
                unconfirmed: !!unconfirmed,
                status: data?.status,
                code: unconfirmed ? data.confirmationError?.code : undefined,
                error: unconfirmed ? (data.confirmationError?.message || '配置已保存，但 worker 尚未确认应用') : undefined,
                data: data || {},
            });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // API: 设置面板主题
    app.post('/api/settings/theme', async (req: Request, res: Response) => {
        try {
            const theme = String((req.body || {}).theme || '');
            const data = await ctx.provider.setUITheme(theme);
            res.json({ ok: true, data: data || {} });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // API: 保存下线提醒配置
    app.post('/api/settings/offline-reminder', async (req: Request, res: Response) => {
        try {
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            const channel = String(body.channel || '').trim().toLowerCase();
            if (channel === 'dingtalk') {
                try {
                    const { buildDingTalkWebhook } = require('../../services/push');
                    buildDingTalkWebhook(body.endpoint, body.token, body.secret);
                } catch (error: any) {
                    return res.status(400).json({ ok: false, error: error?.message || '钉钉 Webhook 地址格式无效' });
                }
            }
            const data = store.setOfflineReminder ? store.setOfflineReminder(body) : {};
            res.json({ ok: true, data: data || {} });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // API: 测试下线提醒推送（不落盘）
    app.post('/api/settings/offline-reminder/test', async (req: Request, res: Response) => {
        try {
            const saved = store.getOfflineReminder ? store.getOfflineReminder() : {};
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            const cfg = { ...(saved || {}), ...body };

            const channel = String(cfg.channel || '').trim().toLowerCase();
            const endpoint = String(cfg.endpoint || '').trim();
            const token = String(cfg.token || '').trim();
            const secret = String(cfg.secret || '').trim();
            const titleBase = String(cfg.title || '账号下线提醒').trim();
            const msgBase = String(cfg.msg || '账号下线').trim();

            if (!channel) {
                return res.status(400).json({ ok: false, error: '推送渠道不能为空' });
            }
            if (channel === 'webhook' && !endpoint) {
                return res.status(400).json({ ok: false, error: 'Webhook 渠道需要填写接口地址' });
            }
            if (channel === 'dingtalk' && !endpoint && !token) {
                return res.status(400).json({ ok: false, error: '钉钉渠道需要填写 Webhook 地址' });
            }
            if (channel !== 'webhook' && channel !== 'dingtalk' && !token) {
                return res.status(400).json({ ok: false, error: '当前推送渠道需要填写 Token' });
            }

            const now = new Date();
            const ts = now.toISOString().replace('T', ' ').slice(0, 19);
            const { sendPushooMessage } = require('../../services/push');
            const ret = await sendPushooMessage({
                channel,
                endpoint,
                token,
                secret,
                title: `${titleBase}（测试）`,
                content: `${msgBase}\n\n这是一条下线提醒测试消息。\n时间: ${ts}`,
            });

            if (!ret) {
                return res.status(400).json({ ok: false, error: '推送失败：无返回结果' });
            }

            const isSuccess = ret.ok ||
                ret.code === 'ok' ||
                ret.code === '0' ||
                String(ret.msg || '').includes('成功') ||
                String(ret.raw?.status || '').toLowerCase() === 'success';

            if (!isSuccess && ret.msg && !String(ret.msg).includes('成功')) {
                return res.status(400).json({ ok: false, error: ret.msg || '推送失败', data: ret });
            }
            return res.json({ ok: true, data: ret, message: ret.msg || '推送成功' });
        } catch (e: any) {
            return handleApiError(res, e);
        }
    });

    // API: 获取配置
    app.get('/api/settings', async (req: Request, res: Response) => {
        try {
            const id = getAccId(ctx, req);
            // 直接从主进程的 store 读取，确保即使账号未运行也能获取配置
            const intervals = id ? store.getIntervals(id) : {};
            const strategy = id ? store.getPlantingStrategy(id) : null;
            const preferredSeed = id ? store.getPreferredSeed(id) : null;
            const friendQuietHours = id ? store.getFriendQuietHours(id) : null;
            const automation = id ? store.getAutomation(id) : {};
            const stealDelaySeconds = id && (typeof store.getStealDelaySeconds === 'function') ? store.getStealDelaySeconds(id) : 0;
            const plantOrderRandom = id && (typeof store.getPlantOrderRandom === 'function') ? store.getPlantOrderRandom(id) : false;
            const plantDelaySeconds = id && (typeof store.getPlantDelaySeconds === 'function') ? store.getPlantDelaySeconds(id) : 0;
            const fertilizerBuyOrganicCount = id && (typeof store.getFertilizerBuyOrganicCount === 'function') ? store.getFertilizerBuyOrganicCount(id) : 0;
            const fertilizerBuyOrganicThresholdHours = id && (typeof store.getFertilizerBuyOrganicThresholdHours === 'function') ? store.getFertilizerBuyOrganicThresholdHours(id) : 10;
            const fertilizerBuyNormalCount = id && (typeof store.getFertilizerBuyNormalCount === 'function') ? store.getFertilizerBuyNormalCount(id) : 0;
            const fertilizerBuyNormalThresholdHours = id && (typeof store.getFertilizerBuyNormalThresholdHours === 'function') ? store.getFertilizerBuyNormalThresholdHours(id) : 10;
            const fertilizerBuyCheckIntervalMinutes = id && (typeof store.getFertilizerBuyCheckIntervalMinutes === 'function') ? store.getFertilizerBuyCheckIntervalMinutes(id) : 30;
            const bagSeedPriority = id && (typeof store.getBagSeedPriority === 'function') ? store.getBagSeedPriority(id) : [];
            const bagSeedMultiLandReservationEnabled = id && (typeof store.getBagSeedMultiLandReservationEnabled === 'function') ? store.getBagSeedMultiLandReservationEnabled(id) : false;
            const bagSeedLandTypes = id && (typeof store.getBagSeedLandTypes === 'function') ? store.getBagSeedLandTypes(id) : {};
            const bagSeedFallbackStrategy = id && (typeof store.getBagSeedFallbackStrategy === 'function') ? store.getBagSeedFallbackStrategy(id) : 'level';
            const autoAcceptFriendMinLevel = id && (typeof store.getAutoAcceptFriendMinLevel === 'function') ? store.getAutoAcceptFriendMinLevel(id) : 0;
            const autoAcceptRequireOwnLevel = id && (typeof store.getAutoAcceptRequireOwnLevel === 'function') ? store.getAutoAcceptRequireOwnLevel(id) : false;
            const autoAcceptHarvestStealEnabled = id && (typeof store.getAutoAcceptHarvestStealEnabled === 'function') ? store.getAutoAcceptHarvestStealEnabled(id) : true;
            const autoAcceptHarvestStealHarvest = id && (typeof store.getAutoAcceptHarvestStealHarvest === 'function') ? store.getAutoAcceptHarvestStealHarvest(id) : 8;
            const autoAcceptHarvestStealSteal = id && (typeof store.getAutoAcceptHarvestStealSteal === 'function') ? store.getAutoAcceptHarvestStealSteal(id) : 1;
            const ui = store.getUI();
            const offlineReminder = store.getOfflineReminder
                ? store.getOfflineReminder()
                : { channel: 'webhook', endpoint: '', token: '', secret: '', title: '账号下线提醒', msg: '账号下线', offlineDeleteSec: 0 };
            res.json({ ok: true, data: { intervals, strategy, preferredSeed, friendQuietHours, automation, stealDelaySeconds, plantOrderRandom, plantDelaySeconds, fertilizerBuyOrganicCount, fertilizerBuyOrganicThresholdHours, fertilizerBuyNormalCount, fertilizerBuyNormalThresholdHours, fertilizerBuyCheckIntervalMinutes, bagSeedPriority, bagSeedMultiLandReservationEnabled, bagSeedLandTypes, bagSeedFallbackStrategy, autoAcceptFriendMinLevel, autoAcceptRequireOwnLevel, autoAcceptHarvestStealEnabled, autoAcceptHarvestStealHarvest, autoAcceptHarvestStealSteal, ui, offlineReminder } });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // API: 获取默认配置
    app.get('/api/settings/default', (_req: Request, res: Response) => {
        try {
            const defaultConfig = store.getDefaultAccountConfig ? store.getDefaultAccountConfig() : null;
            if (!defaultConfig) {
                return res.status(500).json({ ok: false, error: '无法获取默认配置' });
            }
            res.json({ ok: true, data: defaultConfig });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.get('/api/settings/device-presets', (_req: Request, res: Response) => {
        try {
            res.json({ ok: true, data: getDevicePresets() });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.get('/api/settings/system-config', (_req: Request, res: Response) => {
        try {
            res.json({
                ok: true,
                data: {
                    saved: store.getSystemConfig(),
                    default: getDefaultSystemConfig(),
                    current: getRuntimeConfig(),
                    timeZones: getTimeZoneOptions(),
                    loginSettings: store.getLoginSettings
                        ? store.getLoginSettings()
                        : { wechatQrLogin: true, qqQrLogin: false, napCatEndpoint: '', napCatSignature: '' },
                },
            });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    const fallbackLoginSettings = {
        wechatQrLogin: true,
        qqQrLogin: false,
        napCatEndpoint: '',
        napCatSignature: '',
        wxKickoutRelogin: { enabled: false, delayMinutes: 0, dailyLimit: 5, validUntil: '' },
    };

    app.get('/api/settings/login-config', (_req: Request, res: Response) => {
        try {
            const loginSettings = store.getLoginSettings
                ? store.getLoginSettings()
                : fallbackLoginSettings;
            res.json({ ok: true, data: loginSettings });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/settings/login-config', (req: Request, res: Response) => {
        try {
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            const patch: Record<string, any> = {};
            for (const key of ['wechatQrLogin', 'qqQrLogin', 'napCatEndpoint', 'napCatSignature', 'wxKickoutRelogin']) {
                if (Object.hasOwn(body, key)) patch[key] = body[key];
            }
            const loginSettings = store.setLoginSettings
                ? store.setLoginSettings(patch)
                : fallbackLoginSettings;
            res.json({ ok: true, data: loginSettings });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // 微信被踢自动连回状态（只读）。当前后端未运行独立的状态机，这里按账号
    // 实际保存的凭据给出绑定/可用/到期信息，供面板「微信被踢自动连回」卡片展示。
    app.get('/api/settings/wx-reconnect/status', (req: Request, res: Response) => {
        try {
            const accountId = getAccId(ctx, req);
            const loginSettings: any = store.getLoginSettings ? store.getLoginSettings() : fallbackLoginSettings;
            const cfg: any = loginSettings.wxKickoutRelogin || fallbackLoginSettings.wxKickoutRelogin;
            const account: any = getAccountList(ctx).find((item: any) => String(item.id) === String(accountId)) || null;
            const hasRefresh = !!(account && account.refreshtoken);
            const expiresAt = Number(account && account.expires_at) || 0;
            const lastSuccessAt = Number(account && account.wxCredentialRefreshedAt) || 0;
            const expired = expiresAt > 0 && expiresAt <= Date.now();
            res.json({
                ok: true,
                data: {
                    enabled: cfg.enabled === true,
                    bound: hasRefresh,
                    blocked: hasRefresh && expired,
                    credentialReady: hasRefresh && !expired,
                    pending: false,
                    nextRunAt: 0,
                    attempts: 0,
                    failures: 0,
                    expiresAt,
                    lastSuccessAt,
                    delayMinutes: cfg.delayMinutes,
                    dailyLimit: cfg.dailyLimit,
                    validUntil: cfg.validUntil,
                },
            });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // API: 货币流水（worker 写入磁盘，主进程直接读文件，账号未运行时也能查历史）
    app.get('/api/currency-ledger', (req: Request, res: Response) => {
        const id = getAccId(ctx, req);
        if (!id) return res.status(400).json({ ok: false, error: 'Missing x-account-id' });
        try {
            const data = readLedger(id, {
                days: req.query.days,
                currency: req.query.currency,
                limit: req.query.limit,
                before: req.query.before ? String(req.query.before) : '',
            });
            res.json({ ok: true, data });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    // API: 农作物流水 / 牧场流水（同一套查询参数，scene 决定读哪个账本）
    app.get('/api/operation-ledger', (req: Request, res: Response) => {
        const id = getAccId(ctx, req);
        if (!id) return res.status(400).json({ ok: false, error: 'Missing x-account-id' });
        const scene = String(req.query.scene || 'farm');
        if (scene !== 'farm' && scene !== 'ranch') {
            return res.status(400).json({ ok: false, error: 'scene 只能是 farm 或 ranch' });
        }
        try {
            const query = {
                days: req.query.days,
                op: req.query.op ? String(req.query.op) : '',
                limit: req.query.limit,
                before: req.query.before ? String(req.query.before) : '',
            };
            const data = scene === 'ranch' ? readRanchLedger(id, query) : readFarmLedger(id, query);
            res.json({ ok: true, data });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/settings/system-config', (req: Request, res: Response) => {
        try {
            const { serverUrl, clientVersion, wxClientVersion, platform, os, timeZone, deviceInfo, autoCodeRefresh, autoStartAccounts } = req.body || {};
            const saved = store.setSystemConfig({ serverUrl, clientVersion, wxClientVersion, platform, os, timeZone, deviceInfo, autoCodeRefresh, autoStartAccounts });
            updateRuntimeConfig(saved);
            // 保活配置改动后重新校准定时器，避免沿用旧的计时基准。
            if (autoCodeRefresh !== undefined) {
                const { applyWxKeepAliveConfig } = require('../../services/wx-keepalive');
                applyWxKeepAliveConfig();
            }
            if (ctx.provider && typeof ctx.provider.broadcastConfig === 'function') {
                ctx.provider.broadcastConfig('');
            }
            // Keep live sessions intact. A new login must use a fresh one-time Code.
            res.json({ ok: true, data: { saved, current: getRuntimeConfig() } });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/settings/system-config/reset', (_req: Request, res: Response) => {
        try {
            const saved = getDefaultSystemConfig();
            store.setSystemConfig(saved);
            updateRuntimeConfig(saved);
            if (ctx.provider && typeof ctx.provider.broadcastConfig === 'function') {
                ctx.provider.broadcastConfig('');
            }
            // Keep live sessions intact. A new login must use a fresh one-time Code.
            res.json({ ok: true, data: { saved, current: getRuntimeConfig() } });
        } catch (e: any) {
            handleApiError(res, e);
        }
    });
}

module.exports = { mountAccountRoutes };
