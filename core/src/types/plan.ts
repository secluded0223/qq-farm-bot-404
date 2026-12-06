export {};

/**
 * 套餐。
 *
 * 以前三档写死在 config/tenant-plans.ts 里，开源项目给别人用时必须改代码才能加档位，
 * 现在整份套餐表落到 data/plans.json，管理端「套餐与价格」页直接增删改。
 *
 * key 会写进 tenants.plan 和订单记录，所以创建后不可修改——改 key 等于让老用户失去套餐。
 */
export interface Plan {
  /** 唯一标识，小写字母开头，可含数字、下划线、短横线。 */
  key: string;
  /** 展示名，订阅页与后台都显示这个。 */
  label: string;
  /** 该套餐允许挂的游戏账号数。 */
  maxAccounts: number;
  /** 价格，单位「分」。null 表示未定价，订阅页显示「待定价」。 */
  price: number | null;
  /** 单次订阅的有效期（天），续费在当前到期时间上顺延。 */
  durationDays: number;
  /** 订阅页的一句话卖点。 */
  description: string;
  /** 下架后订阅页不再展示，但不影响已订阅的用户继续用。 */
  enabled: boolean;
  /** 展示顺序，小的在前。 */
  sort: number;
  createdAt: number;
  updatedAt: number;
}

export interface PlansData {
  plans: Plan[];
}

export interface CreatePlanInput {
  key: string;
  label?: string;
  maxAccounts?: number;
  price?: number | null;
  durationDays?: number;
  description?: string;
  enabled?: boolean;
  sort?: number;
}

export interface UpdatePlanInput {
  label?: string;
  maxAccounts?: number;
  price?: number | null;
  durationDays?: number;
  description?: string;
  enabled?: boolean;
  sort?: number;
}
