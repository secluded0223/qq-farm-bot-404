import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

/**
 * 用户侧订阅接口。
 *
 * 产品流程是「平台发账号密码 → 用户登录后自己选套餐 → 在线付款 → 自动开通」。
 * 套餐表来自 data/plans.json，支付渠道来自 data/payment-channels.json，
 * 这里没有任何写死的档位或支付参数。
 *
 * 下单链路：建订单（pending）→ 拿收银台地址 → 用户支付 →
 * /api/pay/notify/:channel 验签后调 activatePlan() 开通。
 * 管理员「一键开通」也复用 activatePlan，保证顺延逻辑只有一份。
 */

const plansStore = require('../../models/store/plans');
const tenantsStore = require('../../models/store/tenants');
const ordersStore = require('../../models/store/orders');
const payment = require('../../services/payment');
const { createModuleLogger } = require('../../services/logger');
const { handleApiError } = require('./middleware');

const logger = createModuleLogger('subscription');

/** 收款是否就绪：有可用的支付渠道，且至少一个上架套餐配了价格。 */
function paymentConfigured(): boolean {
    return payment.isPaymentReady() && plansStore.hasPricedPlan();
}

function currentSubscription(tenant: any): any {
    if (!tenant) return null;
    return {
        plan: tenant.plan,
        maxAccounts: tenant.maxAccounts,
        expiresAt: tenant.expiresAt,
        subscribed: tenantsStore.isSubscribed(tenant),
        isExpired: tenantsStore.isExpired(tenant),
        isInGrace: tenantsStore.isExpired(tenant) && tenantsStore.isInGrace(tenant),
    };
}

/**
 * 套餐等级：按价格从低到高排名。
 *
 * 运营和用户都天然用「贵的就是高的」理解档位，所以不单独维护 level 字段：
 * 改价后等级关系自动跟着变，不会出现「价格改了但等级没改」的错位。
 * 未定价的套餐排在最后（本来也参与不了差价计算），同价用 sort 兜底。
 */
function planRankMap(): Map<string, number> {
    const list = plansStore.getPlans().slice().sort((a: any, b: any) => {
        const pa = Number(a.price) > 0 ? Number(a.price) : Number.POSITIVE_INFINITY;
        const pb = Number(b.price) > 0 ? Number(b.price) : Number.POSITIVE_INFINITY;
        if (pa !== pb) return pa - pb;
        return (Number(a.sort) || 0) - (Number(b.sort) || 0);
    });
    const map = new Map<string, number>();
    list.forEach((plan: any, index: number) => map.set(plan.key, index));
    return map;
}

/**
 * 当前套餐 → 目标套餐的关系。
 *
 * - new：没订阅，或当前套餐已从套餐表删除（不拦用户，按重新开通处理）；
 * - same：同一档，续费顺延；
 * - upgrade：目标更贵（更高等级），补差价升级，从现在重新算；
 * - lateral：同价换档，允许，按升级同规则处理（抵扣后补差）；
 * - downgrade：目标更便宜，禁止，只能等当前套餐结束。
 */
function planRelation(currentKey: unknown, targetKey: string): 'new' | 'same' | 'upgrade' | 'lateral' | 'downgrade' {
    const current = String(currentKey || '').trim();
    if (!current) return 'new';
    if (current === targetKey) return 'same';
    const rank = planRankMap();
    const from = rank.get(current);
    const to = rank.get(targetKey);
    if (from === undefined || to === undefined) return 'new';
    if (to > from) return 'upgrade';
    if (to < from) return 'downgrade';
    return 'lateral';
}

/**
 * 升级报价：把旧套餐的剩余时间折成钱，抵扣新套餐价格。
 *
 *   剩余价值 = 旧套餐价 × min(1, 剩余天数 ÷ 旧套餐周期)
 *   补差价   = max(0, 新套餐价 − 剩余价值)
 *
 * 只折抵最多一个周期：管理员手工把到期时间加到两年后时，抵扣也不会超过套餐价。
 * 已过期时剩余价值为 0，等价于按原价重新买。
 */
function upgradeQuote(tenant: any, plan: any): { credit: number; amount: number; remainingDays: number; fromPlan: string | null } {
    const now = Date.now();
    const remainingMs = Math.max(0, (Number(tenant?.expiresAt) || 0) - now);
    const currentPlan = tenant?.plan ? plansStore.getPlan(tenant.plan) : null;
    const oldPrice = currentPlan && Number(currentPlan.price) > 0 ? Number(currentPlan.price) : 0;
    const oldDays = currentPlan ? Math.max(1, Number(currentPlan.durationDays) || 1) : 1;
    const ratio = Math.min(1, remainingMs / (oldDays * 24 * 60 * 60 * 1000));
    const credit = Math.round(oldPrice * ratio);
    const price = Number(plan.price) > 0 ? Number(plan.price) : 0;
    return {
        credit,
        amount: Math.max(0, price - credit),
        remainingDays: Math.round(remainingMs / (24 * 60 * 60 * 1000)),
        fromPlan: currentPlan ? currentPlan.key : null,
    };
}

/**
 * 把某个用户切换到指定套餐。
 *
 * 支付回调、管理员手工开通、以及续费都走这一个入口，
 * 保证「改套餐 + 顺延到期时间」只有一份实现。
 */
function activatePlan(tenantId: string, planKey: string, options: { extend?: boolean; days?: number } = {}): any {
    const plan = plansStore.getPlan(planKey);
    if (!plan) throw Object.assign(new Error('未知套餐'), { code: 'INVALID_ARGUMENT' });
    const tenant = tenantsStore.getTenant(tenantId);
    if (!tenant) throw Object.assign(new Error('用户不存在'), { code: 'NOT_FOUND' });

    // 激活码可以带自己的天数（例如「7 天体验码」），不传就用套餐配置的天数。
    const overrideDays = Number(options.days);
    const days = Number.isFinite(overrideDays) && overrideDays > 0 ? overrideDays : Number(plan.durationDays);
    const durationMs = days * 24 * 60 * 60 * 1000;
    const now = Date.now();
    // 续费在「当前到期时间」上顺延；已过期或首次订阅则从现在开始算。
    const base = options.extend === false
        ? now
        : Math.max(Number(tenant.expiresAt) || 0, now);

    return tenantsStore.updateTenant(tenantId, {
        plan: plan.key,
        maxAccounts: plansStore.planMaxAccounts(plan.key),
        expiresAt: base + durationMs,
        status: 'active',
    });
}

/** 订单视图：用户侧不需要看到回调原文。 */
function orderView(order: any): any {
    return {
        id: order.id,
        tradeNo: order.tradeNo,
        plan: order.plan,
        planLabel: order.planLabel,
        amount: order.amount,
        status: order.status,
        kind: order.kind || 'new',
        credit: Number(order.credit) || 0,
        upgradeFrom: order.upgradeFrom || null,
        channel: order.channel,
        createdAt: order.createdAt,
        paidAt: order.paidAt,
        closedAt: order.closedAt,
    };
}

function mountSubscriptionRoutes(app: Application, _ctx: AdminContext): void {
    app.get('/api/subscription/plans', (req: Request, res: Response) => {
        try {
            const identity = (req as any).identity;
            let current = null;
            let tenant: any = null;
            if (identity?.kind === 'tenant') {
                tenant = tenantsStore.getTenant(identity.tenantId);
                current = currentSubscription(tenant);
            }
            // 每个套餐带上「这个用户点它会发生什么」，前端不用自己算等级和差价。
            const plans = plansStore.publicPlanList().map((plan: any) => {
                const price = Number(plan.price) > 0 ? Number(plan.price) : 0;
                if (!tenant) {
                    return { ...plan, action: 'subscribe', credit: 0, payable: price, remainingDays: 0 };
                }
                const relation = planRelation(tenant.plan, plan.key);
                if (relation === 'same') {
                    return { ...plan, action: 'renew', credit: 0, payable: price, remainingDays: 0 };
                }
                if (relation === 'downgrade') {
                    return {
                        ...plan,
                        action: 'locked',
                        credit: 0,
                        payable: price,
                        remainingDays: 0,
                        lockReason: '当前套餐等级更高，降级需要等当前套餐到期',
                    };
                }
                if (relation === 'upgrade' || relation === 'lateral') {
                    const quote = upgradeQuote(tenant, plan);
                    return {
                        ...plan,
                        action: 'upgrade',
                        credit: quote.credit,
                        payable: quote.amount,
                        remainingDays: quote.remainingDays,
                        upgradeFrom: quote.fromPlan,
                    };
                }
                return { ...plan, action: 'subscribe', credit: 0, payable: price, remainingDays: 0 };
            });
            res.json({
                ok: true,
                data: {
                    plans,
                    current,
                    paymentConfigured: paymentConfigured(),
                    // 单独给出渠道状态：套餐没定价和渠道没配是两种不同的「不能付款」。
                    paymentReady: payment.isPaymentReady(),
                },
            });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    /** 我的订单：用户在订阅页能看到自己下过的单和支付状态。 */
    app.get('/api/subscription/orders', (req: Request, res: Response) => {
        try {
            const identity = (req as any).identity;
            if (identity?.kind !== 'tenant') return res.json({ ok: true, data: [] });
            res.json({
                ok: true,
                data: ordersStore.listOrders({ tenantId: identity.tenantId, limit: 20 }).map(orderView),
            });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/subscription/subscribe', async (req: Request, res: Response) => {
        try {
            const identity = (req as any).identity;
            if (identity?.kind !== 'tenant') {
                return res.status(403).json({ ok: false, error: '只有用户账号可以订阅套餐', errorType: 'FORBIDDEN' });
            }
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            const plan = plansStore.getPlan(body.plan);
            if (!plan || !plan.enabled) {
                return res.status(400).json({ ok: false, error: '请选择套餐', errorType: 'INVALID_ARGUMENT' });
            }
            if (!(Number(plan.price) > 0)) {
                return res.status(503).json({
                    ok: false,
                    error: `「${plan.label}」还没有定价，请联系管理员`,
                    errorType: 'PAYMENT_NOT_CONFIGURED',
                });
            }

            const tenant = tenantsStore.getTenant(identity.tenantId);
            if (!tenant) return res.status(404).json({ ok: false, error: '用户不存在', errorType: 'NOT_FOUND' });

            // 等级方向先判：低等级不能买，免得用户付了钱被降级。
            const relation = planRelation(tenant.plan, plan.key);
            if (relation === 'downgrade') {
                return res.status(409).json({
                    ok: false,
                    error: `当前套餐等级高于「${plan.label}」，不支持降级。可以继续用到到期，或升级到更高等级。`,
                    errorType: 'DOWNGRADE_NOT_ALLOWED',
                });
            }

            // 升级/同价换档：把旧套餐剩余时间折成钱抵扣；续费和新订按原价。
            const isUpgrade = relation === 'upgrade' || relation === 'lateral';
            const quote = isUpgrade ? upgradeQuote(tenant, plan) : { credit: 0, amount: Number(plan.price), remainingDays: 0, fromPlan: null };
            const amount = Math.max(0, Math.round(quote.amount));

            // 抵扣完不用再付钱：直接开通，不去收银台付 0 元。
            if (amount === 0) {
                const activated = activatePlan(tenant.id, plan.key, { extend: false });
                logger.info('升级抵扣后无需支付，已直接开通', {
                    tenantId: tenant.id,
                    from: tenant.plan,
                    plan: plan.key,
                    credit: quote.credit,
                });
                return res.json({
                    ok: true,
                    data: {
                        upgraded: true,
                        plan: plan.key,
                        planLabel: plan.label,
                        credit: quote.credit,
                        amount: 0,
                        expiresAt: activated.expiresAt,
                    },
                    message: `已升级到「${plan.label}」，剩余价值抵扣 ¥${(quote.credit / 100).toFixed(2)}，无需额外付款`,
                });
            }

            const active = payment.getActiveChannel();
            if (!active) {
                return res.status(503).json({
                    ok: false,
                    error: `支付通道尚未接入，请联系管理员为你开通 ${plan.label} 套餐`,
                    errorType: 'PAYMENT_NOT_CONFIGURED',
                });
            }

            // 同套餐、同金额已有未支付单就复用，避免用户连点几下刷出一堆 pending。
            // 金额必须一起比：升级单的金额是差价，和续费单不是一回事。
            let order = ordersStore.findPendingOrder(tenant.id, plan.key, amount);
            if (!order) {
                order = ordersStore.createOrder({
                    tenantId: tenant.id,
                    tenantName: tenant.name,
                    username: tenant.username,
                    plan: plan.key,
                    planLabel: plan.label,
                    amount,
                    channel: active.definition.id,
                    kind: isUpgrade ? 'upgrade' : (relation === 'same' ? 'renew' : 'new'),
                    upgradeFrom: isUpgrade ? tenant.plan : null,
                    credit: quote.credit,
                });
            }

            const baseUrl = payment.requestBaseUrl(req);
            const { payUrl } = await active.definition.createPayment(active.config, {
                tradeNo: order.tradeNo,
                subject: isUpgrade
                    ? `${plan.label} 升级差价 · ${plan.durationDays} 天`
                    : `${plan.label} · ${plan.durationDays} 天`,
                amount: order.amount,
                notifyUrl: `${baseUrl}/api/pay/notify/${active.definition.id}`,
                returnUrl: `${baseUrl}/api/pay/return/${active.definition.id}`,
            });

            logger.info('已创建订阅订单', {
                tradeNo: order.tradeNo,
                tenantId: tenant.id,
                plan: plan.key,
                amount: order.amount,
                kind: order.kind,
                credit: order.credit,
            });
            res.json({ ok: true, data: { payUrl, tradeNo: order.tradeNo, amount: order.amount, credit: quote.credit } });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });
}

module.exports = { mountSubscriptionRoutes, activatePlan, paymentConfigured, orderView, planRelation, upgradeQuote };
