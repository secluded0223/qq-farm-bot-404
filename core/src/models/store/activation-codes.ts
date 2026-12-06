import type { ActivationCode, ActivationCodeStatus, GenerateActivationInput, ListActivationQuery } from '../../types/activation-code';

export {};

/**
 * 激活码存储（SQLite 表 activation_codes）。
 *
 * 业务定位：线下售卖、代理分销、活动发卡。用户拿到一串码，在「套餐」页兑换，
 * 兑换成功后调 subscription 的 activatePlan 开通，和在线支付走同一条开通链路。
 *
 * 三个必须守住的点：
 * - 一码一用：claimCode 用 `UPDATE ... WHERE status='unused'` 的条件更新，
 *   并发下只有一个请求能拿到 changes=1，另一个直接失败，不会重复开通；
 * - 码本身有独立有效期（expires_at），和套餐到期时间是两回事；
 * - 生成时把 planLabel 一起写进记录：套餐后来被删了，后台仍看得懂这码是卖什么。
 */

const crypto = require('node:crypto');
const sqlite = require('../../services/sqlite-db');

/**
 * 去掉了 0/O/1/I/L 这类肉眼易混字符。
 * 用户是照着卡片手输的，少一个歧义字符就少一次「码无效」的客服。
 */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 16;
const MAX_BATCH = 200;

const STATUSES: ActivationCodeStatus[] = ['unused', 'used', 'void'];

function codeError(message: string, code: string): Error {
    return Object.assign(new Error(message), { code });
}

/** 用户输入可能是小写、带横线、带空格，统一成存储用的归一化形式。 */
function normalizeCode(input: unknown): string {
    return String(input ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** 展示用：每 4 位插一个横线。 */
function formatCode(code: string): string {
    const normalized = normalizeCode(code);
    return normalized.replace(/(.{4})/g, '$1-').replace(/-$/, '');
}

function randomCode(): string {
    let out = '';
    for (let i = 0; i < CODE_LENGTH; i += 1) {
        out += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
    }
    return out;
}

function normalizeStatus(value: unknown): ActivationCodeStatus {
    return STATUSES.includes(value as ActivationCodeStatus) ? value as ActivationCodeStatus : 'unused';
}

function parseRecord(row: any): ActivationCode | null {
    if (!row) return null;
    const record = sqlite.jsonParse(row.data, null);
    if (!record || typeof record !== 'object') return null;
    return {
        code: normalizeCode(record.code || row.code),
        plan: String(record.plan || row.plan || ''),
        planLabel: String(record.planLabel || ''),
        days: Number(record.days) || 0,
        price: record.price === null || record.price === undefined ? null : Math.max(0, Math.round(Number(record.price) || 0)),
        status: normalizeStatus(record.status || row.status),
        batchId: String(record.batchId || row.batch_id || ''),
        note: String(record.note || ''),
        createdAt: Number(record.createdAt || row.created_at) || 0,
        expiresAt: record.expiresAt === null || record.expiresAt === undefined ? null : Number(record.expiresAt),
        usedAt: record.usedAt === null || record.usedAt === undefined ? null : Number(record.usedAt),
        usedByTenantId: record.usedByTenantId ? String(record.usedByTenantId) : null,
        usedByUsername: record.usedByUsername ? String(record.usedByUsername) : null,
        usedPlanLabel: record.usedPlanLabel ? String(record.usedPlanLabel) : null,
        voidedAt: record.voidedAt === null || record.voidedAt === undefined ? null : Number(record.voidedAt),
    };
}

function nextBatchId(): string {
    const now = new Date();
    const stamp = [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, '0'),
        String(now.getDate()).padStart(2, '0'),
    ].join('');
    const seq = sqlite.nextSequence('activation_batch', 1);
    return `AC${stamp}-${String(seq).padStart(4, '0')}`;
}

function insertRecord(record: ActivationCode): void {
    sqlite.run(
        `INSERT INTO activation_codes (code, plan, status, batch_id, created_at, expires_at, used_at, data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            record.code,
            record.plan,
            record.status,
            record.batchId,
            record.createdAt,
            record.expiresAt,
            record.usedAt,
            JSON.stringify(record),
        ],
    );
}

/**
 * 批量生成。同一批共用一个 batchId，方便「整批作废 / 整批导出」。
 * 撞码概率极低（31^16），但仍然重试，不让主键冲突把整批打回。
 */
function generateCodes(input: GenerateActivationInput): ActivationCode[] {
    const plan = String(input.plan || '').trim();
    if (!plan) throw codeError('请选择套餐', 'INVALID_ARGUMENT');

    const count = Math.trunc(Number(input.count));
    if (!Number.isFinite(count) || count < 1) throw codeError('生成数量至少为 1', 'INVALID_ARGUMENT');
    if (count > MAX_BATCH) throw codeError(`一次最多生成 ${MAX_BATCH} 张`, 'INVALID_ARGUMENT');

    const days = Math.trunc(Number(input.days));
    if (!Number.isFinite(days) || days < 1 || days > 3650) {
        throw codeError('有效天数需在 1–3650 之间', 'INVALID_ARGUMENT');
    }

    // 前端清空日期框会传空串，和 null 一样按「不过期」处理。
    const rawExpires: any = input.expiresAt;
    const expiresAt = rawExpires === null || rawExpires === undefined || rawExpires === ''
        ? null
        : Number(rawExpires);
    if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= Date.now())) {
        throw codeError('激活码自身的有效期必须晚于当前时间', 'INVALID_ARGUMENT');
    }

    // 实收单价：不传就跟随套餐标价（null），传 0 表示赠送。
    const rawPrice: any = input.price;
    const price = rawPrice === null || rawPrice === undefined || rawPrice === ''
        ? null
        : Math.round(Number(rawPrice));
    if (price !== null && (!Number.isFinite(price) || price < 0)) {
        throw codeError('实收单价不能为负数', 'INVALID_ARGUMENT');
    }

    const now = Date.now();
    const batchId = nextBatchId();
    const note = String(input.note || '').trim().slice(0, 120);
    const planLabel = String(input.planLabel || plan);

    const created: ActivationCode[] = [];
    sqlite.tx(() => {
        for (let i = 0; i < count; i += 1) {
            let code = randomCode();
            let guard = 0;
            while (sqlite.get('SELECT 1 AS hit FROM activation_codes WHERE code = ?', [code]) && guard < 8) {
                code = randomCode();
                guard += 1;
            }
            const record: ActivationCode = {
                code,
                plan,
                planLabel,
                days,
                price,
                status: 'unused',
                batchId,
                note,
                createdAt: now,
                expiresAt,
                usedAt: null,
                usedByTenantId: null,
                usedByUsername: null,
                usedPlanLabel: null,
                voidedAt: null,
            };
            insertRecord(record);
            created.push(record);
        }
    });
    return created;
}

function getRecord(code: unknown): ActivationCode | null {
    const normalized = normalizeCode(code);
    if (!normalized) return null;
    const row = sqlite.get('SELECT data, code, plan, status, batch_id, created_at FROM activation_codes WHERE code = ?', [normalized]);
    return parseRecord(row);
}

function listCodes(query: ListActivationQuery = {}): { items: ActivationCode[]; total: number } {
    const where: string[] = [];
    const params: any[] = [];

    if (query.status && STATUSES.includes(query.status)) {
        where.push('status = ?');
        params.push(query.status);
    }
    if (query.plan) {
        where.push('plan = ?');
        params.push(String(query.plan));
    }
    if (query.batchId) {
        where.push('batch_id = ?');
        params.push(String(query.batchId));
    }
    const keyword = String(query.keyword || '').trim();
    if (keyword) {
        // 码本身走索引列，备注/使用人走 JSON 列；这个量级（几千条）LIKE 足够。
        where.push('(code LIKE ? OR data LIKE ?)');
        params.push(`%${keyword.toUpperCase()}%`, `%${keyword}%`);
    }

    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const totalRow = sqlite.get(`SELECT COUNT(*) AS c FROM activation_codes ${clause}`, params) || {};
    const limit = Math.min(Math.max(Math.trunc(Number(query.limit)) || 50, 1), 200);
    const offset = Math.max(Math.trunc(Number(query.offset)) || 0, 0);

    const rows = sqlite.all(
        `SELECT data, code, plan, status, batch_id, created_at
         FROM activation_codes ${clause}
         ORDER BY created_at DESC, code ASC
         LIMIT ? OFFSET ?`,
        [...params, limit, offset],
    );

    return {
        items: rows.map(parseRecord).filter(Boolean) as ActivationCode[],
        total: Number(totalRow.c) || 0,
    };
}

function stats(): Record<ActivationCodeStatus, number> {
    const out: Record<ActivationCodeStatus, number> = { unused: 0, used: 0, void: 0 };
    const rows = sqlite.all('SELECT status, COUNT(*) AS c FROM activation_codes GROUP BY status');
    for (const row of rows) {
        const key = normalizeStatus(row.status);
        out[key] = Number(row.c) || 0;
    }
    return out;
}

/**
 * 占用一张码：校验 + 条件更新，必须在调用方的事务里执行。
 *
 * 返回的是「占用前」的记录，调用方据此知道该开通哪个套餐、多少天。
 * 校验失败抛错，事务回滚，码保持原状。
 */
function claimCode(code: unknown, tenant: { id: string; username: string }): ActivationCode {
    const record = getRecord(code);
    if (!record) throw codeError('激活码不存在，请检查是否输错', 'CODE_NOT_FOUND');
    if (record.status === 'void') throw codeError('该激活码已被作废，请联系管理员', 'CODE_VOID');
    if (record.status === 'used') throw codeError('该激活码已被使用', 'CODE_USED');
    if (record.expiresAt !== null && record.expiresAt <= Date.now()) {
        throw codeError('该激活码已过期', 'CODE_EXPIRED');
    }

    const usedAt = Date.now();
    const next: ActivationCode = {
        ...record,
        status: 'used',
        usedAt,
        usedByTenantId: tenant.id,
        usedByUsername: tenant.username,
    };
    const info = sqlite.run(
        `UPDATE activation_codes
            SET status = 'used', used_at = ?, data = ?
          WHERE code = ? AND status = 'unused'`,
        [usedAt, JSON.stringify(next), record.code],
    );
    // changes=0 说明在读取和更新之间被别的请求抢走了。
    if (!info.changes) throw codeError('该激活码已被使用', 'CODE_USED');
    return record;
}

/** 兑换成功后补记实际开通的套餐名（管理员可能改了套餐展示名）。 */
function markUsedPlan(code: unknown, planLabel: string): void {
    const record = getRecord(code);
    if (!record) return;
    sqlite.run(
        'UPDATE activation_codes SET data = ? WHERE code = ?',
        [JSON.stringify({ ...record, usedPlanLabel: planLabel }), record.code],
    );
}

function voidCode(code: unknown): ActivationCode {
    const record = getRecord(code);
    if (!record) throw codeError('激活码不存在', 'NOT_FOUND');
    if (record.status === 'used') throw codeError('已使用的激活码不能作废', 'CONFLICT');
    if (record.status === 'void') return record;
    const next: ActivationCode = { ...record, status: 'void', voidedAt: Date.now() };
    sqlite.run(
        `UPDATE activation_codes SET status = 'void', data = ? WHERE code = ? AND status = 'unused'`,
        [JSON.stringify(next), record.code],
    );
    return next;
}

/** 整批作废：只动未使用的，已使用的不回收（那是已经卖出去的服务）。 */
function voidBatch(batchId: string): number {
    const normalized = String(batchId || '').trim();
    if (!normalized) throw codeError('缺少批次号', 'INVALID_ARGUMENT');
    const rows = sqlite.all(
        `SELECT data, code FROM activation_codes WHERE batch_id = ? AND status = 'unused'`,
        [normalized],
    );
    const voidedAt = Date.now();
    let changed = 0;
    sqlite.tx(() => {
        for (const row of rows) {
            const record = parseRecord(row);
            if (!record) continue;
            const info = sqlite.run(
                `UPDATE activation_codes SET status = 'void', data = ? WHERE code = ? AND status = 'unused'`,
                [JSON.stringify({ ...record, status: 'void', voidedAt }), record.code],
            );
            changed += Number(info.changes) || 0;
        }
    });
    return changed;
}

/** 删除：只允许删未使用或已作废的，已使用的必须留痕。 */
function deleteCode(code: unknown): void {
    const record = getRecord(code);
    if (!record) throw codeError('激活码不存在', 'NOT_FOUND');
    if (record.status === 'used') throw codeError('已使用的激活码不能删除', 'CONFLICT');
    sqlite.run('DELETE FROM activation_codes WHERE code = ?', [record.code]);
}

module.exports = {
    CODE_ALPHABET,
    MAX_BATCH,
    normalizeCode,
    formatCode,
    generateCodes,
    getRecord,
    listCodes,
    stats,
    claimCode,
    markUsedPlan,
    voidCode,
    voidBatch,
    deleteCode,
};
