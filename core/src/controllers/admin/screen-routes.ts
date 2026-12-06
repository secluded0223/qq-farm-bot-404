import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

/**
 * 站点大屏（仅平台管理员）。
 *
 * 一次请求把大屏需要的所有数据拼好，而不是让前端打 N 个接口：
 * - 账号维度：`provider.getStatus()` 读的是 worker 内存快照，纯同步、无网络往返，
 *   所以 100 个账号也就一次循环，比前端并发 100 个 /api/status 便宜得多；
 * - 财务维度：全部走 SQLite 聚合（金额单位是「分」）；
 * - 系统维度：进程内存 / 宿主内存 / 数据库文件大小。
 *
 * 前端每 5 秒拉一次这个接口，实时日志再走 socket 增量追加。
 */

const fs = require('node:fs');
const os = require('node:os');
const { getAccountList, handleApiError, requirePlatformAdmin } = require('./middleware');
const tenantsStore = require('../../models/store/tenants');
const plansStore = require('../../models/store/plans');
const ordersStore = require('../../models/store/orders');
const sqlite = require('../../services/sqlite-db');

/** 日志里带 ACE/TSDK 的是游戏侧噪声，前端日志面板本来就不显示，大屏也不占位。 */
function isNoisyLog(entry: any): boolean {
    const text = [entry?.tag, entry?.msg, entry?.reason, entry?.action]
        .filter(Boolean)
        .join(' ');
    return /\b(?:ACE|TSDK)\b/i.test(text);
}

function accountRows(ctx: AdminContext, tenantById: Map<string, any>): any[] {
    const accounts = getAccountList(ctx);
    const canReadStatus = !!(ctx.provider && typeof ctx.provider.getStatus === 'function');
    return accounts.map((account: any) => {
        const id = String(account?.id || '');
        let status: any = null;
        if (canReadStatus) {
            try {
                status = ctx.provider.getStatus(id);
            }
            catch {
                status = null;
            }
        }
        const live = (status && typeof status.status === 'object' && status.status) ? status.status : {};
        const tenantId = String(account?.tenantId || '');
        return {
            id,
            name: String(live.name || account?.nick || account?.name || id),
            platform: String(account?.platform || live.platform || ''),
            tenantId,
            tenantName: String(tenantById.get(tenantId)?.name || ''),
            running: !!account?.running,
            connected: !!(status && status.connection && status.connection.connected),
            level: Number(live.level) || 0,
            gold: Number(live.gold) || 0,
            sessionGold: Number(status?.sessionGoldGained) || 0,
            uptime: Number(status?.uptime) || 0,
            wsError: (status && status.wsError) || null,
        };
    });
}

function planDistribution(tenants: any[]): any[] {
    const plans = plansStore.getPlans() || [];
    const counts = new Map<string, number>();
    for (const tenant of tenants) {
        const key = String(tenant?.plan || '');
        counts.set(key, (counts.get(key) || 0) + 1);
    }

    const list = plans.map((plan: any) => ({
        key: plan.key,
        label: plan.label,
        count: counts.get(plan.key) || 0,
    }));

    // 套餐被删了但用户还挂着旧 key：单列一项，否则这批人会被算进「未订阅」。
    const known = new Set(plans.map((plan: any) => String(plan.key)));
    let orphan = 0;
    for (const [key, count] of counts) {
        if (key && !known.has(key)) orphan += count;
    }
    if (counts.get('')) list.push({ key: '', label: '未订阅', count: counts.get('') || 0 });
    if (orphan) list.push({ key: '__orphan', label: '套餐已失效', count: orphan });
    return list;
}

function systemSnapshot(): any {
    const memory = process.memoryUsage();
    let dbSize = 0;
    try {
        dbSize = fs.statSync(sqlite.DB_FILE).size;
    }
    catch {
        dbSize = 0;
    }
    // WAL 模式下 -wal 文件可能比主库还大，一起算才是真实磁盘占用。
    let walSize = 0;
    try {
        walSize = fs.statSync(`${sqlite.DB_FILE}-wal`).size;
    }
    catch {
        walSize = 0;
    }
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    return {
        rss: memory.rss,
        heapUsed: memory.heapUsed,
        heapTotal: memory.heapTotal,
        uptime: Math.round(process.uptime()),
        totalMem,
        freeMem,
        usedMem: Math.max(0, totalMem - freeMem),
        cpuCount: os.cpus().length,
        load1: Number(os.loadavg()[0]) || 0,
        nodeVersion: process.version,
        dbSize,
        dbWalSize: walSize,
    };
}

function mountScreenRoutes(app: Application, ctx: AdminContext): void {
    app.use('/api/screen', requirePlatformAdmin);

    app.get('/api/screen/overview', (_req: Request, res: Response) => {
        try {
            const tenantList: any[] = tenantsStore.getTenants().tenants || [];
            const tenantById = new Map<string, any>(tenantList.map((tenant: any) => [String(tenant.id), tenant]));
            const accounts = accountRows(ctx, tenantById);

            const total = accounts.length;
            const connected = accounts.filter(item => item.connected).length;
            const running = accounts.filter(item => item.running).length;
            const abnormal = accounts.filter(item => item.running && !item.connected).length;
            const activeTenantIds = new Set(
                accounts.filter(item => item.connected && item.tenantId).map(item => item.tenantId),
            );

            const expired = tenantList.filter((tenant: any) => tenantsStore.isExpired(tenant)).length;
            const subscribed = tenantList.filter((tenant: any) => tenantsStore.isSubscribed(tenant)).length;
            const disabled = tenantList.filter((tenant: any) => tenant.status === 'disabled').length;

            // 配额：-1 表示不限，只要有一个人不限，总量就没有意义。
            let quotaLimit = 0;
            let quotaUnlimited = false;
            for (const tenant of tenantList) {
                if (tenant.status === 'disabled') continue;
                const max = Number(tenant.maxAccounts);
                if (max === -1) quotaUnlimited = true;
                else if (max > 0) quotaLimit += max;
            }

            const startOfToday = new Date();
            startOfToday.setHours(0, 0, 0, 0);
            const orderStats = ordersStore.stats();

            let logs: any[] = [];
            try {
                const raw = ctx.provider && typeof ctx.provider.getLogs === 'function'
                    ? ctx.provider.getLogs('', { limit: 60 })
                    : [];
                logs = (Array.isArray(raw) ? raw : [])
                    .filter((entry: any) => !isNoisyLog(entry))
                    .slice(-40)
                    .reverse();
            }
            catch {
                logs = [];
            }

            res.json({
                ok: true,
                data: {
                    ts: Date.now(),
                    accounts,
                    totals: {
                        accounts: total,
                        running,
                        connected,
                        offline: Math.max(0, total - connected),
                        abnormal,
                        activeTenants: activeTenantIds.size,
                        tenants: tenantList.length,
                        subscribed,
                        expired,
                        disabled,
                        sessionGold: accounts.reduce((sum, item) => sum + item.sessionGold, 0),
                    },
                    quota: {
                        used: total,
                        limit: quotaUnlimited ? -1 : quotaLimit,
                        unlimited: quotaUnlimited,
                    },
                    plans: planDistribution(tenantList),
                    orders: {
                        ...orderStats,
                        hourly: ordersStore.hourlyRevenue(startOfToday.getTime()),
                    },
                    system: systemSnapshot(),
                    logs,
                },
            });
        }
        catch (error: any) {
            handleApiError(res, error);
        }
    });
}

module.exports = { mountScreenRoutes };
