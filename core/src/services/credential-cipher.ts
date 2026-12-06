export {};

/**
 * 账号凭据加密（AES-256-GCM）。
 *
 * 威胁模型：账号文件（accounts.json）可能被打包、备份、发给人排查问题，
 * 里面是别人的微信 refreshtoken / accesstoken，明文外流等于账号被接管。
 *
 * 密钥来源（按优先级）：
 *   1. 环境变量 FARM_MASTER_KEY（base64 或 hex 的 32 字节）
 *   2. runtime/.master-key —— 首次启动自动生成，0600
 *
 * 密钥放在 runtime 而不是 data：单独备份 data 目录不会把密钥一起带走。
 * 代价是换机器/删 runtime 后旧密文解不开，微信账号需要重新扫码（QQ 密码登录不受影响）。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { getRuntimePaths } = require('../config/runtime-paths');
const { createModuleLogger } = require('./logger');

const logger = createModuleLogger('credential-cipher');

const PREFIX = 'enc:v1:';
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const KEY_LENGTH = 32;
const KEY_FILE_NAME = '.master-key';

let cachedKey: Buffer | null = null;
let keyError = '';

function keyFilePath(): string {
    return path.join(getRuntimePaths().runtimeDir, KEY_FILE_NAME);
}

function parseKeyText(text: string): Buffer | null {
    const value = String(text || '').trim();
    if (!value) return null;
    // hex（64 字符）优先，其次 base64。
    if (/^[0-9a-f]{64}$/i.test(value)) {
        const buf = Buffer.from(value, 'hex');
        return buf.length === KEY_LENGTH ? buf : null;
    }
    try {
        const buf = Buffer.from(value, 'base64');
        return buf.length === KEY_LENGTH ? buf : null;
    }
    catch {
        return null;
    }
}

function loadKey(): Buffer | null {
    if (cachedKey) return cachedKey;

    const fromEnv = String(process.env.FARM_MASTER_KEY || '').trim();
    if (fromEnv) {
        const parsed = parseKeyText(fromEnv);
        if (parsed) {
            cachedKey = parsed;
            return parsed;
        }
        keyError = 'FARM_MASTER_KEY 必须是 32 字节密钥（hex 64 位或 base64）';
        logger.error('主密钥格式错误', { hint: keyError });
        return null;
    }

    try {
        const file = keyFilePath();
        if (fs.existsSync(file)) {
            const raw = fs.readFileSync(file);
            if (raw.length === KEY_LENGTH) {
                cachedKey = raw;
                return raw;
            }
            const parsed = parseKeyText(raw.toString('utf8'));
            if (parsed) {
                cachedKey = parsed;
                return parsed;
            }
            keyError = '密钥文件内容不是 32 字节';
            logger.error('主密钥文件损坏', { file });
            return null;
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const created = crypto.randomBytes(KEY_LENGTH);
        fs.writeFileSync(file, created, { mode: 0o600 });
        cachedKey = created;
        logger.info('已生成账号凭据主密钥', { file });
        return created;
    }
    catch (error: any) {
        keyError = `无法读取或创建主密钥：${error?.message || error}`;
        logger.error('主密钥不可用', { error: keyError });
        return null;
    }
}

function isEncrypted(value: unknown): boolean {
    return typeof value === 'string' && value.startsWith(PREFIX);
}

function aadFor(accountId: string, field: string): Buffer {
    return Buffer.from(`${accountId}:${field}`, 'utf8');
}

/** 空值不加密；已是密文则原样返回，保证重复保存幂等。 */
function encryptField(value: unknown, accountId: string, field: string): string {
    const plain = String(value ?? '');
    if (!plain) return '';
    if (isEncrypted(plain)) return plain;
    const key = loadKey();
    if (!key) {
        throw Object.assign(new Error(`账号凭据加密不可用：${keyError || '主密钥缺失'}`), { code: 'STORAGE_WRITE_FAILED' });
    }
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
    cipher.setAAD(aadFor(accountId, field));
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX}${Buffer.concat([iv, tag, encrypted]).toString('base64')}`;
}

/**
 * 解密失败不抛异常：一条坏数据不能把整张账号表读崩。
 * 调用方拿到 ok=false 时把字段置空，并标记需要重新扫码。
 */
function decryptField(value: unknown, accountId: string, field: string): { ok: boolean; value: string } {
    const stored = String(value ?? '');
    if (!stored) return { ok: true, value: '' };
    if (!isEncrypted(stored)) return { ok: true, value: stored };
    const key = loadKey();
    if (!key) return { ok: false, value: '' };
    try {
        const payload = Buffer.from(stored.slice(PREFIX.length), 'base64');
        if (payload.length <= IV_LENGTH + TAG_LENGTH) return { ok: false, value: '' };
        const iv = payload.subarray(0, IV_LENGTH);
        const tag = payload.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
        const ciphertext = payload.subarray(IV_LENGTH + TAG_LENGTH);
        const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
        decipher.setAAD(aadFor(accountId, field));
        decipher.setAuthTag(tag);
        const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
        return { ok: true, value: plain };
    }
    catch {
        return { ok: false, value: '' };
    }
}

function getKeyStatus(): { ready: boolean; error: string } {
    const key = loadKey();
    return { ready: !!key, error: key ? '' : keyError };
}

module.exports = {
    PREFIX,
    isEncrypted,
    encryptField,
    decryptField,
    getKeyStatus,
};
