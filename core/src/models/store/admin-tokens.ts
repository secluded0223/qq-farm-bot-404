import type { TokenRole } from '../../types/identity';

export {};

/**
 * 管理端登录令牌存储（SQLite 表 admin_tokens）。
 *
 * 只存 sha256 摘要，不落明文：即便 data 目录被看到，也无法直接冒用令牌。
 *
 * 多租户后记录上带身份（role / tenantId / username），但**不缓存套餐与到期状态**：
 * 这些每次请求从 tenants 现取，改套餐或停用能立刻生效，不必遍历改令牌。
 *
 * 不做内存缓存：每个请求按 hash 主键查一行，比维护缓存更省内存，
 * 多进程（主进程 + worker）看到的也是同一份数据。
 */

const crypto = require('node:crypto');
const sqlite = require('../../services/sqlite-db');

const FILE_NAME = 'admin-tokens.json';
/** 记录上限，避免长期使用后表无限增长。 */
const MAX_RECORDS = 300;
/** 令牌有效期：过期后需重新登录，避免旧令牌永久有效。 */
const TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** lastUsedAt 的落盘节流：避免每个请求都写一次。 */
const TOUCH_PERSIST_INTERVAL_MS = 5 * 60 * 1000;

let lastTouchPersistAt = 0;

export interface AdminTokenRecord {
    hash: string;
    role: TokenRole;
    username: string;
    tenantId?: string;
    createdAt: number;
    lastUsedAt?: number;
}

function hashToken(token: unknown): string {
    return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function rowToRecord(row: any): AdminTokenRecord | null {
    if (!row || !row.hash) return null;
    const role: TokenRole = row.role === 'tenant' ? 'tenant' : 'admin';
    const tenantId = String(row.tenant_id || '').trim();
    if (role === 'tenant' && !tenantId) return null;
    const record: AdminTokenRecord = {
        hash: String(row.hash),
        role,
        username: String(row.username || (role === 'admin' ? 'admin' : '')).trim() || 'admin',
        createdAt: Number(row.created_at) || 0,
    };
    if (role === 'tenant') record.tenantId = tenantId;
    if (Number(row.last_used_at)) record.lastUsedAt = Number(row.last_used_at);
    return record;
}

/** 清掉过期记录，让表保持在一个小规模。 */
function purgeExpired(): void {
    sqlite.run('DELETE FROM admin_tokens WHERE created_at < ?', [Date.now() - TTL_MS]);
}

function pruneOverflow(): void {
    sqlite.run(
        'DELETE FROM admin_tokens WHERE hash NOT IN (SELECT hash FROM admin_tokens ORDER BY created_at DESC LIMIT ?)',
        [MAX_RECORDS],
    );
}

const tokenStore = {
    has(token: unknown): boolean {
        return tokenStore.getRecord(token) !== null;
    },

    /** 解析令牌身份；顺带记录最近使用时间（按时间节流写库）。 */
    getRecord(token: unknown): AdminTokenRecord | null {
        if (!token) return null;
        const hash = hashToken(token);
        const row = sqlite.get(
            'SELECT hash, role, username, tenant_id, created_at, last_used_at FROM admin_tokens WHERE hash = ?',
            [hash],
        );
        const record = rowToRecord(row);
        if (!record) return null;
        const now = Date.now();
        // 过期令牌等同不存在，顺手删掉。
        if (now - record.createdAt >= TTL_MS) {
            sqlite.run('DELETE FROM admin_tokens WHERE hash = ?', [hash]);
            return null;
        }
        record.lastUsedAt = now;
        if (now - lastTouchPersistAt > TOUCH_PERSIST_INTERVAL_MS) {
            lastTouchPersistAt = now;
            sqlite.run('UPDATE admin_tokens SET last_used_at = ? WHERE hash = ?', [now, hash]);
        }
        return record;
    },

    add(token: unknown, identity: { role: TokenRole; username: string; tenantId?: string }): void {
        if (!token) return;
        const hash = hashToken(token);
        const role: TokenRole = identity?.role === 'tenant' ? 'tenant' : 'admin';
        const username = String(identity?.username || (role === 'admin' ? 'admin' : '')).trim() || 'admin';
        const tenantId = role === 'tenant' ? String(identity?.tenantId || '') : null;
        sqlite.tx(() => {
            purgeExpired();
            sqlite.run(
                `INSERT INTO admin_tokens (hash, role, username, tenant_id, created_at, last_used_at)
                 VALUES (?, ?, ?, ?, ?, NULL)
                 ON CONFLICT(hash) DO UPDATE SET
                    role = excluded.role,
                    username = excluded.username,
                    tenant_id = excluded.tenant_id,
                    created_at = excluded.created_at`,
                [hash, role, username, tenantId, Date.now()],
            );
            pruneOverflow();
        });
    },

    delete(token: unknown): void {
        if (!token) return;
        sqlite.run('DELETE FROM admin_tokens WHERE hash = ?', [hashToken(token)]);
    },

    /** 租户被停用、重置密码或删除时，吊销它全部会话。 */
    deleteByTenant(tenantId: unknown): number {
        const key = String(tenantId || '').trim();
        if (!key) return 0;
        const info = sqlite.run(`DELETE FROM admin_tokens WHERE role = 'tenant' AND tenant_id = ?`, [key]);
        return Number(info.changes) || 0;
    },

    deleteByUsername(username: unknown): number {
        const key = String(username || '').trim().toLowerCase();
        if (!key) return 0;
        const info = sqlite.run('DELETE FROM admin_tokens WHERE lower(username) = ?', [key]);
        return Number(info.changes) || 0;
    },

    clear(): void {
        sqlite.run('DELETE FROM admin_tokens');
    },

    count(): number {
        purgeExpired();
        const row = sqlite.get('SELECT COUNT(*) AS c FROM admin_tokens');
        return Number(row?.c) || 0;
    },
};

module.exports = { tokenStore, hashToken, ADMIN_TOKEN_FILE: FILE_NAME };
