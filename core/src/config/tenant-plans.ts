export {};

/**
 * 租户体系的常量与默认套餐种子。
 *
 * 套餐表本身已经数据化到 data/plans.json（models/store/plans），
 * 这里只留两样东西：首次启动时写入的种子、以及不随配置变化的策略常量。
 * 这样开源项目的人不用改代码，在管理端「套餐与价格」页增删改就行。
 */

/** 首次启动（data/plans.json 不存在）时写入的三档默认套餐。 */
export const DEFAULT_PLANS: ReadonlyArray<{
    key: string;
    label: string;
    maxAccounts: number;
    price: number | null;
    durationDays: number;
    description: string;
    enabled: boolean;
    sort: number;
}> = [
    {
        key: 'plus',
        label: 'Plus',
        maxAccounts: 3,
        price: null,
        durationDays: 30,
        description: '适合只挂一两个号自己玩',
        enabled: true,
        sort: 10,
    },
    {
        key: 'pro',
        label: 'Pro',
        maxAccounts: 5,
        price: null,
        durationDays: 30,
        description: '多开几个号，日常收益更稳',
        enabled: true,
        sort: 20,
    },
    {
        key: 'team',
        label: 'Team',
        maxAccounts: 10,
        price: null,
        durationDays: 30,
        description: '工作室或多人共用一台面板',
        enabled: true,
        sort: 30,
    },
];

/**
 * 到期后的只读宽限期（天）。宽限期内账号继续跑、后台只读，
 * 宽限期一过由 tenant-expiry 扫描把该租户的 worker 全部停掉。
 */
export const DEFAULT_TENANT_GRACE_DAYS = 1;

/** 未订阅用户的账号配额：0，加不了也跑不了号。 */
export const UNSUBSCRIBED_MAX_ACCOUNTS = 0;

/**
 * 平台管理员的用户名固定占用，租户不能注册同名账号。
 * 登录时先按平台管理员校验，命中即进入平台后台；否则再查租户。
 */
export const PLATFORM_ADMIN_USERNAME = 'admin';

export const RESERVED_TENANT_USERNAMES: string[] = [PLATFORM_ADMIN_USERNAME];

export function isReservedTenantUsername(username: unknown): boolean {
    const key = String(username || '').trim().toLowerCase();
    return !!key && RESERVED_TENANT_USERNAMES.includes(key);
}
