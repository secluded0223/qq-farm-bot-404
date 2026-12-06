import type { Account } from '../types/account';
import type { Identity } from '../types/identity';

export {};

/**
 * 租户配额与到期状态的统一判定。
 *
 * 规则：账号配额只约束「租户」，平台管理员没有 tenantId，永远不受限；
 * 到期后先给只读宽限期，宽限期结束连 worker 都不再启动。
 */

const tenantsStore = require('../models/store/tenants');

function tenantOf(account: Account | null | undefined): any | null {
    const tenantId = String(account?.tenantId || '').trim();
    if (!tenantId) return null;
    return tenantsStore.getTenant(tenantId);
}

function error(message: string, code: string): Error {
    return Object.assign(new Error(message), { code });
}

/** 只读状态（到期宽限期）下禁止一切写操作；路由层已拦，服务层再兜一次。 */
function assertWritable(identity: Identity | undefined | null): void {
    if (identity?.kind === 'tenant' && identity.readOnly) {
        throw error('用户已到期，当前为只读状态，请续费后操作', 'TENANT_READ_ONLY');
    }
}

function assertTenantUsable(tenant: any): void {
    if (!tenant) return;
    if (tenant.status === 'disabled') throw error('用户已停用', 'TENANT_DISABLED');
    if (tenantsStore.isExpired(tenant) && !tenantsStore.isInGrace(tenant)) {
        throw error('用户已到期，请续费后操作', 'TENANT_READ_ONLY');
    }
}

/**
 * 只判断「这个账号所属租户还能不能跑」，不涉及配额和并发数。
 *
 * 保活重登（掉线/定时续期）走的是后台路径，不经过 HTTP 鉴权，
 * 必须自己过这一关，否则到期下线会被「掉线自动重登」抵消掉。
 */
function checkTenantCanRun(account: Account | null | undefined): { ok: boolean; code?: string; message?: string } {
    const tenant = tenantOf(account);
    if (!tenant) return { ok: true };
    if (tenant.status === 'disabled') return { ok: false, code: 'TENANT_DISABLED', message: '用户已停用' };
    if (tenantsStore.isExpired(tenant) && !tenantsStore.isInGrace(tenant)) {
        return { ok: false, code: 'TENANT_READ_ONLY', message: '用户已到期，请续费后再启动' };
    }
    return { ok: true };
}

function assertCanAddAccount(tenantId: string, currentCount: number): void {
    const tenant = tenantsStore.getTenant(tenantId);
    if (!tenant) throw error('用户不存在', 'INVALID_ARGUMENT');
    assertTenantUsable(tenant);
    // 未订阅优先于配额：否则会报「已达上限（0 个）」，用户根本不知道要去订阅。
    if (!tenantsStore.isSubscribed(tenant)) {
        throw error('请先订阅套餐后再添加游戏账号', 'SUBSCRIPTION_REQUIRED');
    }
    if (tenant.maxAccounts !== -1 && currentCount + 1 > tenant.maxAccounts) {
        throw error(`已达账号上限（${tenant.maxAccounts} 个），请升级套餐`, 'QUOTA_EXCEEDED');
    }
}

/**
 * 启动前检查：并发运行数不能超过配额。
 * 降档后不删号，只限制同时运行的数量；已经在跑的号不在这里被踢。
 */
function checkCanStartAccount(
    account: Account | null | undefined,
    options: { isRunning: (id: string) => boolean; accounts: Account[] },
): { ok: boolean; code?: string; message?: string } {
    const tenant = tenantOf(account);
    if (!tenant) return { ok: true };
    const blocked = checkTenantCanRun(account);
    if (!blocked.ok) return blocked;
    if (!tenantsStore.isSubscribed(tenant)) {
        return { ok: false, code: 'SUBSCRIPTION_REQUIRED', message: '请先订阅套餐后再启动账号' };
    }
    if (tenant.maxAccounts === -1) return { ok: true };

    const accountId = String(account?.id || '');
    if (accountId && options.isRunning(accountId)) return { ok: true };
    const running = (Array.isArray(options.accounts) ? options.accounts : [])
        .filter(item => String(item?.tenantId || '') === tenant.id && options.isRunning(String(item.id)))
        .length;
    if (running >= tenant.maxAccounts) {
        return { ok: false, code: 'QUOTA_EXCEEDED', message: `同时运行已达上限（${tenant.maxAccounts} 个），请先停止其他账号或升级套餐` };
    }
    return { ok: true };
}

module.exports = {
    tenantOf,
    assertWritable,
    assertTenantUsable,
    checkTenantCanRun,
    assertCanAddAccount,
    checkCanStartAccount,
};
