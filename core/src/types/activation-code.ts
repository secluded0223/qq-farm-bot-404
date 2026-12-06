export {};

/**
 * 激活码。
 *
 * 和订单是两条独立渠道：订单走在线支付，激活码走线下售卖 / 代理分销 / 活动发卡。
 * 两者最终都调用 subscription 的 activatePlan，所以「套餐、配额、到期顺延」的规则只有一份。
 *
 * code 在库里存归一化形式（大写、无横线），对外展示时才格式化。
 */
export type ActivationCodeStatus = 'unused' | 'used' | 'void';

export interface ActivationCode {
    /** 归一化后的码（大写、不含横线），主键。 */
    code: string;
    /** 兑换后开通的套餐 key。 */
    plan: string;
    /** 生成时的套餐展示名，套餐后来改名或删除也能看懂这码是卖什么。 */
    planLabel: string;
    /** 兑换后的有效天数；默认取套餐的 durationDays，允许按批次覆盖。 */
    days: number;
    /**
     * 实收单价（分）。生成时默认取套餐标价，可以改（代理折扣）或填 0（赠送）。
     * 兑换时按这个金额落一笔已支付订单，大屏的今日/累计收入才对得上真实账。
     * null 表示跟随套餐当时标价（老数据没有这个字段）。
     */
    price: number | null;
    status: ActivationCodeStatus;
    /** 批次号：一次生成共用一个，便于整批作废/导出。 */
    batchId: string;
    /** 后台备注，例如「双十一代理张三 100 张」。 */
    note: string;
    createdAt: number;
    /** 码自身的有效期；null 表示不过期（和套餐到期时间是两件事）。 */
    expiresAt: number | null;
    usedAt: number | null;
    usedByTenantId: string | null;
    usedByUsername: string | null;
    /** 兑换时实际开通的套餐展示名。 */
    usedPlanLabel: string | null;
    voidedAt: number | null;
}

export interface GenerateActivationInput {
    plan: string;
    planLabel?: string;
    days: number;
    count: number;
    /** 实收单价（分）；不传则按套餐标价。 */
    price?: number | null;
    note?: string;
    expiresAt?: number | null;
}

export interface ListActivationQuery {
    status?: ActivationCodeStatus;
    plan?: string;
    batchId?: string;
    keyword?: string;
    limit?: number;
    offset?: number;
}
