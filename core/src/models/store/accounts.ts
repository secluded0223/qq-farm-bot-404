import type { Account, AccountsData } from '../../types/account';
export {};

const { storageError } = require('../../services/json-db');
const sqlite = require('../../services/sqlite-db');
const cipher = require('../../services/credential-cipher');

/** 需要落盘加密的凭据字段。 */
const SECRET_FIELDS = ['refreshtoken', 'accesstoken', 'loginBuffer'] as const;

const { ACCOUNTS_FILE } = require('./shared-state');
let accountsCache: AccountsData | null = null;

function cloneAccounts(data: AccountsData): AccountsData {
    return { accounts: data.accounts.map(account => ({ ...account })), nextId: data.nextId };
}

function loadAccounts(): AccountsData {
    accountsCache = null;
    try {
        const rows = sqlite.all('SELECT data FROM accounts ORDER BY CAST(id AS INTEGER) ASC, id ASC');
        const raw = {
            accounts: rows.map(row => sqlite.jsonParse(row.data, null)).filter(Boolean),
            nextId: 0,
        };
        const data = normalizeAccountsData(raw);
        // 存量明文凭据：检测到任意一条未加密就整表重写为密文（幂等，停服执行最安全）。
        const hasPlaintextSecret = raw.accounts.some((account: any) =>
            SECRET_FIELDS.some(field => {
                const value = String(account?.[field] || '');
                return !!value && !cipher.isEncrypted(value);
            }));
        if (hasPlaintextSecret || raw.accounts.some((account: any) => !Number(account?.createdAt))) saveAccounts(data);
        accountsCache = data;
        return cloneAccounts(data);
    } catch (error: any) {
        throw storageError('读取', ACCOUNTS_FILE, error);
    }
}

/** 落盘前把凭据字段加密；内存里始终是明文，业务代码无感知。 */
function sealCredentials(data: AccountsData): AccountsData {
    return {
        ...data,
        accounts: data.accounts.map(account => {
            const sealed: any = { ...account };
            for (const field of SECRET_FIELDS) {
                if (sealed[field]) sealed[field] = cipher.encryptField(sealed[field], String(account.id || ''), field);
            }
            return sealed;
        }),
    };
}

function saveAccounts(data: AccountsData): void {
    let normalized: AccountsData;
    try {
        normalized = normalizeAccountsData(data);
        const sealed = sealCredentials(normalized);
        sqlite.tx(() => {
            const keep = new Set(sealed.accounts.map(account => String(account.id)));
            for (const row of sqlite.all('SELECT id FROM accounts')) {
                if (!keep.has(String(row.id))) sqlite.run('DELETE FROM accounts WHERE id = ?', [String(row.id)]);
            }
            const upsert = `INSERT INTO accounts (id, tenant_id, name, updated_at, data)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    tenant_id = excluded.tenant_id,
                    name = excluded.name,
                    updated_at = excluded.updated_at,
                    data = excluded.data`;
            for (const account of sealed.accounts) {
                sqlite.run(upsert, [
                    String(account.id),
                    String((account as any).tenantId || ''),
                    String(account.name || ''),
                    Number(account.updatedAt) || Date.now(),
                    JSON.stringify(account),
                ]);
            }
        });
    }
    catch (error: any) { throw storageError('保存', ACCOUNTS_FILE, error); }
    accountsCache = normalized;
}

function getAccounts(): AccountsData {
    return accountsCache ? cloneAccounts(accountsCache) : loadAccounts();
}

function normalizeAccountsData(raw: unknown): AccountsData {
    const data: any = raw && typeof raw === 'object' ? raw : {};
    const accounts: Account[] = (Array.isArray(data.accounts) ? data.accounts : []).map(normalizeAccount);
    const maxId = accounts.reduce((m: number, a: any) => Math.max(m, Number.parseInt(a && a.id, 10) || 0), 0);
    let nextId = Number.parseInt(data.nextId, 10);
    if (!Number.isFinite(nextId) || nextId <= 0) nextId = maxId + 1;
    if (accounts.length === 0) nextId = 1;
    if (nextId <= maxId) nextId = maxId + 1;
    return { accounts, nextId };
}

function normalizeAccount(raw: any): Account {
    const source = raw && typeof raw === 'object' ? raw : {};
    const account: Account = {
        id: String(source.id || ''),
        name: String(source.name || ''),
        code: String(source.code || ''),
        platform: String(source.platform || 'qq'),
        uin: String(source.uin || ''),
        qq: String(source.qq || source.uin || ''),
        avatar: String(source.avatar || source.avatarUrl || ''),
        createdAt: Number(source.createdAt) || Date.now(),
        updatedAt: Number(source.updatedAt) || Date.now(),
        // 旧账号没有该字段时默认视为未启用：引入该字段前服务重启从不自动拉起账号，
        // 升级后不能突然全部启动；手动启动成功一次后才写入 true。
        autoStart: typeof source.autoStart === 'boolean' ? source.autoStart : false,
    };
    const nick = String(source.nick || '').trim();
    if (nick) account.nick = nick;
    // 租户归属：保留已有值，缺失时不在这里补默认值，由迁移脚本统一回填，
    // 避免运行期悄悄改写账号归属。
    const tenantId = String(source.tenantId || '').trim();
    if (tenantId) account.tenantId = tenantId;
    const wxid = String(source.wxid || '').trim();
    if (wxid) account.wxid = wxid;
    // 身份字段只在确实存在时写入，避免旧数据被盖上空字符串而影响判重。
    const openid = String(source.openid || source.wxid || '').trim();
    if (openid) account.openid = openid;
    const gid = String(source.gid || '').trim();
    if (gid) account.gid = gid;
    // 微信续期凭证：缺失时留空，续期逻辑会按“需要重新扫码”处理。
    // 落盘是密文，这里解密；单条解密失败只清空该字段，不能让整表读不出来。
    let decryptFailed = false;
    for (const field of SECRET_FIELDS) {
        const decrypted = cipher.decryptField(source[field], account.id, field);
        if (!decrypted.ok) { decryptFailed = true; continue; }
        if (decrypted.value) (account as any)[field] = decrypted.value;
    }
    if (decryptFailed) account.credentialDecryptError = true;
    for (const key of ['expires_in', 'expires_at', 'wxCredentialRefreshedAt', 'wxCredentialLastAttemptAt'] as const) {
        const value = Number(source[key]);
        if (Number.isFinite(value) && value > 0) account[key] = value;
    }
    const refreshError = String(source.wxCredentialRefreshError || '').trim();
    if (refreshError) account.wxCredentialRefreshError = refreshError;
    return account;
}

/** 账号里需要原样透传写入的凭证/续期状态字段。 */
const CREDENTIAL_KEYS = [
    'refreshtoken', 'accesstoken', 'loginBuffer',
    'expires_in', 'expires_at',
    'wxCredentialRefreshedAt', 'wxCredentialLastAttemptAt', 'wxCredentialRefreshError',
] as const;

function addOrUpdateAccount(acc: Partial<Account> & { avatarUrl?: string }): AccountsData {
    const { ensureAccountConfig } = require('./account-config');
    const data = getAccounts();
    let touchedAccountId = '';
    const source: any = acc || {};
    const cleanAccount: any = {};
    for (const key of ['id', 'tenantId', 'name', 'code', 'platform', 'uin', 'qq', 'avatar', 'avatarUrl', 'nick', 'wxid', 'autoStart', 'openid', 'gid', ...CREDENTIAL_KEYS]) {
        if (source[key] !== undefined) cleanAccount[key] = source[key];
    }
    acc = cleanAccount;
    if (acc.id) {
        const idx = data.accounts.findIndex(a => a.id === acc.id);
        if (idx >= 0) {
            data.accounts[idx] = { ...data.accounts[idx], ...acc, name: acc.name !== undefined ? acc.name : data.accounts[idx].name, updatedAt: Date.now() };
            touchedAccountId = String(data.accounts[idx].id || '');
        }
    } else {
        const id = data.nextId++;
        touchedAccountId = String(id);
        const created: any = {
            id: touchedAccountId,
            name: acc.name || `账号${id}`,
            code: acc.code || '',
            platform: acc.platform || 'qq',
            uin: acc.uin ? String(acc.uin) : '',
            qq: acc.qq ? String(acc.qq) : (acc.uin ? String(acc.uin) : ''),
            avatar: acc.avatar || acc.avatarUrl || '',
            openid: acc.openid ? String(acc.openid) : '',
            gid: acc.gid ? String(acc.gid) : '',
            // 新账号由随后的 startAccount 成功后写入 true；启动失败时保持 false。
            autoStart: typeof acc.autoStart === 'boolean' ? acc.autoStart : false,
            createdAt: Date.now(),
            updatedAt: Date.now(),
        };
        for (const key of CREDENTIAL_KEYS) {
            if (acc[key] !== undefined) created[key] = acc[key];
        }
        if (acc.wxid !== undefined) created.wxid = acc.wxid;
        if (acc.tenantId !== undefined) created.tenantId = String(acc.tenantId);
        data.accounts.push(created);
    }
    if (touchedAccountId) {
        ensureAccountConfig(touchedAccountId);
    }
    saveAccounts(data);
    return data;
}

function deleteAccount(id: unknown): AccountsData {
    const { removeAccountConfig } = require('./account-config');
    const data = getAccounts();
    data.accounts = data.accounts.filter(a => a.id !== String(id));
    if (data.accounts.length === 0) {
        data.nextId = 1;
    }
    saveAccounts(data);
    removeAccountConfig(id);
    return data;
}

/** 平台把账号从一个租户转移到另一个租户（账号目录不变，只改归属）。 */
function reassignTenant(ids: string[], tenantId: string): AccountsData {
    const data = getAccounts();
    const targets = new Set((Array.isArray(ids) ? ids : []).map(id => String(id)));
    if (targets.size === 0) return data;
    data.accounts = data.accounts.map(account => (
        targets.has(String(account.id))
            ? { ...account, tenantId: String(tenantId), updatedAt: Date.now() }
            : account
    ));
    saveAccounts(data);
    return data;
}

module.exports = {
    loadAccounts,
    saveAccounts,
    getAccounts,
    normalizeAccountsData,
    addOrUpdateAccount,
    deleteAccount,
    reassignTenant,
};
