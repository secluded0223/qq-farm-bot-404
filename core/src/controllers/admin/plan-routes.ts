import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

/**
 * 套餐与价格管理（仅平台管理员）。
 *
 * 开源项目给别人用时不该为了加一档套餐去改代码，所以整张套餐表放在
 * data/plans.json，这里提供增删改查。订阅页、用户抽屉、订单计价都读同一份数据。
 *
 * 两条硬规则：
 * - key 是关联键（tenants.plan / orders.plan），创建后不可改；
 * - 有用户在用的套餐不允许删除，只能「下架」——下架只是订阅页不展示，不影响已订阅的人。
 */

const plansStore = require('../../models/store/plans');
const tenantsStore = require('../../models/store/tenants');
const { handleApiError, requirePlatformAdmin } = require('./middleware');

function withUsage(plan: any): any {
    return { ...plan, tenantCount: tenantsStore.countTenantsByPlan(plan.key) };
}

function mountPlanRoutes(app: Application, _ctx: AdminContext): void {
    app.use('/api/plans', requirePlatformAdmin);

    app.get('/api/plans', (_req: Request, res: Response) => {
        try {
            res.json({ ok: true, data: plansStore.getPlans().map(withUsage) });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/plans', (req: Request, res: Response) => {
        try {
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            const plan = plansStore.createPlan({
                key: body.key,
                label: body.label,
                maxAccounts: body.maxAccounts,
                price: body.price,
                durationDays: body.durationDays,
                description: body.description,
                enabled: body.enabled,
                sort: body.sort,
            });
            res.json({ ok: true, data: withUsage(plan) });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.patch('/api/plans/:key', (req: Request, res: Response) => {
        try {
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            // key 不允许通过 PATCH 改：它是 tenants.plan 的关联键，改了老用户就断链。
            if (body.key !== undefined && String(body.key).toLowerCase() !== String(req.params.key).toLowerCase()) {
                return res.status(400).json({ ok: false, error: '套餐标识创建后不可修改', errorType: 'INVALID_ARGUMENT' });
            }
            const plan = plansStore.updatePlan(req.params.key, {
                label: body.label,
                maxAccounts: body.maxAccounts,
                price: body.price,
                durationDays: body.durationDays,
                description: body.description,
                enabled: body.enabled,
                sort: body.sort,
            });
            res.json({ ok: true, data: withUsage(plan) });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.delete('/api/plans/:key', (req: Request, res: Response) => {
        try {
            const plan = plansStore.getPlan(req.params.key);
            if (!plan) return res.status(404).json({ ok: false, error: '套餐不存在', errorType: 'NOT_FOUND' });
            const used = tenantsStore.countTenantsByPlan(plan.key);
            if (used > 0) {
                return res.status(409).json({
                    ok: false,
                    error: `还有 ${used} 个用户在使用该套餐，请先给他们换套餐，或改为「下架」`,
                    errorType: 'CONFLICT',
                });
            }
            plansStore.deletePlan(plan.key);
            res.json({ ok: true });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });
}

module.exports = { mountPlanRoutes };
