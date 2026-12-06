import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

/**
 * 订单管理（仅平台管理员）。
 *
 * 只做三件事：看单、补单、关单。
 * - 补单用于「用户线下转账/支付回调丢了」的场景，走和回调同一个 markPaid + activatePlan，
 *   所以不会出现「补了单但套餐没开」或「开了两次」；
 * - 关单只允许关掉未支付的，已支付的不能动，避免把收入抹掉。
 */

const ordersStore = require('../../models/store/orders');
const plansStore = require('../../models/store/plans');
const { handleApiError, requirePlatformAdmin } = require('./middleware');

function orderView(order: any): any {
    return {
        ...order,
        // 套餐可能已被删除，前端要能显示「已失效」而不是空字符串。
        planExists: !!order.plan && plansStore.hasPlan(order.plan),
    };
}

function mountOrderRoutes(app: Application, _ctx: AdminContext): void {
    app.use('/api/orders', requirePlatformAdmin);

    app.get('/api/orders', (req: Request, res: Response) => {
        try {
            const status = String(req.query.status || '').trim();
            const keyword = String(req.query.q || '').trim();
            const tenantId = String(req.query.tenantId || '').trim();
            res.json({
                ok: true,
                data: {
                    orders: ordersStore.listOrders({ status, keyword, tenantId, limit: 200 }).map(orderView),
                    stats: ordersStore.stats(),
                },
            });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    /** 手工补单：确认已收到钱，直接把订单置为已支付并开通套餐。 */
    app.post('/api/orders/:id/complete', (req: Request, res: Response) => {
        try {
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            const order = ordersStore.getOrder(req.params.id);
            if (!order) return res.status(404).json({ ok: false, error: '订单不存在', errorType: 'NOT_FOUND' });
            if (order.status === 'paid') {
                return res.status(409).json({ ok: false, error: '该订单已支付，无需补单', errorType: 'CONFLICT' });
            }

            const { activatePlan } = require('./subscription-routes');
            const note = String(body.note || '管理员手工补单');
            const { changed } = ordersStore.markPaid(order.id, { note });
            // 只有真的从 pending 改成 paid 才开通，重复点补单不会把到期时间顺延两次。
            // 升级单从现在重新算（补的是差价），续费/新订在现有到期时间上顺延。
            const tenant = changed
                ? activatePlan(order.tenantId, order.plan, { extend: order.kind !== 'upgrade' })
                : null;
            res.json({ ok: true, data: { order: orderView(ordersStore.getOrder(order.id)), changed, tenant } });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/orders/:id/close', (req: Request, res: Response) => {
        try {
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            const order = ordersStore.closeOrder(req.params.id, String(body.note || '管理员关闭'));
            res.json({ ok: true, data: orderView(order) });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });
}

module.exports = { mountOrderRoutes };
