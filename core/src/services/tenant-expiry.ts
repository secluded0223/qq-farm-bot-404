export {};
/**
 * 租户到期下线。
 *
 * 「到期」本身只是一个算出来的标记（tenants.isExpired），没有任何写操作，
 * 所以必须有一轮定时扫描把它变成动作：宽限期（expiresAt + graceDays）结束后，
 * 把该租户还在跑的 worker 全部停掉。
 *
 * 两条边界：
 * - **只停 worker，不吊销令牌**。用户还要能登录进后台看数据、续费，
 *   令牌一吊销就连续费入口都进不去了；停用（status=disabled）才吊销。
 * - **续费后不自动拉起**。startAccount 里换 Code、连线的顺序有副作用，
 *   自动批量启动容易把一次性 Code 打乱，交给用户手动启动或后台「全部启动」。
 */

const tenantsStore = require('../models/store/tenants');
const { createScheduler } = require('./scheduler');

/** 一分钟一轮：到期判定精度到秒没意义，够快又不至于空转。 */
const SWEEP_INTERVAL_MS = 60_000;

interface ExpirySweepDeps {
    /** 取租户列表；默认走 tenants store，测试可注入。 */
    getTenants?: () => any[];
    /** 取当前账号列表；默认走 provider，测试可注入。 */
    getAccounts?: () => any[];
    /** 停掉一个 worker；不存在的账号应为无副作用。 */
    stopAccount?: (accountId: string) => void;
    log?: (tag: string, msg: string, extra?: any) => void;
    addAccountLog?: (action: string, msg: string, accountId?: string, accountName?: string, extra?: any) => void;
}

const scheduler = createScheduler('tenant_expiry');

let deps: ExpirySweepDeps = {};
/** 已经播报过「到期下线」的租户，避免每分钟重复刷日志；续费后移除。 */
const announced = new Set<string>();

function accountIdsOf(list: any[], tenantId: string): any[] {
    return (Array.isArray(list) ? list : [])
        .filter((account: any) => String(account?.tenantId || '') === tenantId);
}

function sweep(): void {
    const tenants: any[] = typeof deps.getTenants === 'function'
        ? (deps.getTenants() || [])
        : (tenantsStore.getTenants().tenants || []);
    const accounts = typeof deps.getAccounts === 'function' ? (deps.getAccounts() || []) : [];

    for (const tenant of tenants) {
        const tenantId = String(tenant?.id || '');
        if (!tenantId) continue;

        const blocked = tenantsStore.isExpired(tenant) && !tenantsStore.isInGrace(tenant);
        if (!blocked) {
            // 续费 / 重新开通后解除标记，下次到期还能再播报一次。
            announced.delete(tenantId);
            continue;
        }

        // 每轮都尝试停：用户若在别处又把号拉起来（例如后台批量启动被绕过），下一轮还能压回去。
        const owned = accountIdsOf(accounts, tenantId);
        let stopped = 0;
        for (const account of owned) {
            const accountId = String(account?.id || '');
            if (!accountId) continue;
            if (!account?.running) continue;
            try {
                deps.stopAccount?.(accountId);
                stopped += 1;
            }
            catch {
                // 单个账号停失败不影响其它账号
            }
        }

        if (announced.has(tenantId)) continue;
        announced.add(tenantId);

        const label = String(tenant?.name || tenant?.username || tenantId);
        const extra = { tenantId, tenantName: label, stopped, reason: 'tenant_expired' };
        if (typeof deps.log === 'function') {
            deps.log('系统', `用户 ${label} 套餐已到期且超出宽限期，已停止 ${stopped} 个账号`, extra);
        }
        if (typeof deps.addAccountLog === 'function' && stopped > 0) {
            deps.addAccountLog('tenant_expired', `用户 ${label} 套餐已到期，账号已自动下线`, '', '', extra);
        }
    }
}

function startTenantExpirySweep(options: ExpirySweepDeps = {}): void {
    deps = options;
    scheduler.setIntervalTask('tenant_expiry_sweep', SWEEP_INTERVAL_MS, () => sweep(), { preventOverlap: true });
    // 启动时先跑一轮：进程停过一段时间、期间有租户到期时不用等满一分钟。
    sweep();
}

function stopTenantExpirySweep(): void {
    scheduler.clear('tenant_expiry_sweep');
    announced.clear();
    deps = {};
}

module.exports = {
    startTenantExpirySweep,
    stopTenantExpirySweep,
    /** 测试用：注入依赖后立刻跑一轮，不启动定时器。 */
    __sweepOnce: (options: ExpirySweepDeps = {}) => {
        deps = options;
        sweep();
    },
};
