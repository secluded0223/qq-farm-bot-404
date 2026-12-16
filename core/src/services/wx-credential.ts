export {};
/**
 * 微信授权续期（账号路由的批量 / 单账号续期入口）。
 *
 * 长凭据统一存放在 credential-store（独立文件、0600），不再挂在账号字段上；
 * 续期成功后只把新的一次性游戏 Code 写回账号，滚动 token 由 credential-store 持有。
 */

const store = require('../models/store');
const { WxLoginService } = require('./wx-login/service');
const { getNativeWxLoginCode } = require('./wx-login/native-protocol');
const { wxCredentialStore } = require('./wx-login/credential-store');
const { getChannel } = require('./wx-login/channels/registry');
const { sanitizeWxCredentialError } = require('./wx-login/credential-errors');

const TARGET_APP_ID = 'wx5306c5978fdb76e4';
const wxLogin = new WxLoginService();

function getAccountById(accountId: unknown): any {
    const accounts = (store.getAccounts().accounts || []);
    return accounts.find((account: any) => String(account.id) === String(accountId)) || null;
}

function accountDisplayName(account: any, fallback: unknown): string {
    return String((account && (account.name || account.nick)) || fallback || '');
}

function issueCodeFromLoginBuffer(loginBuffer: string): Promise<string> {
    return getNativeWxLoginCode(loginBuffer, TARGET_APP_ID);
}

/** 账号是否持有可用于自动续期的长凭据（credential-store 里有可刷新凭据才算）。 */
function hasWxCredential(account: any): boolean {
    if (!account || String(account.platform || '') !== 'wx') return false;
    try {
        const status = wxCredentialStore.describe(account.id);
        return !!status?.bound && !!status?.credentialReady;
    } catch {
        return false;
    }
}

function persistCheckpoint(accountId: string, checkpoint: any): any {
    const patch: any = {
        openid: checkpoint.openid,
        refreshToken: checkpoint.refreshToken,
        accessToken: checkpoint.accessToken,
        loginType: checkpoint.loginType,
        expiresAt: checkpoint.expiresAt,
        expiresIn: checkpoint.expiresIn,
        observedAt: checkpoint.observedAt,
    };
    if (checkpoint.loginBuffer) patch.loginBuffer = checkpoint.loginBuffer;
    if (checkpoint.provider) patch.provider = checkpoint.provider;
    if (checkpoint.hostAppId) patch.hostAppId = checkpoint.hostAppId;
    if (checkpoint.providerData) patch.providerData = checkpoint.providerData;
    return wxCredentialStore.update(accountId, patch);
}

export interface WxCredentialResult {
    ok: boolean;
    accountId: string;
    accountName: string;
    code?: string;
    error?: string;
    expiresAt?: number;
}

/**
 * 续期单个账号的微信授权，并把新 Code 写回账号。
 * 不支持刷新的渠道（如雷电）或缺少 refreshToken 的凭据直接返回可读的失败原因。
 */
async function refreshAccountCredential(accountId: unknown): Promise<WxCredentialResult> {
    const account = getAccountById(accountId);
    const accountName = accountDisplayName(account, accountId);
    if (!account) {
        return { ok: false, accountId: String(accountId || ''), accountName, error: '账号不存在' };
    }
    if (String(account.platform || '') !== 'wx') {
        return { ok: false, accountId: String(account.id), accountName, error: '仅微信账号支持授权续期' };
    }
    const key = String(account.id);
    const record = wxCredentialStore.get(key);
    if (!record || !record.loginBuffer) {
        const error = '账号缺少微信登录凭证，请重新扫码登录';
        store.addOrUpdateAccount({ id: key, wxCredentialLastAttemptAt: Date.now(), wxCredentialRefreshError: error });
        return { ok: false, accountId: key, accountName, error };
    }
    const channel = getChannel(record.provider);
    if (!channel.canRefresh || !record.refreshToken) {
        const error = `${channel.label}渠道不支持自动续期，掉线后需要重新扫码`;
        store.addOrUpdateAccount({ id: key, wxCredentialLastAttemptAt: Date.now(), wxCredentialRefreshError: error });
        return { ok: false, accountId: key, accountName, error, expiresAt: record.expiresAt || undefined };
    }
    const attemptedAt = Date.now();
    try {
        const refreshed = await wxLogin.refreshLoginBuffer(record, {
            onCredentialsRefreshed: (checkpoint: any) => { persistCheckpoint(key, checkpoint); },
        });
        const saved = persistCheckpoint(key, refreshed) || wxCredentialStore.get(key);
        const code = await issueCodeFromLoginBuffer(refreshed.loginBuffer || String(saved?.loginBuffer || ''));
        if (!code) throw new Error('微信授权已续期，但未取到新的游戏登录 Code');
        store.addOrUpdateAccount({
            id: key,
            code,
            wxCredentialRefreshedAt: Date.now(),
            wxCredentialLastAttemptAt: attemptedAt,
            wxCredentialRefreshError: '',
        });
        return { ok: true, accountId: key, accountName, code, expiresAt: refreshed.expiresAt };
    } catch (error: any) {
        // 滚动凭证可能已经更新：先落盘新 token，再报告错误，避免下一次续期用过期 token。
        if (error?.rotatedCredential) persistCheckpoint(key, error.rotatedCredential);
        const message = sanitizeWxCredentialError(error);
        store.addOrUpdateAccount({ id: key, wxCredentialLastAttemptAt: attemptedAt, wxCredentialRefreshError: message });
        return { ok: false, accountId: key, accountName, error: message, expiresAt: record.expiresAt || undefined };
    }
}

/**
 * 启动前获取新鲜的游戏 Code（兼容入口）。
 *
 * loginBuffer 未过期时直接换 Code，不消耗滚动 token；只有 loginBuffer 缺失 /
 * 明确过期 / 被服务端拒绝且存在 refreshtoken 时，才走滚动续期后再换。
 */
async function ensureFreshGameCode(accountId: unknown): Promise<WxCredentialResult> {
    const account = getAccountById(accountId);
    const accountName = accountDisplayName(account, accountId);
    if (!account) {
        return { ok: false, accountId: String(accountId || ''), accountName, error: '账号不存在' };
    }
    if (String(account.platform || '') !== 'wx') {
        return { ok: false, accountId: String(account.id), accountName, error: '仅微信账号支持自动换码' };
    }
    const key = String(account.id);
    const record = wxCredentialStore.get(key);
    const loginBuffer = String(record?.loginBuffer || '').trim();
    const refreshToken = String(record?.refreshToken || '').trim();
    if (!loginBuffer && !refreshToken) {
        const error = '账号缺少微信登录凭证，请重新扫码登录';
        store.addOrUpdateAccount({ id: key, wxCredentialLastAttemptAt: Date.now(), wxCredentialRefreshError: error });
        return { ok: false, accountId: key, accountName, error };
    }
    const attemptedAt = Date.now();
    const expiresAt = Number(record?.expiresAt) || 0;
    const expired = expiresAt > 0 && expiresAt <= attemptedAt;
    if (loginBuffer && (!expired || !refreshToken)) {
        try {
            const code = await issueCodeFromLoginBuffer(loginBuffer);
            if (!code) throw new Error('服务端未返回 code');
            store.addOrUpdateAccount({
                id: key,
                code,
                wxCredentialLastAttemptAt: attemptedAt,
                wxCredentialRefreshError: '',
            });
            return { ok: true, accountId: key, accountName, code, expiresAt: expiresAt || undefined };
        } catch (error: any) {
            const message = String(error?.message || '换取游戏 Code 失败');
            if (!refreshToken || !/ManualAuth rejected|服务端未返回 code/.test(message)) {
                store.addOrUpdateAccount({ id: key, wxCredentialLastAttemptAt: attemptedAt, wxCredentialRefreshError: message });
                return { ok: false, accountId: key, accountName, error: message, expiresAt: expiresAt || undefined };
            }
        }
    }
    return refreshAccountCredential(accountId);
}

module.exports = {
    TARGET_APP_ID,
    hasWxCredential,
    issueCodeFromLoginBuffer,
    refreshAccountCredential,
    ensureFreshGameCode,
};
