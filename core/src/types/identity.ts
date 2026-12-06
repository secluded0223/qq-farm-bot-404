import type { TenantPlan, TenantStatus } from './tenant';

export {};

export type TokenRole = 'admin' | 'tenant';

/** 平台管理员：账号数不限，可跨租户查看与管理。 */
export interface AdminIdentity {
  kind: 'admin';
  role: 'admin';
  username: string;
  token: string;
}

/** 租户：只能看到并操作自己名下的账号。 */
export interface TenantIdentity {
  kind: 'tenant';
  role: 'tenant';
  tenantId: string;
  username: string;
  plan: TenantPlan;
  status: TenantStatus;
  maxAccounts: number;
  /** 是否已订阅：false 时配额为 0，只能看订阅页。 */
  subscribed: boolean;
  expiresAt: number | null;
  /** 已过期但仍在宽限期内：允许登录，写操作一律拒绝。 */
  readOnly: boolean;
  mustChangePassword: boolean;
  token: string;
}

export type Identity = AdminIdentity | TenantIdentity;
