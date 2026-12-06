import type { CreatePaymentInput, CreatePaymentResult, PaymentCallbackResult, PaymentChannelDefinition } from '../../types/payment';

export {};

/**
 * 易支付（彩虹易支付 / 同类实现）适配器。
 *
 * 协议：把参数按 key 的 ASCII 升序拼成 k=v&k=v，末尾直接接商户密钥做 MD5，
 * 得到 sign；提交到 {gateway}/submit.php 跳收银台，支付成功后平台异步回调，
 * 回调再用同样算法验签一次。
 *
 * 之所以只做「跳转收银台」不做 API 下单：跳转模式不依赖各家的 api 差异，
 * 换一家易支付只要改网关地址和商户号，适配器本身不用动。
 */

const crypto = require('node:crypto');

const SIGN_EXCLUDE = new Set(['sign', 'sign_type']);

function md5(text: string): string {
    return crypto.createHash('md5').update(text, 'utf8').digest('hex');
}

/**
 * 拼接待签串：按 key 升序，跳过 sign/sign_type 与空值，末尾直接接密钥。
 * 这是易支付全系列的通用规则，不要加 &key=，会验签失败。
 */
function buildSignSource(params: Record<string, any>): string {
    return Object.keys(params)
        .filter(key => !SIGN_EXCLUDE.has(key))
        .filter((key) => {
            const value = params[key];
            return value !== undefined && value !== null && String(value) !== '';
        })
        .sort()
        .map(key => `${key}=${params[key]}`)
        .join('&');
}

function sign(params: Record<string, any>, key: string): string {
    return md5(buildSignSource(params) + key);
}

function yuanText(amountInCents: number): string {
    return (Math.round(Number(amountInCents) || 0) / 100).toFixed(2);
}

function trimBase(url: unknown): string {
    return String(url || '').trim().replace(/\/+$/, '');
}

function assertConfig(config: Record<string, string>): { gateway: string; submitPath: string; pid: string; key: string; type: string } {
    const gateway = trimBase(config.gateway);
    const pid = String(config.pid || '').trim();
    const key = String(config.key || '').trim();
    if (!gateway || !pid || !key) {
        throw Object.assign(new Error('支付渠道未配置完整：需要网关地址、商户 ID 和商户密钥'), { code: 'PAYMENT_NOT_CONFIGURED' });
    }
    return {
        gateway,
        submitPath: String(config.submitPath || '/submit.php').trim() || '/submit.php',
        pid,
        key,
        type: String(config.type || 'alipay').trim() || 'alipay',
    };
}

const epay: PaymentChannelDefinition = {
    id: 'epay',
    label: '易支付',
    description: '支持支付宝 / 微信，跳转收银台模式，兼容绝大多数易支付服务商',
    fields: [
        {
            key: 'gateway',
            label: '网关地址',
            type: 'url',
            required: true,
            placeholder: 'https://pay.example.com',
            hint: '不带结尾斜杠；例如 https://pay.example.com',
        },
        {
            key: 'submitPath',
            label: '下单路径',
            type: 'text',
            placeholder: '/submit.php',
            hint: '多数服务商是 /submit.php，个别是 /mapi.php，按服务商文档填',
        },
        {
            key: 'pid',
            label: '商户 ID',
            type: 'text',
            required: true,
            placeholder: '1000',
        },
        {
            key: 'key',
            label: '商户密钥',
            type: 'password',
            required: true,
            secret: true,
            hint: '用于 MD5 验签，落盘加密保存，页面上只显示后四位',
        },
        {
            key: 'type',
            label: '支付方式',
            type: 'select',
            options: [
                { label: '支付宝', value: 'alipay' },
                { label: '微信支付', value: 'wxpay' },
            ],
            hint: '用户打开收银台后默认选中的方式，最终以服务商支持为准',
        },
    ],

    async createPayment(config: Record<string, string>, input: CreatePaymentInput): Promise<CreatePaymentResult> {
        const { gateway, submitPath, pid, key, type } = assertConfig(config);
        const params: Record<string, string> = {
            pid,
            type,
            out_trade_no: input.tradeNo,
            notify_url: input.notifyUrl,
            return_url: input.returnUrl,
            name: input.subject,
            money: yuanText(input.amount),
        };
        params.sign = sign(params, key);
        params.sign_type = 'MD5';
        const query = new URLSearchParams(params).toString();
        return { payUrl: `${gateway}${submitPath}?${query}` };
    },

    verifyCallback(config: Record<string, string>, params: Record<string, any>): PaymentCallbackResult {
        let resolved: { pid: string; key: string };
        try {
            const parsed = assertConfig(config);
            resolved = { pid: parsed.pid, key: parsed.key };
        }
        catch (error: any) {
            return { ok: false, error: error?.message || '渠道配置不完整', raw: params };
        }

        const tradeNo = String(params.out_trade_no || '').trim();
        if (!tradeNo) return { ok: false, error: '回调缺少 out_trade_no', raw: params };

        const receivedSign = String(params.sign || '').trim().toLowerCase();
        if (!receivedSign) return { ok: false, error: '回调缺少 sign', raw: params };

        // 用回调里的原始参数重算，不能只用订单里的数据，否则等于没验签。
        const expected = sign(params, resolved.key);
        if (expected !== receivedSign) {
            return { ok: false, error: '回调验签失败', raw: params };
        }

        // 商户号必须是自己，防止别人拿自己的订单号来撞库。
        const callbackPid = String(params.pid || '').trim();
        if (callbackPid && callbackPid !== resolved.pid) {
            return { ok: false, error: '回调商户号不匹配', raw: params };
        }

        const tradeStatus = String(params.trade_status || '').trim().toUpperCase();
        const paid = !tradeStatus || tradeStatus === 'TRADE_SUCCESS' || tradeStatus === 'TRADE_FINISHED';
        if (!paid) return { ok: true, tradeNo, paid: false, raw: params };

        const money = Number(params.money);
        return {
            ok: true,
            tradeNo,
            gatewayTradeNo: String(params.trade_no || '').trim() || undefined,
            amount: Number.isFinite(money) ? Math.round(money * 100) : undefined,
            paid: true,
            raw: params,
        };
    },

    callbackAck(): string {
        // 易支付只认纯文本 success，返回 JSON 会一直被重试。
        return 'success';
    },
};

module.exports = epay;
