import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

/**
 * 激活码：管理端发卡 + 用户端兑换。
 *
 * 两条链路刻意分开：
 * - `/api/activation-codes/*` 只给平台管理员，发卡、作废、导出；
 * - `/api/activation/redeem` 只给租户，且必须放行「未订阅」用户——
 *   这是他们唯一的开通方式之一（另一个是在线支付）。
 *
 * 兑换复用 subscription 的 activatePlan，套餐、配额、到期顺延只有一份实现。
 * 整个「校验码 → 占用码 → 开通套餐」包在一个事务里：开通失败（比如套餐被删了）
 * 会连占用一起回滚，用户还能拿这张码去找管理员换，不会变成一张废码。
 */

const plansStore = require('../../models/store/plans');
const tenantsStore = require('../../models/store/tenants');
const ordersStore = require('../../models/store/orders');
const activationStore = require('../../models/store/activation-codes');
const sqlite = require('../../services/sqlite-db');
const { activatePlan, planRelation } = require('./subscription-routes');
const { createAuthRequired, handleApiError, requirePlatformAdmin } = require('./middleware');

const STATUS_LABEL: Record<string, string> = {
    unused: '未使用',
    used: '已使用',
    void: '已作废',
};

/** 对外展示统一带横线，方便用户照着抄。 */
function toView(record: any): any {
    return { ...record, code: activationStore.formatCode(record.code) };
}

function invalidArgument(message: string): Error {
    return Object.assign(new Error(message), { code: 'INVALID_ARGUMENT' });
}

function csvCell(value: unknown): string {
    const text = value === null || value === undefined ? '' : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function formatTime(timestamp: number | null): string {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function mountActivationRoutes(app: Application, ctx: AdminContext): void {
    const authRequired = createAuthRequired(ctx);

    app.use('/api/activation-codes', requirePlatformAdmin);

    /** 列表 + 各状态计数（计数是全局的，不受当前筛选影响）。 */
    app.get('/api/activation-codes', (req: Request, res: Response) => {
        try {
            const query = req.query as any;
            const result = activationStore.listCodes({
                status: query.status,
                plan: query.plan,
                batchId: query.batchId,
                keyword: query.keyword,
                limit: query.limit,
                offset: query.offset,
            });
            res.json({
                ok: true,
                data: {
                    items: result.items.map(toView),
                    total: result.total,
                    stats: activationStore.stats(),
                },
            });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    /** 导出 CSV：只导出码本身和状态，不含任何用户密码之类的东西。 */
    app.get('/api/activation-codes/export', (req: Request, res: Response) => {
        try {
            const query = req.query as any;
            const result = activationStore.listCodes({
                status: query.status,
                plan: query.plan,
                batchId: query.batchId,
                keyword: query.keyword,
                limit: 200,
                offset: Number(query.offset) || 0,
            });
            const header = ['激活码', '套餐', '天数', '实收单价', '状态', '批次', '备注', '生成时间', '码有效期', '使用时间', '使用人'];
            const lines = [header.join(',')];
            for (const record of result.items) {
                lines.push([
                    activationStore.formatCode(record.code),
                    record.planLabel || record.plan,
                    record.days,
                    record.price === null ? '' : (record.price / 100).toFixed(2),
                    STATUS_LABEL[record.status] || record.status,
                    record.batchId,
                    record.note,
                    formatTime(record.createdAt),
                    record.expiresAt ? formatTime(record.expiresAt) : '永久',
                    formatTime(record.usedAt),
                    record.usedByUsername || '',
                ].map(csvCell).join(','));
            }
            // BOM：不加的话 Excel 打开中文是乱码。
            const csv = `\uFEFF${lines.join('\r\n')}`;
            res.setHeader('Content-Type', 'text/csv; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="activation-codes-${Date.now()}.csv"`);
            res.send(csv);
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    /** 批量生成。天数默认取套餐配置，允许覆盖（体验码、年卡这类特殊批次）。 */
    app.post('/api/activation-codes', (req: Request, res: Response) => {
        try {
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            const plan = plansStore.getPlan(body.plan);
            if (!plan) return res.status(400).json({ ok: false, error: '请选择有效的套餐', errorType: 'INVALID_ARGUMENT' });

            const days = Number(body.days) > 0 ? Math.trunc(Number(body.days)) : Number(plan.durationDays);
            // 实收单价：不填就按套餐标价，填 0 表示赠送（兑换时仍会落 0 元订单，便于统计发放量）。
            const price = body.price === undefined || body.price === null || body.price === ''
                ? Number(plan.price) || 0
                : Math.round(Number(body.price));
            const created = activationStore.generateCodes({
                plan: plan.key,
                planLabel: plan.label,
                days,
                count: body.count,
                price,
                note: body.note,
                expiresAt: body.expiresAt,
            });
            res.json({
                ok: true,
                data: {
                    batchId: created[0]?.batchId || '',
                    items: created.map(toView),
                },
                message: `已生成 ${created.length} 张激活码`,
            });
        }
        catch (e: any) {
            if (e?.code === 'INVALID_ARGUMENT') {
                return res.status(400).json({ ok: false, error: e.message, errorType: 'INVALID_ARGUMENT' });
            }
            handleApiError(res, e);
        }
    });

    /** 整批作废：只影响未使用的码。 */
    app.post('/api/activation-codes/void-batch', (req: Request, res: Response) => {
        try {
            const batchId = String(req.body?.batchId || '').trim();
            if (!batchId) throw invalidArgument('缺少批次号');
            const changed = activationStore.voidBatch(batchId);
            res.json({ ok: true, data: { changed }, message: `已作废 ${changed} 张未使用的激活码` });
        }
        catch (e: any) {
            if (e?.code === 'INVALID_ARGUMENT') {
                return res.status(400).json({ ok: false, error: e.message, errorType: 'INVALID_ARGUMENT' });
            }
            handleApiError(res, e);
        }
    });

    app.post('/api/activation-codes/:code/void', (req: Request, res: Response) => {
        try {
            const record = activationStore.voidCode(req.params.code);
            res.json({ ok: true, data: toView(record) });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.delete('/api/activation-codes/:code', (req: Request, res: Response) => {
        try {
            activationStore.deleteCode(req.params.code);
            res.json({ ok: true });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    /**
     * 用户兑换。
     *
     * 未订阅用户也要能调，所以 `/activation/redeem` 在 middleware 的
     * TENANT_WRITE_GUARD_EXEMPT 白名单里——否则「先订阅才能操作」会把兑换自己锁死。
     */
    app.post('/api/activation/redeem', authRequired, (req: Request, res: Response) => {
        try {
            const identity = (req as any).identity;
            if (identity?.kind !== 'tenant') {
                return res.status(403).json({ ok: false, error: '只有用户账号可以兑换激活码', errorType: 'FORBIDDEN' });
            }
            const code = activationStore.normalizeCode(req.body?.code);
            if (!code) {
                return res.status(400).json({ ok: false, error: '请输入激活码', errorType: 'INVALID_ARGUMENT' });
            }
            const tenant = tenantsStore.getTenant(identity.tenantId);
            if (!tenant) return res.status(404).json({ ok: false, error: '用户不存在', errorType: 'NOT_FOUND' });

            const result = sqlite.tx(() => {
                const record = activationStore.claimCode(code, { id: tenant.id, username: tenant.username });
                const plan = plansStore.getPlan(record.plan);
                if (!plan) {
                    // 抛错 → 整个事务回滚，码回到未使用，用户可以找管理员换一张。
                    throw Object.assign(
                        new Error('该激活码对应的套餐已下架，请联系管理员更换'),
                        { code: 'CODE_PLAN_MISSING' },
                    );
                }
                // 等级规则和在线购买一致：高等级不能靠一张低等级码降下来。
                const relation = planRelation(tenant.plan, plan.key);
                if (relation === 'downgrade') {
                    throw Object.assign(
                        new Error(`当前套餐等级高于「${plan.label}」，不能降级。可以等当前套餐到期后再兑换，或换一张更高等级的码。`),
                        { code: 'CODE_PLAN_LOWER' },
                    );
                }
                // 同套餐才顺延；升级/换档从现在重新算，旧剩余时间作废（码本身已付费，不涉及差价）。
                const activated = activatePlan(tenant.id, plan.key, { extend: relation === 'same', days: record.days });
                activationStore.markUsedPlan(record.code, plan.label);

                /*
                 * 落一笔「已支付」订单，收入统计才有这笔钱。
                 *
                 * 金额取码上记录的实收单价（0 = 赠送），不是套餐标价：
                 * 代理拿货通常有折扣，按标价计会把收入算虚。
                 * 这条订单也进订单页，对账时能对上「哪张码、谁兑的、多少钱」。
                 */
                const amount = record.price === null ? (Number(plan.price) || 0) : record.price;
                const order = ordersStore.createOrder({
                    tenantId: tenant.id,
                    tenantName: tenant.name,
                    username: tenant.username,
                    plan: plan.key,
                    planLabel: plan.label,
                    amount,
                    channel: 'activation',
                    kind: 'code',
                });
                ordersStore.markPaid(order.id, {
                    note: `激活码 ${activationStore.formatCode(record.code)}`,
                });

                return { record, plan, activated, relation, amount, orderId: order.id };
            });

            res.json({
                ok: true,
                data: {
                    code: activationStore.formatCode(result.record.code),
                    plan: result.plan.key,
                    planLabel: result.plan.label,
                    days: result.record.days,
                    maxAccounts: result.activated.maxAccounts,
                    expiresAt: result.activated.expiresAt,
                    status: result.activated.status,
                    relation: result.relation,
                    amount: result.amount,
                    orderId: result.orderId,
                },
                message: result.relation === 'same'
                    ? `兑换成功，「${result.plan.label}」已续费 ${result.record.days} 天，到期时间顺延`
                    : `兑换成功，已开通「${result.plan.label}」${result.record.days} 天`,
            });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });
}

module.exports = { mountActivationRoutes };
