import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

/**
 * 租户管理接口（仅平台管理员）。
 *
 * 这里只做控制面：开通、改套餐、重置密码、停用、转移账号。
 * 账号数据本身仍按 accountId 分片，转移只改 accounts.json 上的 tenantId，不动任何目录。
 */

const tenantsStore = require('../../models/store/tenants');
const plansStore = require('../../models/store/plans');
const { getAccountList, handleApiError, requirePlatformAdmin } = require('./middleware');
const { countTenantAccounts } = require('../../services/account-ownership');
const { assertCanAddAccount } = require('../../services/tenant-quota');

function accountsOf(ctx: AdminContext, tenantId: string): any[] {
    return getAccountList(ctx).filter(
        (account: any) => String(account?.tenantId || '') === String(tenantId),
    );
}

function tenantSummary(ctx: AdminContext, tenant: any): any {
    const accounts = getAccountList(ctx);
    // 只回公开字段：passwordHash 绝不能出接口，即使调用方传了原始记录也在这里剥掉。
    const { passwordHash, ...safe } = tenant || {};
    return {
        ...safe,
        accountCount: countTenantAccounts(tenant.id, accounts),
        subscribed: tenantsStore.isSubscribed(tenant),
        // 套餐被删但用户还挂着这个 key：后台要能提示「套餐已失效」，否则看起来像正常订阅。
        planMissing: !!tenant.plan && !plansStore.hasPlan(tenant.plan),
        overQuota: tenant.maxAccounts !== -1 && countTenantAccounts(tenant.id, accounts) > tenant.maxAccounts,
        isExpired: tenantsStore.isExpired(tenant),
        isInGrace: tenantsStore.isExpired(tenant) && tenantsStore.isInGrace(tenant),
    };
}

function parseExpiresAt(value: unknown): number | null | undefined {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) {
        throw Object.assign(new Error('到期时间格式不正确'), { code: 'INVALID_ARGUMENT' });
    }
    return number;
}

function mountTenantRoutes(app: Application, ctx: AdminContext): void {
    app.use('/api/tenants', requirePlatformAdmin);

    // 新建用户抽屉要展示「初始密码是什么」，由后端下发，避免前后端各写一份对不上。
    app.get('/api/tenants/defaults', (_req: Request, res: Response) => {
        res.json({
            ok: true,
            data: {
                defaultPassword: tenantsStore.DEFAULT_TENANT_PASSWORD,
                mustChangePassword: true,
            },
        });
    });

    // 用户抽屉里的套餐下拉：连已下架的也返回，否则老用户会被显示成「未知套餐」。
    app.get('/api/tenants/plans', (_req: Request, res: Response) => {
        res.json({ ok: true, data: plansStore.getPlans() });
    });

    app.get('/api/tenants', (req: Request, res: Response) => {
        try {
            const keyword = String(req.query.q || '').trim().toLowerCase();
            const status = String(req.query.status || '').trim();
            const all = tenantsStore.getTenants().tenants
                .map((tenant: any) => tenantSummary(ctx, tenant))
                .filter((tenant: any) => (!status || tenant.status === status))
                .filter((tenant: any) => !keyword
                    || String(tenant.name || '').toLowerCase().includes(keyword)
                    || String(tenant.username || '').toLowerCase().includes(keyword));
            res.json({ ok: true, data: all });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.get('/api/tenants/:id', (req: Request, res: Response) => {
        try {
            const tenant = tenantsStore.getTenant(req.params.id);
            if (!tenant) return res.status(404).json({ ok: false, error: '用户不存在' });
            const { publicTenant } = tenantsStore;
            const summary = tenantSummary(ctx, publicTenant(tenant));            res.json({
                ok: true,
                data: {
                    ...summary,
                    accounts: accountsOf(ctx, tenant.id).map((account: any) => ({
                        id: account.id,
                        name: account.name,
                        platform: account.platform,
                        uin: account.uin,
                        createdAt: account.createdAt,
                        credentialDecryptError: account.credentialDecryptError === true,
                    })),
                },
            });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/tenants', (req: Request, res: Response) => {
        try {
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            const tenant = tenantsStore.createTenant({
                name: body.name,
                username: body.username,
                password: body.password,
                plan: body.plan,
                maxAccounts: body.maxAccounts,
                expiresAt: parseExpiresAt(body.expiresAt),
                graceDays: body.graceDays,
            });
            res.json({ ok: true, data: tenantSummary(ctx, tenant) });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.patch('/api/tenants/:id', async (req: Request, res: Response) => {
        try {
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            const before = tenantsStore.getTenant(req.params.id);
            if (!before) return res.status(404).json({ ok: false, error: '用户不存在' });

            const tenant = tenantsStore.updateTenant(req.params.id, {
                name: body.name,
                plan: body.plan,
                status: body.status,
                maxAccounts: body.maxAccounts,
                expiresAt: parseExpiresAt(body.expiresAt),
                graceDays: body.graceDays,
            });

            // 停用立即生效：吊销会话 + 断开 socket + 停掉该租户全部 worker。
            if (tenant.status === 'disabled') {
                ctx.tokens.deleteByTenant(tenant.id);
                try {
                    require('./socket').disconnectTenantSockets(ctx, tenant.id);
                }
                catch {
                    // socket 未初始化时忽略
                }
                for (const account of accountsOf(ctx, tenant.id)) {
                    try {
                        ctx.provider.stopAccount(String(account.id));
                    }
                    catch {
                        // 单个账号停止失败不影响停用结果
                    }
                }
            }

            res.json({ ok: true, data: tenantSummary(ctx, tenant) });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    /**
     * 一键开通 / 手工补单：管理员给用户直接开套餐（用户转账后由平台操作）。
     * 复用订阅回调同一个 activatePlan，保证「改套餐 + 顺延到期」只有一份实现。
     */
    app.post('/api/tenants/:id/activate', (req: Request, res: Response) => {
        try {
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            const planKey = String(body.plan || '').trim();
            if (!planKey) return res.status(400).json({ ok: false, error: '请选择套餐', errorType: 'INVALID_ARGUMENT' });
            const { activatePlan } = require('./subscription-routes');
            // extend=false 表示「从现在开始重算」，用于补开而非续费。
            const tenant = activatePlan(req.params.id, planKey, { extend: body.extend !== false });
            res.json({ ok: true, data: tenantSummary(ctx, tenant) });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/tenants/:id/password', (req: Request, res: Response) => {
        try {
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            if (!body.password) return res.status(400).json({ ok: false, error: '请提供新密码' });
            const tenant = tenantsStore.updateTenant(req.params.id, { password: String(body.password) });
            // 重置密码后旧会话必须全部失效。
            ctx.tokens.deleteByTenant(tenant.id);
            try {
                require('./socket').disconnectTenantSockets(ctx, tenant.id);
            }
            catch {
                // ignore
            }
            res.json({ ok: true, data: { id: tenant.id, username: tenant.username } });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.post('/api/tenants/:id/transfer-accounts', (req: Request, res: Response) => {
        try {
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            const targetId = String(body.toTenantId || '').trim();
            const ids: string[] = (Array.isArray(body.accountIds) ? body.accountIds : []).map((id: any) => String(id));
            if (!targetId || ids.length === 0) {
                return res.status(400).json({ ok: false, error: '请选择目标用户和账号' });
            }
            const target = tenantsStore.getTenant(targetId);
            if (!target) return res.status(404).json({ ok: false, error: '目标用户不存在' });

            const accounts = getAccountList(ctx);
            const targetCount = countTenantAccounts(targetId, accounts);
            const movable = ids.filter(id => {
                const account = accounts.find((item: any) => String(item.id) === id);
                return account && String(account.tenantId || '') === String(req.params.id);
            });
            if (movable.length !== ids.length) {
                return res.status(400).json({ ok: false, error: '存在不属于该用户的账号' });
            }
            // 逐个校验目标配额，超额直接拒绝整单，避免转一半。
            for (let index = 0; index < movable.length; index += 1) {
                assertCanAddAccount(targetId, targetCount + index);
            }

            require('../../models/store').reassignTenant(movable, targetId);
            res.json({ ok: true, data: { moved: movable.length, toTenantId: targetId } });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.delete('/api/tenants/:id', (req: Request, res: Response) => {
        try {
            const tenant = tenantsStore.getTenant(req.params.id);
            if (!tenant) return res.status(404).json({ ok: false, error: '用户不存在' });
            const count = countTenantAccounts(tenant.id, getAccountList(ctx));
            if (count > 0) {
                return res.status(409).json({
                    ok: false,
                    error: `该用户下还有 ${count} 个账号，请先转移或删除后再停用租户`,
                    errorType: 'CONFLICT',
                });
            }
            tenantsStore.updateTenant(tenant.id, { status: 'disabled' });
            ctx.tokens.deleteByTenant(tenant.id);
            try {
                require('./socket').disconnectTenantSockets(ctx, tenant.id);
            }
            catch {
                // ignore
            }
            res.json({ ok: true });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });
}

module.exports = { mountTenantRoutes };
