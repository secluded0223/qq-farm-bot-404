/**
 * Socket.IO setup and realtime emit functions.
 *
 * 多租户下握手必须解析出身份，订阅也必须校验账号归属：
 * 只校验 token 存在是不够的，否则租户可以订阅任意 account:<id> 房间拿到别人的实时日志。
 */
import type { AdminContext } from './context';
import type { Identity } from '../../types/identity';
export {};

const { Server } = require('socket.io');
const SocketIOServer = Server;

const {
    resolveIdentity,
    getAccountList,
} = require('./middleware');
const { resolveOwnedAccountId } = require('../../services/account-ownership');

function scopedAccountIds(identity: Identity | undefined, ctx: AdminContext): string[] {
    const list = getAccountList(ctx);
    if (!identity || identity.kind === 'admin') return list.map((account: any) => String(account.id || '')).filter(Boolean);
    return list
        .filter((account: any) => String(account?.tenantId || '') === identity.tenantId)
        .map((account: any) => String(account.id || ''))
        .filter(Boolean);
}

function scopedLogs(ctx: AdminContext, identity: Identity | undefined, limit: number): any[] {
    if (!ctx.provider || typeof ctx.provider.getLogs !== 'function') return [];
    if (!identity || identity.kind === 'admin') {
        const all = ctx.provider.getLogs('', { limit });
        return Array.isArray(all) ? all : [];
    }
    const merged: any[] = [];
    for (const id of scopedAccountIds(identity, ctx)) {
        const part = ctx.provider.getLogs(id, { limit });
        if (Array.isArray(part)) merged.push(...part);
    }
    merged.sort((a: any, b: any) => Number(b?.ts || 0) - Number(a?.ts || 0));
    return merged.slice(0, limit);
}

function scopedAccountLogs(ctx: AdminContext, identity: Identity | undefined, limit: number): any[] {
    if (!ctx.provider || typeof ctx.provider.getAccountLogs !== 'function') return [];
    const list = ctx.provider.getAccountLogs(limit);
    if (!Array.isArray(list)) return [];
    if (!identity || identity.kind === 'admin') return list;
    const ids = new Set(scopedAccountIds(identity, ctx));
    return list.filter((item: any) => ids.has(String(item?.accountId || '')));
}

function leaveAccountRooms(socket: any): void {
    for (const room of socket.rooms) {
        if (String(room).startsWith('account:') || String(room).startsWith('tenant:')) socket.leave(room);
    }
}

function applySocketSubscription(ctx: AdminContext, socket: any, accountRef: string = ''): void {
    const identity: Identity | undefined = socket.data.identity;
    const incoming = String(accountRef || '').trim();
    let resolved = '';

    if (incoming && incoming !== 'all') {
        resolved = resolveOwnedAccountId(identity, incoming, getAccountList(ctx));
        // 订阅别人的账号时不静默降级到「全部」，明确回错误，前端据此提示。
        if (!resolved) socket.emit('subscribe:error', { error: 'ACCOUNT_NOT_FOUND', accountId: incoming });
    }

    leaveAccountRooms(socket);
    if (resolved) {
        socket.join(`account:${resolved}`);
        socket.data.accountId = resolved;
    }
    else {
        socket.data.accountId = '';
        // 平台管理员进全局房间；租户只进自己的租户房间，拿不到别家的全量快照。
        if (!identity || identity.kind === 'admin') socket.join('account:all');
        else socket.join(`tenant:${identity.tenantId}`);
    }
    socket.emit('subscribed', { accountId: socket.data.accountId || 'all' });

    try {
        const targetId = socket.data.accountId || '';
        if (targetId && ctx.provider && typeof ctx.provider.getStatus === 'function') {
            const currentStatus = ctx.provider.getStatus(targetId);
            socket.emit('status:update', { accountId: targetId, status: currentStatus });
        }
        socket.emit('logs:snapshot', {
            accountId: targetId || 'all',
            logs: targetId
                ? (() => {
                    const logs = ctx.provider?.getLogs ? ctx.provider.getLogs(targetId, { limit: 500 }) : [];
                    return Array.isArray(logs) ? logs : [];
                })()
                : scopedLogs(ctx, identity, 500),
        });
        socket.emit('account-logs:snapshot', {
            logs: scopedAccountLogs(ctx, identity, 100),
        });
    } catch {
        // ignore snapshot push errors
    }
}

function setupSocketIO(ctx: AdminContext): void {
    ctx.io = new SocketIOServer(ctx.server as any, {
        path: '/socket.io',
        cors: {
            origin: '*',
            methods: ['GET', 'POST'],
            allowedHeaders: ['x-admin-token', 'x-account-id'],
        },
    });

    ctx.io.use((socket: any, next: (err?: Error) => void) => {
        const authToken = socket.handshake.auth && socket.handshake.auth.token
            ? String(socket.handshake.auth.token)
            : '';
        const headerToken = socket.handshake.headers && socket.handshake.headers['x-admin-token']
            ? String(socket.handshake.headers['x-admin-token'])
            : '';
        const token = authToken || headerToken;
        const { identity, error } = resolveIdentity(ctx, token);
        if (!identity) {
            return next(new Error(error === 'TENANT_DISABLED' ? 'TenantDisabled' : 'Unauthorized'));
        }
        socket.data.adminToken = token;
        socket.data.identity = identity;
        if (identity.kind === 'tenant') socket.data.tenantId = identity.tenantId;
        return next();
    });

    ctx.io.on('connection', (socket: any) => {
        const initialAccountRef = (socket.handshake.auth && socket.handshake.auth.accountId)
            || (socket.handshake.query && socket.handshake.query.accountId)
            || '';
        applySocketSubscription(ctx, socket, initialAccountRef);
        socket.emit('ready', { ok: true, ts: Date.now() });

        socket.on('subscribe', (payload: any) => {
            const body = (payload && typeof payload === 'object') ? payload : {};
            applySocketSubscription(ctx, socket, body.accountId || '');
        });
    });
}

/** 停用租户或重置密码时，只断这个租户的连接，不影响其他会话。 */
function disconnectTenantSockets(ctx: AdminContext, tenantId: string): number {
    if (!ctx.io) return 0;
    let closed = 0;
    for (const socket of ctx.io.sockets.sockets.values()) {
        if (String((socket.data as any).tenantId || '') === String(tenantId)) {
            socket.disconnect(true);
            closed += 1;
        }
    }
    return closed;
}

function emitRealtimeStatus(ctx: AdminContext, accountId: string, status: any): void {
    if (!ctx.io) return;
    const id = String(accountId || '').trim();
    if (!id) return;

    // 推送到特定账号房间（只有订阅了该账号的用户能收到）
    ctx.io.to(`account:${id}`).emit('status:update', { accountId: id, status });
}

function emitRealtimeLog(ctx: AdminContext, entry: any): void {
    if (!ctx.io) return;
    const payload = (entry && typeof entry === 'object') ? entry : {};
    const id = String(payload.accountId || '').trim();

    // 如果没有指定账号ID，不推送给任何人（防止数据泄露）
    if (!id) return;

    // 推送到特定账号房间（只有订阅了该账号的用户能收到）
    ctx.io.to(`account:${id}`).emit('log:new', payload);
    // 平台管理员的大屏订阅的是 account:all，不在任何 account:<id> 房间里。
    // 不额外推一份，大屏的实时事件流就只能靠轮询。account:all 只会有平台管理员
    // （见 applySocketSubscription），租户拿不到别人账号的日志。
    ctx.io.to('account:all').emit('log:new', payload);
}

function emitRealtimeAccountLog(ctx: AdminContext, entry: any): void {
    if (!ctx.io) return;
    const payload = (entry && typeof entry === 'object') ? entry : {};
    const id = String(payload.accountId || '').trim();

    // 如果没有指定账号ID，不推送给任何人（防止数据泄露）
    if (!id) return;

    // 推送到特定账号房间（只有订阅了该账号的用户能收到）
    ctx.io.to(`account:${id}`).emit('account-log:new', payload);
}

module.exports = {
    setupSocketIO,
    disconnectTenantSockets,
    emitRealtimeStatus,
    emitRealtimeLog,
    emitRealtimeAccountLog,
};
