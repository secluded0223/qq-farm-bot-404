import crypto from 'node:crypto';
import { getNativeWxLoginCode } from './native-protocol';
import { wsPing } from './ws-activate';

const QR_CONNECT_URL = 'https://open.weixin.qq.com/connect/qrconnect';
const QR_IMAGE_BASE = 'https://open.weixin.qq.com/connect/qrcode/';
const QR_POLL_URL = 'https://long.open.weixin.qq.com/connect/l/qrconnect';
const CALLBACK_URL = 'https://yybadaccess.3g.qq.com/pc_yyb/pcyyb_oauth';
const LOGIN_BUFFER_URL = 'https://yybadaccess.3g.qq.com/pc_yyb_auth/pcyyb_get_wx_login_buffer_auth';
const REFRESH_TOKEN_URL = 'https://yybadaccess.3g.qq.com/pc_yyb_auth/pcyyb_refresh_token_auth';
const USER_INFO_URL = 'https://yybadaccess.3g.qq.com/pc_yyb/pcyyb_get_user_info';
const OAUTH_APP_ID = 'wxd44977328b36e647';
const USER_AGENT = 'Mozilla/5.0';
const LOGIN_BUFFER_ACCESS_KEY = 'wgrdg373hy26ww2';

/**
 * 应用宝扫码会话激活端点。
 *
 * 桌面客户端在扫码前必须先用 WebSocket 向这个网关发一帧 PING 注册 guid，
 * 收到 PONG 才算激活。未注册的 guid 在 OAuth 回调会被网关直接拒绝
 * （HTTP 403 / code -107 RC_NO_AUTH_ERR），这也是之前扫码一直失败的原因。
 * 注意主机名是 yybadaccessuse（比 HTTP 的 yybadaccess 多一个 use）。
 */
const SUBSCRIBE_URL = 'wss://yybadaccessuse.3g.qq.com/pcyyb/subscribe';
/** 官方桌面客户端身份；OAuth 网关会校验 UA。 */
const YYB_CLIENT_UA = 'YYBAppClient/5.10.8200.6949';
/** 回调页来源；OAuth 网关会校验 Referer。 */
const WEIXIN_REFERER = 'https://open.weixin.qq.com/';
const GUID_REGISTER_TIMEOUT_MS = 12_000;

/** 32 位小写十六进制 guid，与桌面客户端形态一致。 */
function newAppStoreGuid(): string {
    return crypto.randomBytes(16).toString('hex');
}

/** 注册 guid：发 PING 等 PONG，失败直接抛，避免带着无效 guid 去扫码。 */
async function registerAppStoreGuid(guid: string, timeoutMs = GUID_REGISTER_TIMEOUT_MS): Promise<void> {
    const payload = JSON.stringify({ guid, type: 2 });
    try {
        await wsPing(SUBSCRIBE_URL, payload, timeoutMs);
    }
    catch (error: any) {
        const reason = /timed out|timeout/i.test(String(error?.message || error))
            ? 'WeChat client GUID registration did not receive pong'
            : `WeChat client GUID registration failed: ${String(error?.message || error).slice(0, 120)}`;
        throw new Error(reason);
    }
}

export type ScanStatus = 'waiting' | 'scanned' | 'authorized' | 'cancelled' | 'expired';

export interface WxLoginSession {
    cookies: Map<string, string>;
    uuid: string;
    /** 会话 guid：既是 OAuth state，也要在回调前写进 Cookie，网关会校验两者一致。 */
    guid?: string;
    oauthCode?: string;
    openid?: string;
    nickname?: string;
    loginBuffer?: string;
    refreshtoken?: string;
    accesstoken?: string;
    expires_in?: number;
    expires_at?: number;
    /** confirm 成功后的结果缓存，保证同一授权 code 只换取一次。 */
    confirmed?: {
        openid: string;
        loginBuffer: string;
        refreshtoken: string;
        accesstoken: string;
        expires_in?: number;
        expires_at?: number;
    };
}

/** 微信续期后的滚动凭证；续期失败时也会随错误一起带出，供调用方落盘。 */
export interface WxRefreshResult {
    openid: string;
    refreshtoken: string;
    accesstoken: string;
    loginBuffer: string;
    expires_in?: number;
    expires_at?: number;
    refreshedAt: number;
}

interface HttpResult {
    status: number;
    body: Buffer;
    headers: Headers;
}

function cookieHeader(cookies: Map<string, string>): string {
    return Array.from(cookies, ([name, value]) => `${name}=${value}`).join('; ');
}

function storeCookies(cookies: Map<string, string>, headers: Headers): void {
    const headerValue = headers.get('set-cookie');
    const values = typeof (headers as any).getSetCookie === 'function'
        ? (headers as any).getSetCookie()
        : headerValue ? [headerValue] : [];
    for (const value of values) {
        const pair = value.split(';', 1)[0].trim();
        const separator = pair.indexOf('=');
        if (separator > 0) cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
}

function isNetworkError(error: any): boolean {
    const message = String(error?.message || '');
    return error?.name === 'AbortError'
        || /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|network/i.test(message);
}

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * 微信接口在部分网络下会间歇性断连（undici 抛裸的 fetch failed）。
 * 只对幂等的 GET 重试，POST 重试可能造成重复提交，交由调用方决定。
 */
async function request(url: string, cookies: Map<string, string>, init: RequestInit = {}, timeout = 35_000): Promise<HttpResult> {
    const method = String(init.method || 'GET').toUpperCase();
    const attempts = method === 'GET' ? 2 : 1;
    let lastError: any;
    for (let attempt = 0; attempt < attempts; attempt++) {
        try {
            return await requestOnce(url, cookies, init, timeout);
        } catch (error: any) {
            lastError = error;
            if (attempt >= attempts - 1 || !isNetworkError(error)) throw error;
            await sleep(800);
        }
    }
    throw lastError;
}

async function requestOnce(url: string, cookies: Map<string, string>, init: RequestInit = {}, timeout = 35_000): Promise<HttpResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
        let currentUrl = url;
        let method = init.method || 'GET';
        let body = init.body;
        for (let redirects = 0; redirects <= 5; redirects++) {
            const headers = new Headers(init.headers);
            // 调用方可指定 UA（应用宝 OAuth 回调要求官方客户端身份），未指定才用通用 UA。
            if (!headers.has('User-Agent')) headers.set('User-Agent', USER_AGENT);
            if (cookies.size) headers.set('Cookie', cookieHeader(cookies));
            const response = await fetch(currentUrl, { ...init, method, body, headers, redirect: 'manual', signal: controller.signal });
            storeCookies(cookies, response.headers);
            const location = response.headers.get('location');
            if (response.status < 300 || response.status >= 400 || !location) {
                return { status: response.status, body: Buffer.from(await response.arrayBuffer()), headers: response.headers };
            }
            currentUrl = new URL(location, currentUrl).toString();
            if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
                method = 'GET';
                body = undefined;
            }
        }
        throw new Error('Too many redirects while contacting WeChat');
    } finally {
        clearTimeout(timer);
    }
}

function requiredCookie(cookies: Map<string, string>, name: string): string {
    const value = cookies.get(name);
    if (!value) throw new Error(`WeChat OAuth callback did not provide ${name}`);
    return value;
}

/** expires_in（秒）换算成绝对过期时间；拿不到就返回空对象，由调用方按键可选处理。 */
function tokenExpiry(expiresIn: unknown, now = Date.now()): { expires_in?: number; expires_at?: number } {
    const seconds = Number(expiresIn);
    if (!Number.isFinite(seconds) || seconds <= 0) return {};
    const rounded = Math.round(seconds);
    return { expires_in: rounded, expires_at: now + rounded * 1000 };
}

function pickLoginBuffer(data: any): string {
    const buffer = data?.ext_info?.list_s?.login_buffer?.value?.[0];
    return typeof buffer === 'string' ? buffer : '';
}

/**
 * Keep the OAuth callback parser as a fallback. The authoritative profile is
 * fetched from pcyyb_get_user_info after the login buffer is issued.
 */
function extractNickname(body: Buffer): string | undefined {
    let callbackData: unknown;
    try {
        callbackData = JSON.parse(body.toString('utf8'));
    } catch {
        return undefined;
    }

    if (!callbackData || typeof callbackData !== 'object') return undefined;
    let userInfo = (callbackData as Record<string, unknown>).user_info;
    if (typeof userInfo === 'string') {
        try {
            userInfo = JSON.parse(userInfo);
        } catch {
            return undefined;
        }
    }
    if (!userInfo || typeof userInfo !== 'object') return undefined;

    const info = userInfo as Record<string, unknown>;
    for (const key of ['nickname', 'nick_name', 'nickName']) {
        const value = info[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return undefined;
}

function extractUserInfoNickname(data: unknown): string | undefined {
    if (!data || typeof data !== 'object') return undefined;
    const info = data as Record<string, unknown>;
    for (const key of ['nick_name', 'nickname', 'nickName']) {
        const value = info[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
    }

    // Some responses wrap the profile in user_info; the Go endpoint normally
    // returns nick_name at the top level, but accepting both keeps parsing
    // compatible with deployed response variants.
    let nested = info.user_info;
    if (typeof nested === 'string') {
        try {
            nested = JSON.parse(nested);
        } catch {
            nested = undefined;
        }
    }
    return extractUserInfoNickname(nested);
}

async function fetchUserInfo(
    cookies: Map<string, string>,
    openid: string,
    accessToken: string,
    guid = 'web',
): Promise<unknown> {
    const timestamp = String(Date.now());
    const nonce = String(crypto.randomInt(0, 10000));
    const requestId = String(crypto.randomInt(1000, 10000));
    const signature = crypto.createHash('md5').update(`${timestamp}${nonce}`).digest('hex');
    const response = await request(USER_INFO_URL, cookies, {
        headers: {
            'Ual-Access-Access-Token': accessToken,
            'Ual-Access-Login-Type': '2',
            'Ual-Access-Openid': openid,
            'Ual-Access-Businessid': 'pc_yyb',
            'Ual-Access-Guid': guid || 'web',
            'Ual-Access-Nonce': nonce,
            'Ual-Access-Requestid': requestId,
            'Ual-Access-Signature': signature,
            'Ual-Access-Timestamp': timestamp,
        },
    });
    if (response.status < 200 || response.status >= 300) {
        throw new Error(`Unable to obtain WeChat user info (HTTP ${response.status})`);
    }
    return JSON.parse(response.body.toString('utf8'));
}

export class WxLoginService {
    async createQrSession(): Promise<{ session: WxLoginSession; qr: Buffer }> {
        // 扫码前先注册 guid：未激活的 guid 在 OAuth 回调会被网关直接拒绝（403 / -107）。
        const guid = newAppStoreGuid();
        try {
            await registerAppStoreGuid(guid);
        }
        catch (error: any) {
            if (isNetworkError(error)) {
                throw new Error(`无法连接微信服务器（${error?.message || '网络异常'}），请检查本机网络后重试`);
            }
            // guid 注册失败通常是网络被拦或网关不可达，带中文前缀便于界面直接展示。
            throw new Error(`扫码会话激活失败：${error?.message || '未知原因'}`);
        }
        const cookies = new Map<string, string>();
        const params = new URLSearchParams({
            appid: OAUTH_APP_ID,
            redirect_uri: `${CALLBACK_URL}?login_type=WX`,
            response_type: 'code',
            scope: 'snsapi_login,snsapi_runtime_pcsdk',
            // state 必须是这个 guid：回调时网关会校验 state 与 Cookie guid 一致。
            state: guid,
            fast_login: '1',
            self_redirect: 'true',
        });
        const page = await request(`${QR_CONNECT_URL}?${params}`, cookies).catch((error: any) => {
            if (isNetworkError(error)) {
                throw new Error(`无法连接微信服务器（${error?.message || '网络异常'}），请检查本机网络后重试`);
            }
            throw error;
        });
        if (page.status < 200 || page.status >= 300) throw new Error(`Unable to create WeChat QR session (HTTP ${page.status})`);
        const uuid = /\/connect\/qrcode\/([^"'>\s]+)/.exec(page.body.toString('utf8'))?.[1];
        if (!uuid) throw new Error('Unable to parse the WeChat QR session');
        const qr = await request(`${QR_IMAGE_BASE}${encodeURIComponent(uuid)}`, cookies);
        if (qr.status < 200 || qr.status >= 300) throw new Error(`Unable to download WeChat QR image (HTTP ${qr.status})`);
        return { session: { cookies, uuid, guid }, qr: qr.body };
    }

    async poll(session: WxLoginSession): Promise<ScanStatus> {
        if (session.oauthCode) return 'authorized';
        const params = new URLSearchParams({ uuid: session.uuid, _: String(Date.now()) });
        let response: HttpResult;
        try {
            response = await request(`${QR_POLL_URL}?${params}`, session.cookies, {}, 35_000);
        } catch (error: any) {
            // 长轮询本身就会挂 25 秒，网络抖动不该让整个扫码流程判死；按「还没结果」继续等。
            if (isNetworkError(error)) return 'waiting';
            throw error;
        }
        if (response.status < 200 || response.status >= 300) throw new Error(`WeChat QR polling failed (HTTP ${response.status})`);
        const body = response.body.toString('utf8');
        const errcode = /wx_errcode\s*=\s*(\d+)/.exec(body)?.[1];
        if (errcode === '408') return 'waiting';
        if (errcode === '404') return 'scanned';
        if (errcode === '403') return 'cancelled';
        if (errcode === '402') return 'expired';
        if (errcode === '405') {
            const code = /wx_code\s*=\s*'([^']+)'/.exec(body)?.[1];
            if (!code) throw new Error('WeChat authorization response did not include a code');
            // 诊断：扫码成功但换取登录态被拒时，需要确认拿到的 code 是否被截断/取错。
            console.log('[wx-login] poll 405 raw:', body.replace(/\s+/g, ' ').slice(0, 260), '| codeLen=', code.length, 'codeHead=', code.slice(0, 6));
            session.oauthCode = code;
            return 'authorized';
        }
        throw new Error('Unrecognized WeChat QR polling response');
    }

    async confirm(session: WxLoginSession): Promise<{
        openid: string;
        loginBuffer: string;
        refreshtoken: string;
        accesstoken: string;
        expires_in?: number;
        expires_at?: number;
    }> {
        if (!session.oauthCode) throw new Error('Waiting for scan authorization');
        // 授权 code 只能用一次：重复调用直接复用上次结果，
        // 否则第二次换取会被腾讯判为无授权（HTTP 403 RC_NO_AUTH_ERR）。
        if (session.confirmed) return session.confirmed;
        // state 与 Cookie 里的 guid 必须一致，且该 guid 已在扫码前注册过；
        // 缺任何一项，网关都会回 403 / -107 RC_NO_AUTH_ERR。
        const guid = session.guid || '';
        if (guid) session.cookies.set('guid', guid);
        const params = new URLSearchParams({ login_type: 'WX', code: session.oauthCode, state: guid || 'web' });
        const callback = await request(`${CALLBACK_URL}?${params}`, session.cookies, {
            headers: {
                'User-Agent': YYB_CLIENT_UA,
                'Referer': WEIXIN_REFERER,
                ...(guid ? { 'Ual-Access-Guid': guid } : {}),
            },
        });
        if (callback.status < 200 || callback.status >= 400) {
            // 诊断：把腾讯返回的原始报文带进错误里，前端红字就能看到真实原因。
            const detail = callback.body.toString('utf8').replace(/\s+/g, ' ').slice(0, 200);
            console.log('[wx-login] callback fail', callback.status, '| codeLen=', String(session.oauthCode).length, 'codeHead=', String(session.oauthCode).slice(0, 6), '| body=', detail);
            throw new Error(`WeChat authorization callback failed (HTTP ${callback.status})${detail ? `：${detail}` : ''}`);
        }
        const nickname = extractNickname(callback.body);
        const openid = requiredCookie(session.cookies, 'openid');
        const accessToken = requiredCookie(session.cookies, 'accesstoken');
        // refreshtoken 可选：部分环境不回传，缺失时只能重新扫码，不能续期。
        const refreshToken = session.cookies.get('refreshtoken') || '';
        let callbackData: any = {};
        try {
            callbackData = JSON.parse(callback.body.toString('utf8'));
        } catch {
            // OAuth 回调可能是 HTML，忽略即可。
        }
        const callbackInfo = callbackData?.user_info || callbackData?.userInfo || {};
        const expiry = tokenExpiry(
            callbackInfo.expires_in ?? callbackInfo.expiresIn
            ?? callbackData?.expires_in ?? callbackData?.expiresIn
            ?? session.cookies.get('expires_in'),
        );
        const payload = JSON.stringify({ extInfo: { listS: { unionid: { value: [openid] }, user_id: { value: [openid] }, access_token: { value: [accessToken] } }, listI: { user_type: { value: [0] } } } });
        const timestamp = String(Date.now());
        const nonce = String(crypto.randomInt(1000, 10000));
        const signature = crypto.createHash('md5').update(`${payload}${timestamp}${LOGIN_BUFFER_ACCESS_KEY}${nonce}`).digest('hex');
        const response = await request(LOGIN_BUFFER_URL, session.cookies, {
            method: 'POST', body: payload,
            headers: { 'Content-Type': 'application/json', 'Ual-Access-Businessid': 'pc_yyb_auth', 'Ual-Access-Timestamp': timestamp, 'Ual-Access-Nonce': nonce, 'Ual-Access-Signature': signature },
        });
        if (response.status < 200 || response.status >= 300) throw new Error(`Unable to obtain WeChat login buffer (HTTP ${response.status})`);
        const data = JSON.parse(response.body.toString('utf8'));
        const loginBuffer = data?.code === 0 ? pickLoginBuffer(data) : '';
        if (typeof loginBuffer !== 'string' || !loginBuffer) throw new Error('WeChat login buffer response is invalid');
        let userInfoNickname: string | undefined;
        try {
            const userInfo = await fetchUserInfo(session.cookies, openid, accessToken, session.guid || 'web');
            userInfoNickname = extractUserInfoNickname(userInfo);
        } catch {
            // The Go implementation treats profile lookup as best effort.
        }
        session.cookies.clear();
        session.openid = openid;
        session.nickname = userInfoNickname || nickname;
        session.loginBuffer = loginBuffer;
        session.refreshtoken = refreshToken;
        session.accesstoken = accessToken;
        session.expires_in = expiry.expires_in;
        session.expires_at = expiry.expires_at;
        const result = { openid, loginBuffer, refreshtoken: refreshToken, accesstoken: accessToken, ...expiry };
        session.confirmed = result;
        return result;
    }

    /**
     * 用 refreshtoken 续期微信授权，换回新的 accessToken 与 loginBuffer。
     * refreshtoken 是滚动凭证：刷新成功后旧值立即失效，调用方无论换 Buffer 成败都必须持久化新 token。
     */
    async refreshLoginBuffer(input: { openid?: string; refreshtoken?: string; accesstoken?: string }): Promise<WxRefreshResult> {
        const openid = String(input?.openid || '').trim();
        const refreshtoken = String(input?.refreshtoken || '').trim();
        const accesstoken = String(input?.accesstoken || '').trim();
        if (!openid || !refreshtoken) throw new Error('缺少刷新凭证（refreshtoken），请重新扫码登录');
        const payload = JSON.stringify({
            userInfo: { openId: openid, refreshToken: refreshtoken, accessToken: accesstoken, loginType: 'WX' },
        });
        const timestamp = String(Date.now());
        const nonce = String(crypto.randomInt(1000, 10000));
        const signature = crypto.createHash('md5').update(`${payload}${timestamp}${LOGIN_BUFFER_ACCESS_KEY}${nonce}`).digest('hex');
        const response = await request(REFRESH_TOKEN_URL, new Map(), {
            method: 'POST',
            body: payload,
            headers: {
                'Content-Type': 'application/json',
                'Ual-Access-Businessid': 'pc_yyb_auth',
                'Ual-Access-Timestamp': timestamp,
                'Ual-Access-Nonce': nonce,
                'Ual-Access-Signature': signature,
            },
        });
        if (response.status < 200 || response.status >= 300) {
            throw new Error(`微信授权续期请求失败（HTTP ${response.status}）`);
        }
        const data = JSON.parse(response.body.toString('utf8'));
        if (data?.code !== 0) {
            throw new Error(`微信授权续期失败：code=${String(data?.code)} msg=${String(data?.msg || '未知错误')}`);
        }
        const info = data.user_info || data.userInfo || {};
        const nextAccessToken = String(info.access_token || info.accessToken || '');
        const nextRefreshToken = String(info.refresh_token || info.refreshToken || refreshtoken);
        if (!nextAccessToken) throw new Error('微信授权续期响应缺少 access_token');
        const refreshedAt = Date.now();
        const expiry = tokenExpiry(info.expires_in ?? info.expiresIn ?? data.expires_in ?? data.expiresIn, refreshedAt);
        // 用新凭证换 loginBuffer；失败时抛出的错误里带上已滚动的新 token，调用方仍能落盘。
        const lbPayload = JSON.stringify({
            extInfo: {
                listS: {
                    unionid: { value: [openid] },
                    user_id: { value: [openid] },
                    access_token: { value: [nextAccessToken] },
                },
                listI: { user_type: { value: [0] } },
            },
        });
        const lbTimestamp = String(Date.now());
        const lbNonce = String(crypto.randomInt(1000, 10000));
        const lbSignature = crypto.createHash('md5').update(`${lbPayload}${lbTimestamp}${LOGIN_BUFFER_ACCESS_KEY}${lbNonce}`).digest('hex');
        let loginBuffer = '';
        try {
            const lbResponse = await request(LOGIN_BUFFER_URL, new Map(), {
                method: 'POST',
                body: lbPayload,
                headers: {
                    'Content-Type': 'application/json',
                    'Ual-Access-Businessid': 'pc_yyb_auth',
                    'Ual-Access-Timestamp': lbTimestamp,
                    'Ual-Access-Nonce': lbNonce,
                    'Ual-Access-Signature': lbSignature,
                    'Cookie': `openid=${openid}; accesstoken=${nextAccessToken}; refreshtoken=${nextRefreshToken}`,
                },
            });
            if (lbResponse.status < 200 || lbResponse.status >= 300) {
                throw new Error(`获取微信登录凭证失败（HTTP ${lbResponse.status}）`);
            }
            const lbData = JSON.parse(lbResponse.body.toString('utf8'));
            loginBuffer = lbData?.code === 0 ? pickLoginBuffer(lbData) : '';
            if (!loginBuffer) {
                throw new Error(`获取微信登录凭证失败：code=${String(lbData?.code)} msg=${String(lbData?.msg || '未知错误')}`);
            }
        } catch (error: any) {
            const rotated: any = new Error(error?.message || '获取微信登录凭证失败');
            rotated.rotated = { refreshtoken: nextRefreshToken, accesstoken: nextAccessToken, ...expiry, refreshedAt };
            throw rotated;
        }
        return {
            openid,
            refreshtoken: nextRefreshToken,
            accesstoken: nextAccessToken,
            loginBuffer,
            ...expiry,
            refreshedAt,
        };
    }

    async issueCode(session: WxLoginSession, appId: string): Promise<string> {
        if (!session.loginBuffer) throw new Error('WeChat login session has not been confirmed');
        return getNativeWxLoginCode(session.loginBuffer, appId);
    }

    destroy(session: WxLoginSession): void {
        session.cookies.clear();
        session.oauthCode = undefined;
        session.openid = undefined;
        session.nickname = undefined;
        session.loginBuffer = undefined;
        session.refreshtoken = undefined;
        session.accesstoken = undefined;
        session.expires_in = undefined;
        session.expires_at = undefined;
    }
}
