import type { NextFunction, Request, Response } from 'express';
import type { AdminContext } from './context';
import type { Identity } from '../../types/identity';
export {};

const crypto = require('node:crypto');
const store = require('../../models/store');
const tenantsStore = require('../../models/store/tenants');
const { normalizeAccountRef, resolveAccountId, findAccountByRef } = require('../../services/account-resolver');
const { accountNotFound } = require('../../services/account-ownership');

interface AuthenticatedRequest extends Request {
    adminToken?: string;
    identity?: Identity;
}

function getClientIp(req: Request): string {
    const cfIp = req.headers['cf-connecting-ip'];
    if (cfIp) return String(cfIp).trim();
    const realIp = req.headers['x-real-ip'];
    if (realIp) return String(realIp).trim();
    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded) {
        const first = String(forwarded).split(',').map(item => item.trim()).find(Boolean);
        if (first) return first;
    }
    const address = req.ip || (req as any).connection?.remoteAddress || req.socket?.remoteAddress;
    return String(address || 'unknown').replace(/^::ffff:/, '');
}

const issueToken = (): string => crypto.randomBytes(24).toString('hex');

function unauthorized(res: Response, message = 'Unauthorized', errorType = 'UNAUTHORIZED'): void {
    res.status(401).json({ ok: false, error: message, errorType });
}

/**
 * 由令牌解析身份。HTTP 与 socket 共用同一套判定，避免两边规则漂移。
 * 返回 error 时 identity 一定为空；租户被停用或删除按 TENANT_DISABLED 处理。
 */
function resolveIdentity(ctx: AdminContext, token: string): { identity?: Identity; error?: 'UNAUTHORIZED' | 'TENANT_DISABLED' } {
    const record = token ? ctx.tokens.getRecord(token) : null;
    if (!record) return { error: 'UNAUTHORIZED' };
    if (record.role === 'tenant') {
        // 套餐与状态每次现取，改套餐/停用能立即生效，不必遍历改令牌。
        const tenant = tenantsStore.getTenant(record.tenantId);
        if (!tenant || tenant.status === 'disabled') return { error: 'TENANT_DISABLED' };
        const expired = tenantsStore.isExpired(tenant);
        return {
            identity: {
                kind: 'tenant',
                role: 'tenant',
                tenantId: tenant.id,
                username: tenant.username,
                plan: tenant.plan,
                status: tenant.status,
                maxAccounts: tenant.maxAccounts,
                subscribed: tenantsStore.isSubscribed(tenant),
                expiresAt: tenant.expiresAt,
                readOnly: expired,
                mustChangePassword: tenant.mustChangePassword === true,
                token,
            },
        };
    }
    return { identity: { kind: 'admin', role: 'admin', username: record.username, token } };
}

function createAuthRequired(ctx: AdminContext) {
    return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
        const token = String(req.headers['x-admin-token'] || '');
        const { identity, error } = resolveIdentity(ctx, token);
        if (!identity) {
            if (error === 'TENANT_DISABLED') {
                ctx.tokens.delete(token);
                unauthorized(res, '该用户已停用，请联系平台管理员', 'TENANT_DISABLED');
                return;
            }
            unauthorized(res);
            return;
        }
        req.identity = identity;
        req.adminToken = token;
        next();
    };
}

/** 平台专属接口（租户管理、系统更新、全局配置）必须再过这一层。 */
function requirePlatformAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
    if (req.identity?.kind !== 'admin') {
        res.status(403).json({ ok: false, error: '需要平台管理员权限', errorType: 'FORBIDDEN' });
        return;
    }
    next();
}

/** 到期宽限期内只读：放行 GET，拦下所有写操作；改密与登出始终放行。 */
const TENANT_WRITE_GUARD_EXEMPT = new Set([
    '/user/change-password',
    '/logout',
    '/user/me',
    // 未订阅时唯一要放行的写操作就是「选套餐」本身，否则用户永远订阅不了。
    '/subscription/subscribe',
    // 同理：激活码是另一条开通路径，未订阅用户必须能兑换。
    '/activation/redeem',
]);

/**
 * 租户写操作守卫，两种拒绝理由：
 * - 未订阅（subscribed=false）：只能看，不能加号/跑号，先去订阅；
 * - 已到期（readOnly）：可以看数据，不能改任何东西。
 */
function createTenantWriteGuard() {
    return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
        const identity = req.identity;
        if (!identity || identity.kind !== 'tenant') {
            next();
            return;
        }
        if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
            next();
            return;
        }
        if (TENANT_WRITE_GUARD_EXEMPT.has(req.path)) {
            next();
            return;
        }
        if (!identity.subscribed) {
            res.status(403).json({ ok: false, error: '请先订阅套餐后再操作', errorType: 'SUBSCRIPTION_REQUIRED' });
            return;
        }
        if (!identity.readOnly) {
            next();
            return;
        }
        res.status(403).json({ ok: false, error: '用户已到期，当前为只读状态，请续费后操作', errorType: 'TENANT_READ_ONLY' });
    };
}

function getAccountList(ctx: AdminContext): any[] {
    try {
        if (ctx.provider && typeof ctx.provider.getAccounts === 'function') {
            const data = ctx.provider.getAccounts();
            if (Array.isArray(data?.accounts)) return data.accounts;
        }
    } catch {
        // Fall back to persistent storage.
    }
    const data = store.getAccounts ? store.getAccounts() : { accounts: [] };
    return Array.isArray(data.accounts) ? data.accounts : [];
}

/** 按当前身份裁剪后的账号列表：租户只能看到自己的账号。 */
function getScopedAccountList(ctx: AdminContext, req: Request): any[] {
    const identity = (req as AuthenticatedRequest).identity;
    const list = getAccountList(ctx);
    if (!identity || identity.kind === 'admin') return list;
    // 身份里没有 tenantId 的租户令牌不该存在；真出现了就当作「没有账号」，
    // 绝不能退化成 `tenantId === ''` 去匹配历史脏数据。
    if (!identity.tenantId) return [];
    return list.filter(account => String(account?.tenantId || '') === identity.tenantId);
}

function getAccountIds(ctx: AdminContext): string[] {
    return getAccountList(ctx).map((account: any) => String(account.id || '')).filter(Boolean);
}

function getScopedAccountIds(ctx: AdminContext, req: Request): string[] {
    return getScopedAccountList(ctx, req).map((account: any) => String(account.id || '')).filter(Boolean);
}

// 启动/停号过程中 Worker 尚未就绪、连接正在切换都属于预期状态，不能按内部错误返回 500；
// 否则前端会在扫码登录后的启动窗口里误报"服务器错误 500"，并把正常启动显示成失败。
const SOFT_RUNTIME_ERRORS = [
    '账号未运行',
    '账号未连接',
    '账号已离线',
    '账号连接已断开',
    '连接未打开',
    '账号尚未登录',
];

const isSoftRuntimeError = (err: any): boolean => {
    const message = String(typeof err === 'string' ? err : err?.message || '').trim();
    if (message === 'API Timeout' || message === 'Request Timeout') return true;
    return SOFT_RUNTIME_ERRORS.some(prefix => message === prefix
        || message.startsWith(`${prefix}:`)
        || message.startsWith(`${prefix} `));
};

function isGatewayProtocolError(err: any): boolean {
    const message = String(typeof err === 'string' ? err : err?.message || '').trim();
    // 服务名前缀与错误码拆成两次独立判断：原先 [\w-]+ 与 .*? 字符集重叠，会触发多项式回溯。
    const protocolCode = /^(?:[\w-]+\.)+[\w-]+/.test(message) && /\bcode=\d+(?:\s|$)/.test(message);
    return String(err?.name || '') === 'GatewayError'
        || typeof err?.errorMessage === 'string'
        || typeof err?.error_message === 'string'
        || protocolCode;
}

function getProtocolErrorMessage(err: any): string {
    const direct = String(err?.errorMessage || err?.error_message || '').trim();
    if (direct) return direct;

    const message = String(typeof err === 'string' ? err : err?.message || '').trim();
    if (!isGatewayProtocolError(err)) return '';
    // (.*) 本就覆盖空白，后面紧接 .trim()，去掉前置 \s* 以消除相邻量词的重叠回溯。
    return message.match(/\bcode=\d+\b(.*)$/)?.[1]?.trim() || '';
}

/** 业务错误码到 HTTP 状态的统一映射，避免每个路由各写一遍。 */
const ERROR_STATUS: Record<string, number> = {
    ACCOUNT_NOT_FOUND: 404,
    TENANT_READ_ONLY: 403,
    TENANT_DISABLED: 403,
    QUOTA_EXCEEDED: 403,
    SUBSCRIPTION_REQUIRED: 403,
    FORBIDDEN: 403,
    CONFLICT: 409,
    NOT_FOUND: 404,
    // 激活码：码本身的状态问题不是服务端故障，别一律回 500。
    CODE_NOT_FOUND: 404,
    CODE_USED: 409,
    CODE_VOID: 409,
    CODE_EXPIRED: 410,
    CODE_PLAN_MISSING: 409,
    CODE_PLAN_LOWER: 409,
};

function handleApiError(res: Response, err: any): void {
    const protocolMessage = getProtocolErrorMessage(err);
    const code = String(err?.code || '');
    const payload: any = {
        ok: false,
        error: protocolMessage || (typeof err === 'string' ? err : err?.message) || 'Unknown error',
    };
    if (protocolMessage) payload.errorMessage = protocolMessage;
    const errorCode = Number(err?.code);
    if (Number.isFinite(errorCode) && errorCode !== 0) payload.errorCode = errorCode;
    if (ERROR_STATUS[code]) {
        payload.errorType = code;
        res.status(ERROR_STATUS[code]).json(payload);
        return;
    }
    if (isSoftRuntimeError(err) || isGatewayProtocolError(err)) {
        res.json(payload);
        return;
    }
    res.status(500).json(payload);
}

/**
 * 解析账号标识。第三个参数传了 req 时按身份校验归属：
 * 解析到的账号不属于当前租户，直接抛 404，调用方拿不到原始 id 继续用。
 */
function resolveAccId(ctx: AdminContext, rawRef: any, req?: Request): string {
    const input = normalizeAccountRef(rawRef);
    if (!input) return '';
    const list = getAccountList(ctx);

    let resolved = '';
    if (ctx.provider && typeof ctx.provider.resolveAccountId === 'function') {
        resolved = normalizeAccountRef(ctx.provider.resolveAccountId(input));
    }
    if (!resolved) resolved = resolveAccountId(list, input) || input;

    const identity = req ? (req as AuthenticatedRequest).identity : undefined;
    if (!identity || identity.kind === 'admin') return resolved;

    const found = findAccountByRef(list, resolved) || findAccountByRef(list, input);
    // 完全解析不到就维持旧语义，交给下游按「账号不存在」处理。
    if (!found) return resolved;
    if (String(found.tenantId || '') !== identity.tenantId) throw accountNotFound();
    return normalizeAccountRef(found.id);
}

function getAccId(ctx: AdminContext, req: Request): string {
    const input = normalizeAccountRef(req.headers['x-account-id']);
    if (!input) return '';
    const id = resolveAccId(ctx, input, req);
    if (!id) throw accountNotFound();
    return id;
}

function buildKnownFriendGidSettings(accountId: string): {
    knownFriendGids: any[];
    knownFriendGidSyncCooldownSec: number;
    friendsListCacheTtlSec: number;
} {
    return {
        knownFriendGids: store.getKnownFriendGids(accountId),
        knownFriendGidSyncCooldownSec: store.getKnownFriendGidSyncCooldownSec(accountId),
        friendsListCacheTtlSec: store.getFriendsListCacheTtlSec(accountId),
    };
}

module.exports = {
    getClientIp,
    issueToken,
    resolveIdentity,
    createAuthRequired,
    requirePlatformAdmin,
    createTenantWriteGuard,
    getAccountList,
    getScopedAccountList,
    getAccountIds,
    getScopedAccountIds,
    isSoftRuntimeError,
    isGatewayProtocolError,
    getProtocolErrorMessage,
    handleApiError,
    resolveAccId,
    getAccId,
    buildKnownFriendGidSettings,
};
