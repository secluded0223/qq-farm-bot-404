import type { AdminContext } from './context';
export {};

/**
 * Admin panel HTTP server orchestrator.
 * Thin wrapper that wires up Express, routes, Socket.IO, and shared context.
 */
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

const { CONFIG } = require('../../config/config');
const { getResourcePath } = require('../../config/runtime-paths');
const { createModuleLogger } = require('../../services/logger');

const { createAdminContext } = require('./context');
const { mountAuthRoutes } = require('./auth-routes');
const { mountRegisterRoutes } = require('./register-routes');
const { mountAccountRoutes } = require('./account-routes');
const { mountFarmRoutes } = require('./farm-routes');
const { mountFriendRoutes } = require('./friend-routes');
const { mountActivityCenterRoutes } = require('./activity-center-routes');
const { mountCommerceRoutes } = require('./commerce-routes');
const { mountDebugRoutes } = require('./debug-routes');
const { mountUpdateRoutes } = require('./update-routes');
const { mountWxLoginRoutes } = require('./wx-login-routes');
const { mountQqLoginRoutes } = require('./qq-login-routes');
const { mountGiftCodeRoutes } = require('./giftcode-routes');
const { mountCloseFriendRoutes } = require('./close-friend-routes');
const { mountTenantRoutes } = require('./tenant-routes');
const { mountPlanRoutes } = require('./plan-routes');
const { mountOrderRoutes } = require('./order-routes');
const { mountPaymentRoutes } = require('./payment-routes');
const { mountSubscriptionRoutes } = require('./subscription-routes');
const { mountActivationRoutes } = require('./activation-routes');
const { mountScreenRoutes } = require('./screen-routes');
const { handleApiError } = require('./middleware');
const {
    setupSocketIO,
    emitRealtimeStatus: _emitStatus,
    emitRealtimeLog: _emitLog,
    emitRealtimeAccountLog: _emitAccountLog,
} = require('./socket');

const adminLogger = createModuleLogger('admin');

let ctx: AdminContext | null = null;

/**
 * 给 Express 的处理器统一加异常兜底。
 *
 * Express 4 只捕获同步抛出的异常；`async` 处理器里同步 throw（典型：
 * `const id = getAccId(ctx, req)` 写在 try 外面）会变成 rejected promise，
 * Express 看不见 → unhandledRejection → Node 18 起直接结束进程。
 * 实测一个租户带着别人的 x-account-id 请求 /api/status 就能把整个面板打挂，
 * 所以这里在挂载路由前把所有处理器包一层，异常一律交给错误中间件。
 */
function guardRouteHandlers(app: any): void {
    const methods = ['get', 'post', 'put', 'patch', 'delete', 'all', 'use'];
    for (const method of methods) {
        const original = app[method].bind(app);
        app[method] = (...args: any[]) => original(...args.map((arg: any) => {
            if (typeof arg !== 'function') return arg;
            // 4 个参数是错误中间件，必须保持原签名。
            if (arg.length >= 4) return arg;
            return function guardedHandler(req: any, res: any, next: any) {
                try {
                    const result = arg(req, res, next);
                    if (result && typeof result.then === 'function') {
                        result.catch((error: any) => next(error));
                    }
                    return result;
                }
                catch (error: any) {
                    next(error);
                    return undefined;
                }
            };
        }));
    }
}

function startAdminServer(dataProvider: any): void {
    if (ctx) return;

    ctx = createAdminContext(dataProvider);

    // 最后一道保险：漏网的 promise rejection 只记日志，不让整个面板退出。
    // 农场机器人是长驻进程，为一条请求挂掉全站不划算；堆栈照样进日志便于排查。
    process.on('unhandledRejection', (reason: any) => {
        adminLogger.error('未处理的 Promise 异常', {
            error: reason?.message || String(reason),
            stack: reason?.stack || '',
        });
    });

    // 套餐表首次启动时写入默认三档：提前在这里加载，让 data/plans.json 立刻可见可改，
    // 也让种子/读写失败在启动日志里暴露，而不是等用户点订阅页才报错。
    try {
        require('../../models/store/plans').getPlans();
    }
    catch (error: any) {
        adminLogger.error('套餐表加载失败', { error: error?.message || String(error) });
    }

    const app = express();
    app.set('trust proxy', true);
    app.use(express.json());

    ctx.app = app;

    app.use((req: any, res: any, next: any) => {
        const allowedOrigins: string[] = CONFIG.ALLOWED_ORIGINS || ['http://localhost:5173', 'http://localhost:3000', 'http://127.0.0.1:5173'];
        const origin = req.headers.origin;

        if (origin && allowedOrigins.includes(origin)) {
            res.header('Access-Control-Allow-Origin', origin);
        } else if (!origin) {
            res.header('Access-Control-Allow-Origin', '*');
        }

        res.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS, PUT');
        res.header('Access-Control-Allow-Headers', 'Content-Type, x-account-id, x-admin-token, x-proxy-api-key, x-proxy-api-url, x-proxy-app-id');
        res.header('Access-Control-Allow-Credentials', 'true');
        res.header('Access-Control-Max-Age', '86400');

        if (req.method === 'OPTIONS') return res.sendStatus(200);
        next();
    });

    const webDist = path.join(__dirname, '../../../../web/dist');
    if (fs.existsSync(webDist)) {
        // redirect: false 是必须的，不是可选优化。
        //
        // web/dist 里既有前端产物，也有活动素材目录（web/dist/activity/ 放的是
        // 川蜀纪行、奶茶、萌宠日记的图片）。这些目录名和 SPA 路由同名时，
        // express.static 默认会把 /activity 301 到 /activity/，浏览器地址栏一换，
        // 前端路由就再也没机会渲染活动页——直接输网址或刷新都会掉回个人页。
        //
        // 关掉目录重定向后，serve-static 遇到目录且没有 index.html 会 next()，
        // 落到下面的 SPA 兜底，/activity 才能正常返回 index.html。
        // 静态资源请求带的都是具体文件路径，不受影响。
        app.use(express.static(webDist, { redirect: false }));
    } else {
        adminLogger.warn('web build not found', { webDist });
        app.get('/', (_req: any, res: any) => res.send('web build not found. Please build the web project.'));
    }
    app.use('/game-config', express.static(getResourcePath('gameConfig')));

    // 必须在挂载路由之前：之后注册的所有处理器都会被包上异常兜底。
    guardRouteHandlers(app);

    // Mount route modules
    mountAuthRoutes(app, ctx);
    // 必须在 auth-routes 之后：/api 的鉴权中间件在 auth-routes 里注册，
    // /register 已经在那边被放行，挂在这里才能落到自己的处理器上。
    mountRegisterRoutes(app, ctx);
    mountWxLoginRoutes(app, ctx);
    mountQqLoginRoutes(app, ctx);
    mountFarmRoutes(app, ctx);
    mountFriendRoutes(app, ctx);
    mountAccountRoutes(app, ctx);
    mountActivityCenterRoutes(app, ctx);
    mountCommerceRoutes(app, ctx);
    mountDebugRoutes(app, ctx);
    mountUpdateRoutes(app, ctx);
    mountGiftCodeRoutes(app, ctx);
    mountCloseFriendRoutes(app, ctx);
    mountTenantRoutes(app, ctx);
    mountPlanRoutes(app, ctx);
    mountOrderRoutes(app, ctx);
    mountPaymentRoutes(app, ctx);
    mountSubscriptionRoutes(app, ctx);
    mountActivationRoutes(app, ctx);
    mountScreenRoutes(app, ctx);

    // SPA fallback
    app.get('*', (req: any, res: any) => {
        if (req.path.startsWith('/api') || req.path.startsWith('/game-config')) {
             return res.status(404).json({ ok: false, error: 'Not Found' });
        }
        if (fs.existsSync(webDist)) {
            res.sendFile(path.join(webDist, 'index.html'));
        } else {
            res.status(404).send('web build not found. Please build the web project.');
        }
    });

    // 统一错误出口：上面 guardRouteHandlers 兜住的异常、以及 Express 自己转发的同步异常
    // 都在这里变成一致的 JSON（越权访问账号就是 404，而不是 500 或整站崩溃）。
    app.use((err: any, req: any, res: any, next: any) => {
        if (res.headersSent) return next(err);
        adminLogger.error('接口异常', {
            method: req.method,
            path: req.path,
            code: err?.code || '',
            error: err?.message || String(err),
        });
        handleApiError(res, err);
    });

    const port: number = CONFIG.adminPort || 3007;
    ctx.server = app.listen(port, '0.0.0.0', () => {
        adminLogger.info('admin panel started', { url: `http://localhost:${port}`, port });
    });

    // Setup Socket.IO
    setupSocketIO(ctx);

}

function emitRealtimeStatus(accountId: string, status: any): void {
    if (!ctx) return;
    _emitStatus(ctx, accountId, status);
}

function emitRealtimeLog(entry: any): void {
    if (!ctx) return;
    _emitLog(ctx, entry);
}

function emitRealtimeAccountLog(entry: any): void {
    if (!ctx) return;
    _emitAccountLog(ctx, entry);
}

module.exports = {
    startAdminServer,
    emitRealtimeStatus,
    emitRealtimeLog,
    emitRealtimeAccountLog,
};
