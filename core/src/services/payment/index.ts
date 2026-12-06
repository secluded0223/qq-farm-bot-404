import type { PaymentChannelDefinition, PaymentChannelsData, PaymentChannelState } from '../../types/payment';

export {};

/**
 * 支付渠道注册表 + 配置存储（data/payment-channels.json）。
 *
 * 一个渠道 = 一个适配器文件（声明字段 + 下单 + 验签）。这里负责：
 * - 把适配器列给管理端，管理端按 fields 自动渲染表单；
 * - 配置落盘，密钥字段用 AES-256-GCM 加密，回显只给后四位；
 * - 对外提供「取第一个可用渠道」「发起支付」「校验回调」三个动作。
 *
 * 加新渠道（比如微信官方 / 支付宝官方）只需在 CHANNELS 里多一项，
 * 管理端页面、下单、回调全部自动可用。
 */

const { getDataFile } = require('../../config/runtime-paths');
const { storageError } = require('../json-db');
const sqlite = require('../sqlite-db');
const cipher = require('../credential-cipher');
const { createModuleLogger } = require('../logger');

const logger = createModuleLogger('payment');

/** 仅作为错误信息里的可读标签保留；数据实际在 data/app.db 的 payment_channels 表。 */
const CHANNELS_FILE: string = getDataFile('payment-channels.json');

/** 适配器清单。顺序即管理端展示顺序，也是自动选渠道的优先级。 */
const CHANNELS: PaymentChannelDefinition[] = [
    require('./epay'),
];

let cache: PaymentChannelsData | null = null;

function configError(message: string, code: string): Error {
    return Object.assign(new Error(message), { code });
}

function findDefinition(id: unknown): PaymentChannelDefinition | null {
    const key = String(id || '').trim();
    if (!key) return null;
    return CHANNELS.find(channel => channel.id === key) || null;
}

function loadData(): PaymentChannelsData {
    cache = null;
    try {
        const rows = sqlite.all('SELECT data FROM payment_channels');
        const channels: Record<string, PaymentChannelState> = {};
        for (const row of rows) {
            const stored: any = sqlite.jsonParse(row.data, null);
            if (!stored || typeof stored !== 'object') continue;
            const definition = findDefinition(stored.id);
            if (!definition) continue;
            channels[definition.id] = {
                id: definition.id,
                enabled: stored.enabled === true,
                config: (stored.config && typeof stored.config === 'object') ? { ...stored.config } : {},
                updatedAt: Number(stored.updatedAt) || Date.now(),
            };
        }
        cache = { channels };
        return cache;
    }
    catch (error: any) {
        throw storageError('读取', CHANNELS_FILE, error);
    }
}

function currentData(): PaymentChannelsData {
    return cache ? { channels: { ...cache.channels } } : loadData();
}

function saveData(data: PaymentChannelsData): void {
    try {
        sqlite.tx(() => {
            const upsert = `INSERT INTO payment_channels (id, enabled, updated_at, data)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    enabled = excluded.enabled,
                    updated_at = excluded.updated_at,
                    data = excluded.data`;
            for (const channel of Object.values(data.channels)) {
                sqlite.run(upsert, [
                    channel.id,
                    channel.enabled ? 1 : 0,
                    Number(channel.updatedAt) || Date.now(),
                    JSON.stringify(channel),
                ]);
            }
        });
    }
    catch (error: any) {
        throw storageError('保存', CHANNELS_FILE, error);
    }
    cache = { channels: { ...data.channels } };
}

/** 密钥字段的加密作用域，与账号凭据分开，避免 AAD 撞车。 */
function scopeOf(channelId: string): string {
    return `payment-channel:${channelId}`;
}

function decryptConfig(definition: PaymentChannelDefinition, stored: Record<string, string>): { config: Record<string, string>; broken: string[] } {
    const config: Record<string, string> = {};
    const broken: string[] = [];
    for (const field of definition.fields) {
        const raw = String(stored[field.key] ?? '');
        if (!raw) {
            config[field.key] = '';
            continue;
        }
        if (!field.secret) {
            config[field.key] = raw;
            continue;
        }
        const result = cipher.decryptField(raw, scopeOf(definition.id), field.key);
        if (!result.ok) {
            broken.push(field.key);
            config[field.key] = '';
            continue;
        }
        config[field.key] = result.value;
    }
    return { config, broken };
}

/** 打码：只留后四位，让运维确认「填的是哪把钥匙」，又不泄露。 */
function maskSecret(value: string): string {
    const text = String(value || '');
    if (!text) return '';
    if (text.length <= 4) return '••••';
    return `••••${text.slice(-4)}`;
}

/** 必填项是否都填了：用于「已配置 / 未配置」判定。 */
function isComplete(definition: PaymentChannelDefinition, config: Record<string, string>): boolean {
    return definition.fields
        .filter(field => field.required)
        .every(field => String(config[field.key] || '').trim() !== '');
}

/**
 * 管理端视图：字段定义 + 打码后的配置。
 * 密钥字段绝不返回明文，页面只显示后四位。
 */
function listChannels(notifyBaseUrl: string): any[] {
    const data = currentData();
    return CHANNELS.map((definition) => {
        const stored = data.channels[definition.id];
        const { config, broken } = decryptConfig(definition, stored?.config || {});
        const displayConfig: Record<string, string> = {};
        for (const field of definition.fields) {
            const value = config[field.key] || '';
            displayConfig[field.key] = field.secret ? maskSecret(value) : value;
        }
        return {
            id: definition.id,
            label: definition.label,
            description: definition.description,
            fields: definition.fields,
            enabled: stored?.enabled === true,
            configured: isComplete(definition, config),
            // 密钥解不开（换机器/删了 runtime）时明确告诉运维要重填，而不是静默失效。
            brokenFields: broken,
            config: displayConfig,
            notifyUrl: `${notifyBaseUrl}/api/pay/notify/${definition.id}`,
            updatedAt: stored?.updatedAt || null,
        };
    });
}

/**
 * 保存配置。密钥字段传回的是打码值（或空）时保留旧密文，
 * 这样运维改别的字段不会把密钥清空。
 */
function saveChannel(id: unknown, patch: { enabled?: boolean; config?: Record<string, any> }): void {
    const definition = findDefinition(id);
    if (!definition) throw configError('未知支付渠道', 'NOT_FOUND');

    const data = currentData();
    const existing = data.channels[definition.id];
    const storedConfig: Record<string, string> = { ...(existing?.config || {}) };
    const incoming = (patch && typeof patch.config === 'object' && patch.config) ? patch.config : {};

    for (const field of definition.fields) {
        if (!(field.key in incoming)) continue;
        const value = String(incoming[field.key] ?? '').trim();
        if (!field.secret) {
            storedConfig[field.key] = value;
            continue;
        }
        // 打码值原样传回来 = 没改；空串 = 明确清空；其他 = 新密钥。
        const isMasked = value.startsWith('••••') || value.includes('•');
        if (isMasked) continue;
        storedConfig[field.key] = value
            ? cipher.encryptField(value, scopeOf(definition.id), field.key)
            : '';
    }

    // 必填校验放在保存前：宁可存不进去，也别让线上出现「看着配了但一下单就报错」。
    const { config: plain } = decryptConfig(definition, storedConfig);
    const enabled = patch?.enabled === undefined ? (existing?.enabled === true) : patch.enabled === true;
    if (enabled && !isComplete(definition, plain)) {
        const missing = definition.fields
            .filter(field => field.required && !String(plain[field.key] || '').trim())
            .map(field => field.label);
        throw configError(`启用前请先填写：${missing.join('、')}`, 'INVALID_ARGUMENT');
    }

    data.channels[definition.id] = {
        id: definition.id,
        enabled,
        config: storedConfig,
        updatedAt: Date.now(),
    };
    saveData(data);
    logger.info('支付渠道配置已更新', { channel: definition.id, enabled });
}

/** 取第一个「已启用且必填项齐全」的渠道，作为用户下单的默认通道。 */
function getActiveChannel(): { definition: PaymentChannelDefinition; config: Record<string, string> } | null {
    const data = currentData();
    for (const definition of CHANNELS) {
        const stored = data.channels[definition.id];
        if (!stored?.enabled) continue;
        const { config, broken } = decryptConfig(definition, stored.config);
        if (broken.length) {
            logger.warn('支付渠道密钥无法解密，已跳过', { channel: definition.id, fields: broken });
            continue;
        }
        if (!isComplete(definition, config)) continue;
        return { definition, config };
    }
    return null;
}

/** 是否有可用的收款通道：没有就告诉用户「联系管理员开通」。 */
function isPaymentReady(): boolean {
    return getActiveChannel() !== null;
}

/**
 * 用请求自身的协议与 Host 拼对外地址。
 * 换域名、换端口、走反代都不用改配置，回调地址永远跟着实际访问入口走。
 */
function requestBaseUrl(req: any): string {
    const forwardedProto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim();
    const protocol = forwardedProto || req?.protocol || 'http';
    const host = String(req?.headers?.['x-forwarded-host'] || req?.get?.('host') || '').trim();
    return `${protocol}://${host}`;
}

/**
 * 校验回调。渠道不存在或未启用一律当失败，
 * 避免有人拿一个没配置的渠道路径来伪造入账。
 */
function verifyCallback(id: unknown, params: Record<string, any>): { definition: PaymentChannelDefinition; result: any } {
    const definition = findDefinition(id);
    if (!definition) throw configError('未知支付渠道', 'NOT_FOUND');
    const data = currentData();
    const stored = data.channels[definition.id];
    if (!stored?.enabled) throw configError('支付渠道未启用', 'PAYMENT_NOT_CONFIGURED');
    const { config } = decryptConfig(definition, stored.config);
    return { definition, result: definition.verifyCallback(config, params) };
}

module.exports = {
    CHANNELS_FILE,
    listChannels,
    saveChannel,
    getActiveChannel,
    isPaymentReady,
    requestBaseUrl,
    verifyCallback,
    findDefinition,
};
