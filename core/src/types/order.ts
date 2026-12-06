export {};

/**
 * 订单：用户在订阅页下单 → 支付平台回调 → 开通套餐。
 *
 * 金额单位统一「分」，避免浮点误差；套餐名与价格在下单时快照一份，
 * 之后管理员改价不会影响历史订单的展示与对账。
 */

export type OrderStatus = 'pending' | 'paid' | 'closed' | 'failed';

/**
 * 订单类型，决定支付成功后怎么改到期时间：
 * - new：首次订阅，从现在起算；
 * - renew：同套餐续费，在现有到期时间上顺延；
 * - upgrade：升到更高等级（或同价换档），金额是抵扣后的差价，
 *   开通时从现在起重新算，旧套餐的剩余时间作废（已折成抵扣金额）；
 * - code：激活码兑换，金额是生成码时填的实收单价（0 表示赠送），
 *   兑换即视为已收款，所以直接落成已支付订单，让收入统计能对上账。
 */
export type OrderKind = 'new' | 'renew' | 'upgrade' | 'code';

export interface Order {
  id: string;
  /** 商户订单号，给支付平台用，全局唯一。 */
  tradeNo: string;
  tenantId: string;
  /** 下单时的用户名，方便后台直接看懂，不必再查用户表。 */
  tenantName: string;
  username: string;
  /** 套餐 key。 */
  plan: string;
  /** 下单时的套餐名快照。 */
  planLabel: string;
  /** 金额，单位「分」。升级单这里是**抵扣后的差价**。 */
  amount: number;
  status: OrderStatus;
  /** 订单类型；老订单没有这个字段，按 new 处理。 */
  kind: OrderKind;
  /** 升级前持有的套餐 key（仅 upgrade 单有值）。 */
  upgradeFrom: string | null;
  /** 升级时抵扣掉的剩余价值，单位「分」（仅 upgrade 单有值）。 */
  credit: number;
  /** 支付渠道 id，如 epay。 */
  channel: string;
  /** 支付平台流水号，对账用。 */
  gatewayTradeNo: string | null;
  createdAt: number;
  paidAt: number | null;
  closedAt: number | null;
  /** 回调原始参数，出问题时靠它查。 */
  rawCallback: Record<string, any> | null;
  /** 备注：补单原因、关闭原因。 */
  note: string;
}

export interface OrdersData {
  orders: Order[];
  nextId: number;
}

export interface CreateOrderInput {
  tenantId: string;
  tenantName?: string;
  username?: string;
  plan: string;
  planLabel?: string;
  amount: number;
  channel?: string;
  kind?: OrderKind;
  upgradeFrom?: string | null;
  credit?: number;
}
