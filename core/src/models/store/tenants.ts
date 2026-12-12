import type { CreateTenantInput, PublicTenant, Tenant, TenantsData, UpdateTenantInput } from '../../types/tenant';

export {};

/**
 * 租户存储（SQLite 表 tenants）。控制面数据，量很小（几十到几百条）。
 *
 * 表里同时存索引列（username_lc 唯一索引、plan）和完整 JSON，
 * 登录按用户名查得动，加业务字段又不用改表结构。
 *
 * 凭据与管理员同一套 PBKDF2 哈希（models/auth-security），这里只存哈希。
 */

const { getDataFile } = require('../../config/runtime-paths');
const { storageError } = require('../../services/json-db');
const sqlite = require('../../services/sqlite-db');
const security = require('../auth-security');
const {
    DEFAULT_TENANT_GRACE_DAYS,
    UNSUBSCRIBED_MAX_ACCOUNTS,
    isReservedTenantUsername,
} = require('../../config/tenant-plans');
// 套餐表已数据化到 SQLite plans 表，配额与合法性都从这里查，不再读硬编码常量。
const plansStore = require('./plans');

/** 仅作为错误信息里的可读标签保留；数据实际在 data/app.db 的 tenants 表。 */
const TENANTS_FILE: string = getDataFile('tenants.json');
const USERNAME_PATTERN = /^[\w-]{3,32}$/;
const MAX_GRACE_DAYS = 90;

/**
 * 新建用户的初始密码。
 *
 * 平台发号时只给账号，密码统一是这个临时密码，登录后由 Login.vue 强制改密
 * （mustChangePassword=true）。它本身不符合强度规则（纯数字且是弱口令黑名单），
 * 所以创建时走 security.hashPassword 直接落库，不套 validatePasswordStrength——
 * 强度要求落在「改密」那一步，由 /api/user/change-password 把关。
 */
const DEFAULT_TENANT_PASSWORD = '123456';

let tenantsCache: TenantsData | null = null;

function configError(message: string, code: string): Error {
    return Object.assign(new Error(message), { code });
}

function cloneTenant(tenant: Tenant): Tenant {
    return { ...tenant };
}

function cloneData(data: TenantsData): TenantsData {
    return { tenants: data.tenants.map(cloneTenant), nextId: data.nextId };
}

function normalizeStatus(value: unknown): 'pending' | 'active' | 'disabled' {
    return value === 'pending' || value === 'disabled' ? value : 'active';
}

function normalizeExpiresAt(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : null;
}

function normalizeTenant(raw: any): Tenant | null {
    if (!raw || typeof raw !== 'object') return null;
    const username = String(raw.username || '').trim();
    const passwordHash = String(raw.passwordHash || '').trim();
    // 没有用户名或凭据的记录一律视为脏数据丢弃，避免出现无法登录又占着 id 的租户。
    if (!username || !passwordHash) return null;
    // 没有 plan 就是「未订阅」，配额归零；不要悄悄塞一个默认套餐，
    // 否则老数据或手改文件会凭空多出可用额度。
    // 这里不校验套餐是否还在 plans.json 里：套餐被删后仍保留 key，
    // 后台才看得见「这个用户挂着一个已删除的套餐」，否则会被静默退成未订阅。
    const plan = String(raw.plan || '').trim().toLowerCase() || null;
    const graceDays = Number(raw.graceDays);
    return {
        id: String(raw.id || ''),
        name: String(raw.name || username).trim() || username,
        username,
        passwordHash,
        plan,
        status: normalizeStatus(raw.status),
        maxAccounts: plan ? plansStore.normalizeMaxAccounts(raw.maxAccounts, plan) : UNSUBSCRIBED_MAX_ACCOUNTS,
        expiresAt: normalizeExpiresAt(raw.expiresAt),
        graceDays: Number.isInteger(graceDays) && graceDays >= 0 && graceDays <= MAX_GRACE_DAYS
            ? graceDays
            : DEFAULT_TENANT_GRACE_DAYS,
        mustChangePassword: raw.mustChangePassword === true || undefined,
        createdAt: Number(raw.createdAt) || Date.now(),
        updatedAt: Number(raw.updatedAt) || Number(raw.createdAt) || Date.now(),
    };
}

function normalizeData(raw: unknown): TenantsData {
    const source: any = raw && typeof raw === 'object' ? raw : {};
    const tenants: Tenant[] = (Array.isArray(source.tenants) ? source.tenants : [])
        .map(normalizeTenant)
        .filter((tenant: Tenant | null): tenant is Tenant => tenant !== null);
    const maxId = tenants.reduce((max: number, tenant: Tenant) => Math.max(max, Number.parseInt(tenant.id, 10) || 0), 0);
    let nextId = Number.parseInt(source.nextId, 10);
    if (!Number.isFinite(nextId) || nextId <= 0) nextId = maxId + 1;
    if (nextId <= maxId) nextId = maxId + 1;
    return { tenants, nextId };
}

function loadTenants(): TenantsData {
    tenantsCache = null;
    let rows: any[];
    try {
        rows = sqlite.all('SELECT data FROM tenants ORDER BY CAST(id AS INTEGER) ASC');
    }
    catch (error: any) {
        throw storageError('读取', TENANTS_FILE, error);
    }
    const raw = { tenants: rows.map(row => sqlite.jsonParse(row.data, null)).filter(Boolean) };
    tenantsCache = normalizeData(raw);
    return cloneData(tenantsCache);
}

function saveTenants(data: TenantsData): void {
    let normalized: TenantsData;
    try {
        normalized = normalizeData(data);
        sqlite.tx(() => {
            const keep = new Set(normalized.tenants.map(tenant => tenant.id));
            for (const row of sqlite.all('SELECT id FROM tenants')) {
                if (!keep.has(String(row.id))) sqlite.run('DELETE FROM tenants WHERE id = ?', [String(row.id)]);
            }
            const upsert = `INSERT INTO tenants (id, username, username_lc, plan, status, data)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    username = excluded.username,
                    username_lc = excluded.username_lc,
                    plan = excluded.plan,
                    status = excluded.status,
                    data = excluded.data`;
            for (const tenant of normalized.tenants) {
                sqlite.run(upsert, [
                    tenant.id,
                    tenant.username,
                    tenant.username.toLowerCase(),
                    tenant.plan,
                    tenant.status,
                    JSON.stringify(tenant),
                ]);
            }
        });
    }
    catch (error: any) {
        throw storageError('保存', TENANTS_FILE, error);
    }
    tenantsCache = normalized;
}

function currentData(): TenantsData {
    return tenantsCache ? cloneData(tenantsCache) : loadTenants();
}

function getTenants(): TenantsData {
    return currentData();
}

function getTenant(id: unknown): Tenant | null {
    const key = String(id || '').trim();
    if (!key) return null;
    const found = currentData().tenants.find(tenant => tenant.id === key);
    return found ? cloneTenant(found) : null;
}

/** 登录用：用户名大小写不敏感，避免 Admin / admin 出现两个可登录主体。 */
function getTenantByUsername(username: unknown): Tenant | null {
    const key = String(username || '').trim().toLowerCase();
    if (!key) return null;
    const found = currentData().tenants.find(tenant => tenant.username.toLowerCase() === key);
    return found ? cloneTenant(found) : null;
}

function publicTenant(tenant: Tenant): PublicTenant {
    const { passwordHash, ...rest } = tenant;
    return rest;
}

function assertUsername(username: string, exceptId?: string): void {
    if (!USERNAME_PATTERN.test(username)) {
        throw configError('用户名需为 3–32 位字母、数字、下划线或短横线', 'INVALID_ARGUMENT');
    }
    // admin 属于平台管理员，租户占用会导致登录时身份无法区分。
    if (isReservedTenantUsername(username)) {
        throw configError('该用户名为平台管理员保留，请更换', 'INVALID_ARGUMENT');
    }
    const exists = currentData().tenants.some(tenant =>
        tenant.username.toLowerCase() === username.toLowerCase() && tenant.id !== exceptId);
    if (exists) throw configError('用户名已存在', 'CONFLICT');
}

function hashNewPassword(password: unknown): string {
    const value = String(password || '');
    const validation = security.validatePasswordStrength(value);
    if (!validation.valid) throw configError(validation.errors.join('；'), 'INVALID_ARGUMENT');
    return security.hashPassword(value);
}

function createTenant(input: CreateTenantInput): PublicTenant {
    const body: any = input && typeof input === 'object' ? input : {};
    const username = String(body.username || '').trim();
    assertUsername(username);
    // 平台只发账号密码，套餐等用户登录后自己订阅，所以默认没有套餐。
    const plan = String(body.plan || '').trim().toLowerCase() || null;
    // 新建时允许直接指定套餐（管理员手工开通场景），但必须是真实存在的套餐。
    if (plan && !plansStore.hasPlan(plan)) throw configError('未知套餐', 'INVALID_ARGUMENT');
    // 没给密码就用临时密码，并强制首次登录修改。
    const givenPassword = String(body.password || '');
    const passwordHash = givenPassword
        ? hashNewPassword(givenPassword)
        : security.hashPassword(DEFAULT_TENANT_PASSWORD);
    const data = currentData();
    const now = Date.now();
    const tenant: Tenant = {
        id: String(data.nextId),
        name: String(body.name || username).trim() || username,
        username,
        passwordHash,
        plan,
        status: normalizeStatus(body.status),
        maxAccounts: plan ? plansStore.normalizeMaxAccounts(body.maxAccounts, plan) : UNSUBSCRIBED_MAX_ACCOUNTS,
        expiresAt: normalizeExpiresAt(body.expiresAt),
        graceDays: Number.isInteger(body.graceDays) && body.graceDays >= 0 && body.graceDays <= MAX_GRACE_DAYS
            ? body.graceDays
            : DEFAULT_TENANT_GRACE_DAYS,
        // 临时密码 / 管理员设定的初始密码都必须首次登录改掉；只有显式传 false 才跳过。
        mustChangePassword: body.mustChangePassword === false ? undefined : true,
        createdAt: now,
        updatedAt: now,
    };
    data.tenants.push(tenant);
    data.nextId = Number(tenant.id) + 1;
    saveTenants(data);
    return publicTenant(tenant);
}

/**
 * 部分更新。改套餐且没有显式给 maxAccounts 时，配额跟随新套餐的默认值，
 * 避免降档后仍留着高套餐的配额。
 */
function updateTenant(id: unknown, patch: UpdateTenantInput): PublicTenant {
    const key = String(id || '').trim();
    const body: any = patch && typeof patch === 'object' ? patch : {};
    const data = currentData();
    const index = data.tenants.findIndex(tenant => tenant.id === key);
    if (index < 0) throw configError('用户不存在', 'NOT_FOUND');

    const current = data.tenants[index];
    const next: Tenant = { ...current };

    if (body.username !== undefined) {
        const username = String(body.username || '').trim();
        assertUsername(username, current.id);
        next.username = username;
    }
    if (body.name !== undefined) {
        const name = String(body.name || '').trim();
        if (!name) throw configError('用户名称不能为空', 'INVALID_ARGUMENT');
        next.name = name;
    }
    if (body.password !== undefined) {
        next.passwordHash = hashNewPassword(body.password);
        next.mustChangePassword = true;
    }
    if (body.plan !== undefined) {
        // null 表示退回未订阅（停掉套餐、清空配额），其余必须是已知套餐。
        if (body.plan === null) {
            next.plan = null;
            next.maxAccounts = UNSUBSCRIBED_MAX_ACCOUNTS;
        }
        else {
            const plan = String(body.plan || '').trim().toLowerCase();
            if (!plansStore.hasPlan(plan)) throw configError('未知套餐', 'INVALID_ARGUMENT');
            next.plan = plan;
            if (body.maxAccounts === undefined) next.maxAccounts = plansStore.planMaxAccounts(plan);
        }
    }
    if (body.maxAccounts !== undefined) {
        next.maxAccounts = plansStore.normalizeMaxAccounts(body.maxAccounts, next.plan);
    }
    if (body.expiresAt !== undefined) next.expiresAt = normalizeExpiresAt(body.expiresAt);
    if (body.status !== undefined) next.status = normalizeStatus(body.status);
    if (body.graceDays !== undefined) {
        const graceDays = Number(body.graceDays);
        if (!Number.isInteger(graceDays) || graceDays < 0 || graceDays > MAX_GRACE_DAYS) {
            throw configError(`宽限天数需为 0–${MAX_GRACE_DAYS} 的整数`, 'INVALID_ARGUMENT');
        }
        next.graceDays = graceDays;
    }
    if (body.mustChangePassword !== undefined) {
        next.mustChangePassword = body.mustChangePassword === true || undefined;
    }

    next.updatedAt = Date.now();
    data.tenants[index] = next;
    saveTenants(data);
    return publicTenant(next);
}

/**
 * 把密码重置成平台临时密码，并标记首次登录必须改。
 *
 * 和建号时同一个道理：临时密码本身不满足强度规则（纯数字且在弱口令黑名单），
 * 所以这里走 security.hashPassword 直接落库，不套 hashNewPassword 的校验。
 * 强度要求落在「用户下次登录强制改密」那一步，由 /api/user/change-password 把关。
 */
function resetTenantPassword(id: unknown): PublicTenant {
    const key = String(id || '').trim();
    const data = currentData();
    const index = data.tenants.findIndex(tenant => tenant.id === key);
    if (index < 0) throw configError('用户不存在', 'NOT_FOUND');

    const next: Tenant = { ...data.tenants[index] };
    next.passwordHash = security.hashPassword(DEFAULT_TENANT_PASSWORD);
    next.mustChangePassword = true;
    next.updatedAt = Date.now();

    data.tenants[index] = next;
    saveTenants(data);
    return publicTenant(next);
}

/** 是否已订阅：有套餐且配额大于 0 才算能用。 */
function isSubscribed(tenant: Tenant | null | undefined): boolean {
    if (!tenant) return false;
    if (!tenant.plan) return false;
    return Number(tenant.maxAccounts) !== UNSUBSCRIBED_MAX_ACCOUNTS;
}

/** 统计正在使用某套餐的用户数：删除套餐前必须先过这一关，否则这些用户会指向空套餐。 */
function countTenantsByPlan(planKey: unknown): number {
    const key = String(planKey || '').trim().toLowerCase();
    if (!key) return 0;
    return currentData().tenants.filter(tenant => String(tenant.plan || '').toLowerCase() === key).length;
}

/** 账号配额是否已满；-1 表示不限。 */
function isOverQuota(tenant: Tenant, accountCount: number): boolean {
    if (!tenant || tenant.maxAccounts === -1) return false;
    return accountCount >= tenant.maxAccounts;
}

/** 到期判定：expiresAt 为 null 表示永久；宽限期内仍可登录但只读，由调用方处理。 */
function isExpired(tenant: Tenant, now = Date.now()): boolean {
    if (!tenant || tenant.expiresAt === null) return false;
    return now > tenant.expiresAt;
}

function isInGrace(tenant: Tenant, now = Date.now()): boolean {
    if (!isExpired(tenant, now)) return false;
    const graceMs = (tenant.graceDays || 0) * 24 * 60 * 60 * 1000;
    return now <= Number(tenant.expiresAt) + graceMs;
}

module.exports = {
    TENANTS_FILE,
    DEFAULT_TENANT_PASSWORD,
    getTenants,
    getTenant,
    getTenantByUsername,
    publicTenant,
    createTenant,
    updateTenant,
    resetTenantPassword,
    isSubscribed,
    countTenantsByPlan,
    isOverQuota,
    isExpired,
    isInGrace,
};
