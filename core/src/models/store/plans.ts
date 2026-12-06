import type { CreatePlanInput, Plan, PlansData, UpdatePlanInput } from '../../types/plan';

export {};

/**
 * 套餐存储（SQLite 表 plans）。
 *
 * 三档套餐以前写死在 config 里，开源项目给别人用必须改代码；现在整表落盘，
 * 管理端页面直接增删改。量极小（几个到几十个），整表读进内存。
 *
 * 约定：
 * - key 创建后不可改，它是 tenants.plan 与订单记录的关联键；
 * - 删除前必须确认没有用户在用（由调用方校验），否则只能「下架」；
 * - price 为 null 表示未定价，订阅页显示「待定价」，不参与收款判断。
 */

const { getDataFile } = require('../../config/runtime-paths');
const { storageError } = require('../../services/json-db');
const sqlite = require('../../services/sqlite-db');
const { DEFAULT_PLANS, UNSUBSCRIBED_MAX_ACCOUNTS } = require('../../config/tenant-plans');

/** 仅作为错误信息里的可读标签保留；数据实际在 data/app.db 的 plans 表。 */
const PLANS_FILE: string = getDataFile('plans.json');
const KEY_PATTERN = /^[a-z][a-z0-9_-]{1,23}$/;
const MAX_DURATION_DAYS = 3650;
const MAX_MAX_ACCOUNTS = 999;

let plansCache: Plan[] | null = null;

function configError(message: string, code: string): Error {
    return Object.assign(new Error(message), { code });
}

function clonePlan(plan: Plan): Plan {
    return { ...plan };
}

function normalizePrice(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    // 价格单位是分，必须是整数；负数和小数一律视为非法，回落到「未定价」。
    if (!Number.isFinite(number) || number < 0) return null;
    return Math.round(number);
}

function normalizeDurationDays(value: unknown, fallback = 30): number {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > MAX_DURATION_DAYS) return fallback;
    return number;
}

function normalizeMaxAccountsValue(value: unknown, fallback = 1): number {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > MAX_MAX_ACCOUNTS) return fallback;
    return number;
}

function normalizePlan(raw: any, index: number): Plan | null {
    if (!raw || typeof raw !== 'object') return null;
    const key = String(raw.key || '').trim().toLowerCase();
    // key 不合法或重复的记录直接丢弃：它是关联键，脏 key 会让订单和用户对不上。
    if (!KEY_PATTERN.test(key)) return null;
    const now = Date.now();
    return {
        key,
        label: String(raw.label || key).trim() || key,
        maxAccounts: normalizeMaxAccountsValue(raw.maxAccounts, 1),
        price: normalizePrice(raw.price),
        durationDays: normalizeDurationDays(raw.durationDays, 30),
        description: String(raw.description || '').trim(),
        enabled: raw.enabled !== false,
        sort: Number.isFinite(Number(raw.sort)) ? Number(raw.sort) : (index + 1) * 10,
        createdAt: Number(raw.createdAt) || now,
        updatedAt: Number(raw.updatedAt) || Number(raw.createdAt) || now,
    };
}

function normalizeData(raw: unknown): PlansData {
    const source: any = raw && typeof raw === 'object' ? raw : {};
    const seen = new Set<string>();
    const plans: Plan[] = [];
    (Array.isArray(source.plans) ? source.plans : []).forEach((item: any, index: number) => {
        const plan = normalizePlan(item, index);
        if (!plan || seen.has(plan.key)) return;
        seen.add(plan.key);
        plans.push(plan);
    });
    return { plans };
}

function sortPlans(plans: Plan[]): Plan[] {
    return plans.slice().sort((a, b) => (a.sort - b.sort) || a.key.localeCompare(b.key));
}

function seedPlans(): PlansData {
    const now = Date.now();
    return {
        plans: DEFAULT_PLANS.map(item => ({ ...item, createdAt: now, updatedAt: now })),
    };
}

function loadPlans(): Plan[] {
    plansCache = null;
    let rows: any[];
    try {
        rows = sqlite.all('SELECT data FROM plans ORDER BY sort ASC, key ASC');
    }
    catch (error: any) {
        throw storageError('读取', PLANS_FILE, error);
    }
    // 空表：写入种子套餐，让运维能直接在管理端看到并修改。
    if (!rows.length) {
        const seeded = seedPlans();
        savePlans(seeded.plans);
        return plansCache!.map(clonePlan);
    }
    const plans = rows.map(row => sqlite.jsonParse(row.data, null)).filter(Boolean);
    plansCache = sortPlans(normalizeData({ plans }).plans);
    return plansCache.map(clonePlan);
}

function savePlans(plans: Plan[]): void {
    const normalized = normalizeData({ plans });
    try {
        sqlite.tx(() => {
            sqlite.run('DELETE FROM plans');
            const insert = 'INSERT INTO plans (key, sort, enabled, data) VALUES (?, ?, ?, ?)';
            for (const plan of normalized.plans) {
                sqlite.run(insert, [
                    plan.key,
                    Number(plan.sort) || 0,
                    plan.enabled ? 1 : 0,
                    JSON.stringify(plan),
                ]);
            }
        });
    }
    catch (error: any) {
        throw storageError('保存', PLANS_FILE, error);
    }
    plansCache = sortPlans(normalized.plans);
}

function currentPlans(): Plan[] {
    return plansCache ? plansCache.map(clonePlan) : loadPlans();
}

/** 全部套餐（含已下架），后台管理用。 */
function getPlans(): Plan[] {
    return currentPlans();
}

/** 订阅页只展示上架的。 */
function getEnabledPlans(): Plan[] {
    return currentPlans().filter(plan => plan.enabled);
}

function getPlan(key: unknown): Plan | null {
    const target = String(key || '').trim().toLowerCase();
    if (!target) return null;
    const found = currentPlans().find(plan => plan.key === target);
    return found ? clonePlan(found) : null;
}

function hasPlan(key: unknown): boolean {
    return getPlan(key) !== null;
}

function assertKey(key: string, exceptKey?: string): void {
    if (!KEY_PATTERN.test(key)) {
        throw configError('套餐标识需为 2–24 位小写字母开头，可含数字、下划线、短横线', 'INVALID_ARGUMENT');
    }
    const exists = currentPlans().some(plan => plan.key === key && plan.key !== exceptKey);
    if (exists) throw configError('套餐标识已存在', 'CONFLICT');
}

function createPlan(input: CreatePlanInput): Plan {
    const body: any = input && typeof input === 'object' ? input : {};
    const key = String(body.key || '').trim().toLowerCase();
    assertKey(key);
    const now = Date.now();
    const plan: Plan = {
        key,
        label: String(body.label || key).trim() || key,
        maxAccounts: normalizeMaxAccountsValue(body.maxAccounts, 1),
        price: normalizePrice(body.price),
        durationDays: normalizeDurationDays(body.durationDays, 30),
        description: String(body.description || '').trim(),
        enabled: body.enabled !== false,
        sort: Number.isFinite(Number(body.sort)) ? Number(body.sort) : (currentPlans().length + 1) * 10,
        createdAt: now,
        updatedAt: now,
    };
    const plans = currentPlans();
    plans.push(plan);
    savePlans(plans);
    return clonePlan(plan);
}

/** 部分更新。key 不可改，只能改展示与计费属性。 */
function updatePlan(key: unknown, patch: UpdatePlanInput): Plan {
    const target = String(key || '').trim().toLowerCase();
    const body: any = patch && typeof patch === 'object' ? patch : {};
    const plans = currentPlans();
    const index = plans.findIndex(plan => plan.key === target);
    if (index < 0) throw configError('套餐不存在', 'NOT_FOUND');

    const next: Plan = { ...plans[index] };
    if (body.label !== undefined) {
        const label = String(body.label || '').trim();
        if (!label) throw configError('套餐名称不能为空', 'INVALID_ARGUMENT');
        next.label = label;
    }
    if (body.maxAccounts !== undefined) {
        const number = Number(body.maxAccounts);
        if (!Number.isInteger(number) || number < 1 || number > MAX_MAX_ACCOUNTS) {
            throw configError(`账号数需为 1–${MAX_MAX_ACCOUNTS} 的整数`, 'INVALID_ARGUMENT');
        }
        next.maxAccounts = number;
    }
    if (body.price !== undefined) next.price = normalizePrice(body.price);
    if (body.durationDays !== undefined) {
        const number = Number(body.durationDays);
        if (!Number.isInteger(number) || number < 1 || number > MAX_DURATION_DAYS) {
            throw configError(`有效期需为 1–${MAX_DURATION_DAYS} 天`, 'INVALID_ARGUMENT');
        }
        next.durationDays = number;
    }
    if (body.description !== undefined) next.description = String(body.description || '').trim();
    if (body.enabled !== undefined) next.enabled = body.enabled !== false;
    if (body.sort !== undefined) {
        const number = Number(body.sort);
        if (!Number.isFinite(number)) throw configError('排序需为数字', 'INVALID_ARGUMENT');
        next.sort = number;
    }
    next.updatedAt = Date.now();
    plans[index] = next;
    savePlans(plans);
    return clonePlan(next);
}

/**
 * 删除套餐。调用方必须先确认没有用户在用（store 不认识 tenants，避免循环依赖）。
 * 有用户在用就只能下架，否则这些用户的 plan 会指向一个不存在的套餐。
 */
function deletePlan(key: unknown): void {
    const target = String(key || '').trim().toLowerCase();
    const plans = currentPlans();
    const index = plans.findIndex(plan => plan.key === target);
    if (index < 0) throw configError('套餐不存在', 'NOT_FOUND');
    plans.splice(index, 1);
    savePlans(plans);
}

/** 套餐默认配额；套餐已被删掉时回落 1，别把老用户直接锁死成 0。 */
function planMaxAccounts(key: unknown): number {
    const plan = getPlan(key);
    if (plan) return plan.maxAccounts;
    return String(key || '').trim() ? 1 : UNSUBSCRIBED_MAX_ACCOUNTS;
}

/**
 * 配额归一化。
 *
 * - -1：不限（平台手工放开）
 * - 0：未订阅
 * - 其他非法值：有套餐回落套餐默认，没套餐就是 0
 */
function normalizeMaxAccounts(value: unknown, planKey: unknown): number {
    const number = Number(value);
    if (number === -1) return -1;
    if (number === 0) return UNSUBSCRIBED_MAX_ACCOUNTS;
    if (!Number.isInteger(number) || number < 1) {
        return String(planKey || '').trim() ? planMaxAccounts(planKey) : UNSUBSCRIBED_MAX_ACCOUNTS;
    }
    return number;
}

/** 对外（订阅页）展示的套餐列表，只含上架的。 */
function publicPlanList(): Plan[] {
    return getEnabledPlans();
}

/** 有任意一个上架套餐配了价格，才认为「可以收款」。 */
function hasPricedPlan(): boolean {
    return getEnabledPlans().some(plan => Number(plan.price) > 0);
}

module.exports = {
    PLANS_FILE,
    getPlans,
    getEnabledPlans,
    getPlan,
    hasPlan,
    createPlan,
    updatePlan,
    deletePlan,
    planMaxAccounts,
    normalizeMaxAccounts,
    publicPlanList,
    hasPricedPlan,
};
