import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

/**
 * 支付相关路由，两块内容：
 *
 * 1. 管理端配置（/api/payment/channels）：列出渠道、按渠道声明的 fields 保存配置。
 *    页面完全由适配器驱动，加渠道不用改前端。
 * 2. 对外回调（/api/pay/notify/:channel、/api/pay/return/:channel）：
 *    支付平台服务端回调与用户浏览器跳回，这两条必须免登录，见 auth-routes 的豁免。
 *
 * 回调处理的核心是幂等：markPaid 只允许 pending → paid，
 * 重复回调 changed=false 就不会重复开通套餐（也就不会把到期时间顺延两次）。
 */

const express = require('express');
const payment = require('../../services/payment');
const ordersStore = require('../../models/store/orders');
const { createModuleLogger } = require('../../services/logger');
const { handleApiError, requirePlatformAdmin } = require('./middleware');

const logger = createModuleLogger('payment-route');
const { requestBaseUrl } = payment;

function mountPaymentRoutes(app: Application, _ctx: AdminContext): void {
    // 回调可能是 GET query 也可能是 POST form，两种都要能解析。
    const formParser = express.urlencoded({ extended: false });

    // ---- 管理端：渠道配置 ----
    app.get('/api/payment/channels', requirePlatformAdmin, (req: Request, res: Response) => {
        try {
            res.json({
                ok: true,
                data: {
                    channels: payment.listChannels(requestBaseUrl(req)),
                    ready: payment.isPaymentReady(),
                },
            });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    app.patch('/api/payment/channels/:id', requirePlatformAdmin, (req: Request, res: Response) => {
        try {
            const body = (req.body && typeof req.body === 'object') ? req.body : {};
            payment.saveChannel(req.params.id, { enabled: body.enabled, config: body.config });
            res.json({ ok: true, data: { channels: payment.listChannels(requestBaseUrl(req)), ready: payment.isPaymentReady() } });
        }
        catch (e: any) {
            handleApiError(res, e);
        }
    });

    // ---- 支付平台异步回调（免登录） ----
    app.all('/api/pay/notify/:channel', formParser, (req: Request, res: Response) => {
        const channelId = String(req.params.channel || '');
        const params: Record<string, any> = { ...(req.query as any), ...(req.body as any) };
        try {
            const { definition, result } = payment.verifyCallback(channelId, params);
            if (!result.ok) {
                // 验签失败只记日志、回 fail：不暴露具体原因给外部，避免被用来试探。
                logger.warn('支付回调验签失败', { channel: channelId, reason: result.error, tradeNo: result.tradeNo });
                return res.status(400).send('fail');
            }
            if (!result.paid) {
                logger.info('支付回调非成功状态，忽略', { channel: channelId, tradeNo: result.tradeNo });
                return res.send(definition.callbackAck());
            }

            const order = ordersStore.getOrderByTradeNo(result.tradeNo);
            if (!order) {
                logger.warn('支付回调找不到订单', { channel: channelId, tradeNo: result.tradeNo });
                return res.status(404).send('fail');
            }

            // 金额必须与订单一致，否则宁可失败也不要按错的价格开通。
            if (result.amount !== undefined && result.amount !== order.amount) {
                ordersStore.markFailed(order.id, `回调金额 ${result.amount} 分与订单 ${order.amount} 分不符`, result.raw);
                logger.error('支付回调金额不符，已置为失败', { tradeNo: order.tradeNo, expected: order.amount, actual: result.amount });
                return res.send(definition.callbackAck());
            }

            const { changed } = ordersStore.markPaid(order.id, {
                gatewayTradeNo: result.gatewayTradeNo,
                rawCallback: result.raw,
            });
            if (changed) {
                // 只有第一次把订单从 pending 改成 paid 时才开通，重复回调直接忽略。
                const { activatePlan } = require('./subscription-routes');
                // 升级单是「补差价换档」，开通时从现在重新算；续费/新订照旧顺延。
                activatePlan(order.tenantId, order.plan, { extend: order.kind !== 'upgrade' });
                logger.info('订单支付成功并已开通套餐', { tradeNo: order.tradeNo, tenantId: order.tenantId, plan: order.plan, kind: order.kind });
            }
            else {
                logger.info('重复的支付回调，已忽略', { tradeNo: order.tradeNo });
            }
            return res.send(definition.callbackAck());
        }
        catch (error: any) {
            logger.error('支付回调处理异常', { channel: channelId, error: error?.message || String(error) });
            return res.status(500).send('fail');
        }
    });

    // ---- 用户浏览器同步跳回（免登录） ----
    // 这里不做任何入账，只把用户送回订阅页；真正入账以上面的 notify 为准。
    app.all('/api/pay/return/:channel', formParser, (req: Request, res: Response) => {
        const params: Record<string, any> = { ...(req.query as any), ...(req.body as any) };
        const tradeNo = String(params.out_trade_no || '').trim();
        res.redirect(302, `/subscribe?tradeNo=${encodeURIComponent(tradeNo)}`);
    });
}

module.exports = { mountPaymentRoutes, requestBaseUrl };
