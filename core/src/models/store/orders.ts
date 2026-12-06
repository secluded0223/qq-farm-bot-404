import type { CreateOrderInput, Order, OrdersData } from '../../types/order';

export {};

/**
 * 订单存储（SQLite 表 orders）。
 *
 * 订单会随用户增长而累积，所以这里**不做内存缓存**：每次按索引查询，
 * 内存占用与订单总量无关。列表/筛选/统计都下推到 SQL。
 *
 * 状态机：pending → paid（回调/补单）/ closed（超时或手工关闭）/ failed。
 * paid 是终态，不允许再改。markPaid 用 `WHERE status='pending'` 的条件更新
 * 做比较并交换，返回的 changes 就是幂等依据 —— 重复回调不会重复入账，
 * 即使两个进程同时处理同一笔回调也只有一次能改成功。
 */

const crypto = require('node:crypto');

const { getDataFile } = require('../../config/runtime-paths');
const { storageError } = require('../../services/json-db');
const sqlite = require('../../services/sqlite-db');

/** 仅作为错误信息里的可读标签保留；数据实际在 data/app.db 的 orders 表。 */
const ORDERS_FILE: string = getDataFile('orders.json');
/** 只保留最近这么多单（订阅是低频操作，2000 单够查很久）。 */
const MAX_ORDERS = 2000;
const STATUSES = ['pending', 'paid', 'closed', 'failed'];

const COLUMNS = 'id, trade_no, tenant_id, plan, status, amount, created_at, paid_at, data';

function configError(message: string, code: string): Error {
    return Object.assign(new Error(message), { code });
}

function cloneOrder(order: Order): Order {
    return { ...order, rawCallback: order.rawCallback ? { ...order.rawCallback } : null };
}

function normalizeStatus(value: unknown): Order['status'] {
    const status = String(value || '');
    return (STATUSES.includes(status) ? status : 'pending') as Order['status'];
}

function normalizeOrder(raw: any): Order | null {
    if (!raw || typeof raw !== 'object') return null;
    const tradeNo = String(raw.tradeNo || '').trim();
    if (!tradeNo) return null;
    const amount = Number(raw.amount);
    const credit = Number(raw.credit);
    return {
        id: String(raw.id || ''),
        tradeNo,
        tenantId: String(raw.tenantId || ''),
        tenantName: String(raw.tenantName || ''),
        username: String(raw.username || ''),
        plan: String(raw.plan || ''),
        planLabel: String(raw.planLabel || raw.plan || ''),
        amount: Number.isFinite(amount) ? Math.round(amount) : 0,
        status: normalizeStatus(raw.status),
        // 老订单没有 kind，按首次订阅处理：支付成功照旧顺延（到期为空时等价于从现在起算）。
        kind: ['renew', 'upgrade', 'code'].includes(raw.kind) ? raw.kind : 'new',
        upgradeFrom: raw.upgradeFrom ? String(raw.upgradeFrom) : null,
        credit: Number.isFinite(credit) ? Math.max(0, Math.round(credit)) : 0,
        channel: String(raw.channel || ''),
        gatewayTradeNo: raw.gatewayTradeNo ? String(raw.gatewayTradeNo) : null,
        createdAt: Number(raw.createdAt) || Date.now(),
        paidAt: Number(raw.paidAt) || null,
        closedAt: Number(raw.closedAt) || null,
        rawCallback: (raw.rawCallback && typeof raw.rawCallback === 'object') ? raw.rawCallback : null,
        note: String(raw.note || ''),
    };
}

function normalizeData(raw: unknown): OrdersData {
    const source: any = raw && typeof raw === 'object' ? raw : {};
    const orders: Order[] = (Array.isArray(source.orders) ? source.orders : [])
        .map(normalizeOrder)
        .filter((order: Order | null): order is Order => order !== null);
    const maxId = orders.reduce((max: number, order: Order) => Math.max(max, Number.parseInt(order.id, 10) || 0), 0);
    let nextId = Number.parseInt(source.nextId, 10);
    if (!Number.isFinite(nextId) || nextId <= 0) nextId = maxId + 1;
    if (nextId <= maxId) nextId = maxId + 1;
    return { orders, nextId };
}

function rowFromOrder(order: Order): any[] {
    return [
        order.id,
        order.tradeNo,
        order.tenantId,
        order.plan,
        order.status,
        order.amount,
        order.createdAt,
        order.paidAt,
        JSON.stringify(order),
    ];
}

function orderFromRow(row: any): Order | null {
    if (!row) return null;
    return normalizeOrder(sqlite.jsonParse(row.data, null));
}

/** 按创建时间倒序读出全部订单；只在导入/兼容旧调用时需要，正常路径走 SQL 查询。 */
function loadOrders(): OrdersData {
    let rows: any[];
    try {
        rows = sqlite.all(`SELECT ${COLUMNS} FROM orders ORDER BY created_at DESC`);
    }
    catch (error: any) {
        throw storageError('读取', ORDERS_FILE, error);
    }
    const orders = rows.map(orderFromRow).filter((order): order is Order => order !== null);
    const data = normalizeData({ orders });
    // 序号对齐实际数据，避免导入后新建订单撞号。
    sqlite.bumpSequence('orders', data.nextId);
    return data;
}

function insertRow(order: Order): void {
    sqlite.run(
        `INSERT INTO orders (id, trade_no, tenant_id, plan, status, amount, created_at, paid_at, data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        rowFromOrder(order),
    );
}

function updateRow(order: Order): void {
    sqlite.run(
        `UPDATE orders SET trade_no = ?, tenant_id = ?, plan = ?, status = ?, amount = ?, created_at = ?, paid_at = ?, data = ?
         WHERE id = ?`,
        [
            order.tradeNo,
            order.tenantId,
            order.plan,
            order.status,
            order.amount,
            order.createdAt,
            order.paidAt,
            JSON.stringify(order),
            order.id,
        ],
    );
}

/** 超出上限时按创建时间淘汰最老的，避免表无限增长。 */
function pruneRows(): void {
    sqlite.run(
        'DELETE FROM orders WHERE id NOT IN (SELECT id FROM orders ORDER BY created_at DESC LIMIT ?)',
        [MAX_ORDERS],
    );
}

/**
 * 生成商户订单号：时间戳 + 随机，32 位以内（易支付要求 <=32）。
 * 不用自增 id 是为了不把「平台一共卖了多少单」暴露在支付页 URL 上。
 */
function newTradeNo(): string {
    const stamp = Date.now().toString(36).toUpperCase();
    const random = crypto.randomBytes(5).toString('hex').toUpperCase();
    return `${stamp}${random}`;
}

function createOrder(input: CreateOrderInput): Order {
    const body: any = input && typeof input === 'object' ? input : {};
    try {
        return sqlite.tx(() => {
            const order: Order = {
                id: String(sqlite.nextSequence('orders')),
                tradeNo: newTradeNo(),
                tenantId: String(body.tenantId || ''),
                tenantName: String(body.tenantName || ''),
                username: String(body.username || ''),
                plan: String(body.plan || ''),
                planLabel: String(body.planLabel || body.plan || ''),
                amount: Math.round(Number(body.amount) || 0),
                status: 'pending',
                kind: ['renew', 'upgrade', 'code'].includes(body.kind) ? body.kind : 'new',
                upgradeFrom: body.upgradeFrom ? String(body.upgradeFrom) : null,
                credit: Math.max(0, Math.round(Number(body.credit) || 0)),
                channel: String(body.channel || ''),
                gatewayTradeNo: null,
                createdAt: Date.now(),
                paidAt: null,
                closedAt: null,
                rawCallback: null,
                note: '',
            };
            insertRow(order);
            pruneRows();
            return cloneOrder(order);
        });
    }
    catch (error: any) {
        throw storageError('保存', ORDERS_FILE, error);
    }
}

function getOrder(id: unknown): Order | null {
    const key = String(id || '').trim();
    if (!key) return null;
    return orderFromRow(sqlite.get(`SELECT ${COLUMNS} FROM orders WHERE id = ?`, [key]));
}

function getOrderByTradeNo(tradeNo: unknown): Order | null {
    const key = String(tradeNo || '').trim();
    if (!key) return null;
    return orderFromRow(sqlite.get(`SELECT ${COLUMNS} FROM orders WHERE trade_no = ?`, [key]));
}

function listOrders(options: { tenantId?: string; status?: string; keyword?: string; limit?: number } = {}): Order[] {
    const { tenantId, status, keyword } = options;
    const limit = Math.max(1, Math.min(Number(options.limit) || 200, MAX_ORDERS));
    const where: string[] = [];
    const params: any[] = [];
    if (tenantId) {
        where.push('tenant_id = ?');
        params.push(String(tenantId));
    }
    if (status) {
        where.push('status = ?');
        params.push(String(status));
    }
    const key = String(keyword || '').trim().toLowerCase();
    if (key) {
        // 关键字只搜订单号/用户名/用户名称；JSON 列里取这两项用 LIKE，量小可接受。
        where.push(`(lower(trade_no) LIKE ? OR lower(json_extract(data, '$.username')) LIKE ?
            OR lower(json_extract(data, '$.tenantName')) LIKE ?)`);
        const like = `%${key}%`;
        params.push(like, like, like);
    }
    const sql = `SELECT ${COLUMNS} FROM orders
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY created_at DESC LIMIT ?`;
    params.push(limit);
    return sqlite.all(sql, params)
        .map(orderFromRow)
        .filter((order): order is Order => order !== null);
}

/** 某用户最近一单未支付的：同一套餐重复点「订阅」时直接复用，避免刷出一堆 pending。 */
/**
 * 同一用户、同一套餐、同金额的待支付单复用，避免连点刷出一堆 pending。
 *
 * 金额必须一起比：升级单的金额是差价，和同套餐的续费单不一样，
 * 只按 plan 匹配会把「续费 ¥3.60」和「升级补差 ¥4.20」当成同一单。
 */
function findPendingOrder(tenantId: unknown, plan: unknown, amount?: unknown): Order | null {
    const tid = String(tenantId || '').trim();
    const planKey = String(plan || '').trim();
    if (!tid || !planKey) return null;
    const hasAmount = amount !== undefined && amount !== null && Number.isFinite(Number(amount));
    if (hasAmount) {
        return orderFromRow(sqlite.get(
            `SELECT ${COLUMNS} FROM orders WHERE tenant_id = ? AND plan = ? AND status = 'pending' AND amount = ?
             ORDER BY created_at DESC LIMIT 1`,
            [tid, planKey, Math.round(Number(amount))],
        ));
    }
    return orderFromRow(sqlite.get(
        `SELECT ${COLUMNS} FROM orders WHERE tenant_id = ? AND plan = ? AND status = 'pending'
         ORDER BY created_at DESC LIMIT 1`,
        [tid, planKey],
    ));
}

/**
 * 标记已支付。只有 pending 能被改，返回 changed=false 表示重复回调，
 * 调用方据此跳过「再次开通套餐」，这是幂等的关键。
 */
function markPaid(id: unknown, patch: { gatewayTradeNo?: string | null; rawCallback?: Record<string, any> | null; note?: string } = {}): { changed: boolean; order: Order | null } {
    const key = String(id || '').trim();
    if (!key) return { changed: false, order: null };
    try {
        return sqlite.tx(() => {
            const current = getOrder(key);
            if (!current) return { changed: false, order: null };
            if (current.status !== 'pending') return { changed: false, order: cloneOrder(current) };

            const next: Order = {
                ...current,
                status: 'paid',
                paidAt: Date.now(),
                gatewayTradeNo: patch.gatewayTradeNo ? String(patch.gatewayTradeNo) : current.gatewayTradeNo,
                rawCallback: patch.rawCallback || current.rawCallback,
                note: patch.note !== undefined ? String(patch.note) : current.note,
            };
            // 条件更新：并发下只有第一个能把 pending 改成 paid。
            const info = sqlite.run(
                `UPDATE orders SET status = 'paid', paid_at = ?, data = ? WHERE id = ? AND status = 'pending'`,
                [next.paidAt, JSON.stringify(next), key],
            );
            if (!info.changes) {
                const latest = getOrder(key);
                return { changed: false, order: latest ? cloneOrder(latest) : null };
            }
            return { changed: true, order: cloneOrder(next) };
        });
    }
    catch (error: any) {
        throw storageError('保存', ORDERS_FILE, error);
    }
}

/** 标记失败（金额不符、渠道报错等）。同样只允许从 pending 转过去。 */
function markFailed(id: unknown, note: string, rawCallback?: Record<string, any> | null): Order | null {
    const key = String(id || '').trim();
    if (!key) return null;
    try {
        return sqlite.tx(() => {
            const current = getOrder(key);
            if (!current) return null;
            if (current.status !== 'pending') return cloneOrder(current);
            const next: Order = {
                ...current,
                status: 'failed',
                closedAt: Date.now(),
                note: String(note || ''),
                rawCallback: rawCallback || current.rawCallback,
            };
            const info = sqlite.run(
                `UPDATE orders SET status = 'failed', data = ? WHERE id = ? AND status = 'pending'`,
                [JSON.stringify(next), key],
            );
            if (!info.changes) {
                const latest = getOrder(key);
                return latest ? cloneOrder(latest) : null;
            }
            return cloneOrder(next);
        });
    }
    catch (error: any) {
        throw storageError('保存', ORDERS_FILE, error);
    }
}

function closeOrder(id: unknown, note = ''): Order {
    const key = String(id || '').trim();
    try {
        return sqlite.tx(() => {
            const current = getOrder(key);
            if (!current) throw configError('订单不存在', 'NOT_FOUND');
            if (current.status === 'paid') throw configError('订单已支付，不能关闭', 'CONFLICT');
            const next: Order = {
                ...current,
                status: 'closed',
                closedAt: Date.now(),
                note: note || current.note,
            };
            updateRow(next);
            return cloneOrder(next);
        });
    }
    catch (error: any) {
        if (error?.code === 'NOT_FOUND' || error?.code === 'CONFLICT') throw error;
        throw storageError('保存', ORDERS_FILE, error);
    }
}

/** 统计：管理端概览用（今日收入、待支付单数）。聚合下推到 SQL，不把订单读进内存。 */
function stats(): { totalPaid: number; todayPaid: number; pending: number; paidCount: number } {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayStart = startOfToday.getTime();
    const paid = sqlite.get(
        `SELECT COALESCE(SUM(amount), 0) AS total,
                COALESCE(SUM(CASE WHEN paid_at >= ? THEN amount ELSE 0 END), 0) AS today,
                COUNT(*) AS c
         FROM orders WHERE status = 'paid'`,
        [todayStart],
    ) || {};
    const pendingRow = sqlite.get(`SELECT COUNT(*) AS c FROM orders WHERE status = 'pending'`) || {};
    return {
        totalPaid: Number(paid.total) || 0,
        todayPaid: Number(paid.today) || 0,
        pending: Number(pendingRow.c) || 0,
        paidCount: Number(paid.c) || 0,
    };
}

/**
 * 今日 0 点起按小时分桶的已支付金额（单位：分，长度固定 24）。
 *
 * 大屏的趋势图需要「每小时入账」而不是「每笔订单」，前端拿 200 条订单自己聚合
 * 会在订单量上去后失真，所以直接让 SQLite 分组。空桶补 0，前端不用再判空。
 */
function hourlyRevenue(dayStart: number): number[] {
    const since = Number(dayStart) || 0;
    const buckets: number[] = Array.from({ length: 24 }, () => 0);
    const rows = sqlite.all(
        `SELECT CAST((paid_at - ?) / 3600000 AS INTEGER) AS bucket,
                COALESCE(SUM(amount), 0) AS amount
         FROM orders
         WHERE status = 'paid' AND paid_at >= ? AND paid_at < ?
         GROUP BY bucket`,
        [since, since, since + 86_400_000],
    );
    for (const row of rows) {
        const index = Number(row.bucket);
        if (Number.isInteger(index) && index >= 0 && index < 24) {
            buckets[index] = Number(row.amount) || 0;
        }
    }
    return buckets;
}

module.exports = {
    ORDERS_FILE,
    loadOrders,
    normalizeData,
    createOrder,
    getOrder,
    getOrderByTradeNo,
    listOrders,
    findPendingOrder,
    markPaid,
    markFailed,
    closeOrder,
    stats,
    hourlyRevenue,
};
