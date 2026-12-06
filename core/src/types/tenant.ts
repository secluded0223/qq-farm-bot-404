export {};

/**
 * 租户：一个可登录的账号主体，名下有若干游戏账号。
 *
 * 成员体系暂不实现（一个租户只有一个人登录），所以登录凭据直接内联在租户记录上，
 * 不再单独建 users 表：username 全局唯一，登录后 token 绑定 tenantId。
 */
/**
 * 套餐标识。
 *
 * 以前是 'plus' | 'pro' | 'team' 联合类型，套餐表数据化后档位由 data/plans.json 决定，
 * 类型退化成 string；合法性校验改由 models/store/plans.hasPlan() 负责。
 */
export type TenantPlan = string;

/**
 * 未订阅：账号刚发下去、还没买套餐的状态。
 *
 * 这种用户能登录、能看订阅页，但 maxAccounts 为 0，加不了也跑不了游戏账号。
 * 存成 plan=null + maxAccounts=0，而不是再造一个 'free' 套餐档位——
 * 免费档和「没买」在业务上是两件事，混在一起后面接支付会分不清。
 */
export type TenantPlanOrNull = TenantPlan | null;

/**
 * pending：注册后未激活，不能添加游戏账号；
 * active：正常可用；
 * disabled：平台停用，登录直接拒绝，worker 全部停止。
 */
export type TenantStatus = 'pending' | 'active' | 'disabled';

export interface Tenant {
  id: string;
  name: string;
  username: string;
  /** 与管理员凭据同格式的 PBKDF2 加盐哈希，绝不落明文。 */
  passwordHash: string;
  /** null 表示未订阅；此时 maxAccounts 恒为 0。 */
  plan: TenantPlanOrNull;
  status: TenantStatus;
  /** 账号配额。-1 表示不限（平台手工放开），0 表示未订阅。 */
  maxAccounts: number;
  /** 到期时间（毫秒）。null 表示永久。 */
  expiresAt: number | null;
  /** 到期后的只读宽限天数，宽限结束停 worker。 */
  graceDays: number;
  /** 首次开通/重置密码后强制改密，登录响应里透出。 */
  mustChangePassword?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface TenantsData {
  tenants: Tenant[];
  nextId: number;
}

/** 对外展示用的租户视图：永远不带 passwordHash。 */
export type PublicTenant = Omit<Tenant, 'passwordHash'>;

export interface CreateTenantInput {
  name?: string;
  username: string;
  /** 不传就用平台临时密码（默认 123456），首次登录强制修改。 */
  password?: string;
  /** 不传即「未订阅」，等用户自己选套餐。 */
  plan?: string | null;
  status?: string;
  maxAccounts?: number;
  expiresAt?: number | null;
  graceDays?: number;
  mustChangePassword?: boolean;
}

export interface UpdateTenantInput {
  name?: string;
  username?: string;
  password?: string;
  /** 显式传 null 表示退回未订阅（清空配额）。 */
  plan?: string | null;
  status?: string;
  maxAccounts?: number;
  expiresAt?: number | null;
  graceDays?: number;
  mustChangePassword?: boolean;
}
