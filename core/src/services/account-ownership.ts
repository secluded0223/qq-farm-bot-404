import type { Account } from '../types/account';
import type { Identity } from '../types/identity';

export {};

/**
 * 账号归属判定。多租户下所有「按账号操作」的入口都必须经过这里，
 * 避免每个路由各写一遍判断而漏掉某一条。
 *
 * 规则：先把 ref 在**全局账号表**里解析成账号，再判断归属。
 * 不能先在租户子集里解析——否则同一个 uin 在不同租户下行为不一致。
 */

const { normalizeAccountRef, findAccountByRef } = require('./account-resolver');

function belongsTo(identity: Identity | undefined | null, account: any): boolean {
    if (!identity) return false;
    if (identity.kind === 'admin') return true;
    return String(account?.tenantId || '') === identity.tenantId;
}

/** 平台管理员原样返回；租户只保留自己名下账号；未归属账号对租户不可见。 */
function scopeAccounts(identity: Identity | undefined | null, accounts: any): Account[] {
    const list: Account[] = Array.isArray(accounts) ? accounts : [];
    if (!identity || identity.kind === 'admin') return list;
    return list.filter(account => belongsTo(identity, account));
}

/** 解析成功且归属匹配时返回账号 id，否则返回空串。 */
function resolveOwnedAccountId(identity: Identity | undefined | null, ref: any, accounts: any): string {
    const key = normalizeAccountRef(ref);
    if (!key || !identity) return '';
    const found = findAccountByRef(accounts, key);
    if (!found || !belongsTo(identity, found)) return '';
    return normalizeAccountRef(found.id);
}

function accountNotFound(): Error {
    // 跨租户一律按「不存在」处理：403 会泄露账号 id 是否存在。
    return Object.assign(new Error('账号不存在'), { code: 'ACCOUNT_NOT_FOUND' });
}

function requireOwnedAccountId(identity: Identity | undefined | null, ref: any, accounts: any): string {
    const id = resolveOwnedAccountId(identity, ref, accounts);
    if (!id) throw accountNotFound();
    return id;
}

/** 租户当前账号数，用于配额判断。 */
function countTenantAccounts(tenantId: unknown, accounts: any): number {
    const key = String(tenantId || '').trim();
    if (!key) return 0;
    const list: any[] = Array.isArray(accounts) ? accounts : [];
    return list.filter(account => String(account?.tenantId || '') === key).length;
}

module.exports = {
    belongsTo,
    scopeAccounts,
    resolveOwnedAccountId,
    requireOwnedAccountId,
    accountNotFound,
    countTenantAccounts,
};
