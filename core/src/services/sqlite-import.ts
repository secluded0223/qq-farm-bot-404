export {};

/**
 * 把旧的 JSON 数据一次性导入 SQLite（data/app.db）。
 *
 * 为什么放在这里而不是各个 store 里：store 首次被 require 时就会读数据，
 * 如果在 store 内部做导入，「先读到空表 → 建默认管理员」这类副作用会覆盖真实数据。
 * 所以导入挂到 sqlite-db 建表之后、任何业务读取之前，用传进来的 conn 直接写。
 *
 * 幂等：每张表只在**为空**时导入；全部完成后再打一个 meta 标记，
 * 之后即使 JSON 文件还在也不会重复导入。
 *
 * 旧的 JSON 文件不删除，作为只读备份保留。
 */

const fs = require('node:fs');
const path = require('node:path');
const { getDataFile } = require('../config/runtime-paths');

const IMPORT_FLAG = 'legacy_json_imported_at';

function readJson(file: string): any {
    try {
        const raw = fs.readFileSync(file, 'utf8');
        if (!raw.trim()) return null;
        return JSON.parse(raw);
    }
    catch {
        return null;
    }
}

function tableEmpty(conn: any, table: string): boolean {
    try {
        const row = conn.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get();
        return (Number(row?.c) || 0) === 0;
    }
    catch {
        return false;
    }
}

function setMeta(conn: any, key: string, value: string): void {
    conn.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(key, String(value));
}

function importPlans(conn: any): number {
    if (!tableEmpty(conn, 'plans')) return 0;
    const data = readJson(getDataFile('plans.json'));
    const plans = Array.isArray(data?.plans) ? data.plans : [];
    const insert = conn.prepare('INSERT OR REPLACE INTO plans (key, sort, enabled, data) VALUES (?, ?, ?, ?)');
    let count = 0;
    for (const plan of plans) {
        const key = String(plan?.key || '').trim();
        if (!key) continue;
        insert.run(key, Number(plan.sort) || 0, plan.enabled === false ? 0 : 1, JSON.stringify(plan));
        count += 1;
    }
    return count;
}

function importTenants(conn: any): number {
    if (!tableEmpty(conn, 'tenants')) return 0;
    const data = readJson(getDataFile('tenants.json'));
    const tenants = Array.isArray(data?.tenants) ? data.tenants : [];
    const insert = conn.prepare(
        'INSERT OR REPLACE INTO tenants (id, username, username_lc, plan, status, data) VALUES (?, ?, ?, ?, ?, ?)',
    );
    let count = 0;
    for (const tenant of tenants) {
        const id = String(tenant?.id || '').trim();
        const username = String(tenant?.username || '').trim();
        if (!id || !username) continue;
        insert.run(
            id,
            username,
            username.toLowerCase(),
            tenant.plan ? String(tenant.plan) : null,
            String(tenant.status || 'active'),
            JSON.stringify(tenant),
        );
        count += 1;
    }
    return count;
}

function importOrders(conn: any): number {
    if (!tableEmpty(conn, 'orders')) return 0;
    const data = readJson(getDataFile('orders.json'));
    const orders = Array.isArray(data?.orders) ? data.orders : [];
    const insert = conn.prepare(
        `INSERT OR REPLACE INTO orders (id, trade_no, tenant_id, plan, status, amount, created_at, paid_at, data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let count = 0;
    let maxId = 0;
    for (const order of orders) {
        const id = String(order?.id || '').trim();
        const tradeNo = String(order?.tradeNo || '').trim();
        if (!id || !tradeNo) continue;
        maxId = Math.max(maxId, Number.parseInt(id, 10) || 0);
        insert.run(
            id,
            tradeNo,
            String(order.tenantId || ''),
            String(order.plan || ''),
            String(order.status || 'pending'),
            Number(order.amount) || 0,
            Number(order.createdAt) || Date.now(),
            order.paidAt ? Number(order.paidAt) : null,
            JSON.stringify(order),
        );
        count += 1;
    }
    // 序号必须推到存量最大 id 之后，否则新订单会撞主键。
    if (maxId > 0) setMeta(conn, 'seq:orders', String(maxId + 1));
    return count;
}

function importPaymentChannels(conn: any): number {
    if (!tableEmpty(conn, 'payment_channels')) return 0;
    const data = readJson(getDataFile('payment-channels.json'));
    const channels = data?.channels && typeof data.channels === 'object' ? data.channels : {};
    const insert = conn.prepare(
        'INSERT OR REPLACE INTO payment_channels (id, enabled, updated_at, data) VALUES (?, ?, ?, ?)',
    );
    let count = 0;
    for (const [id, stored] of Object.entries<any>(channels)) {
        if (!stored || typeof stored !== 'object') continue;
        const channel = { id, enabled: stored.enabled === true, config: stored.config || {}, updatedAt: Number(stored.updatedAt) || Date.now() };
        insert.run(id, channel.enabled ? 1 : 0, channel.updatedAt, JSON.stringify(channel));
        count += 1;
    }
    return count;
}

function importAdminTokens(conn: any): number {
    if (!tableEmpty(conn, 'admin_tokens')) return 0;
    const data = readJson(getDataFile('admin-tokens.json'));
    const tokens = Array.isArray(data) ? data : (Array.isArray(data?.tokens) ? data.tokens : []);
    const insert = conn.prepare(
        'INSERT OR REPLACE INTO admin_tokens (hash, role, username, tenant_id, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    let count = 0;
    for (const item of tokens) {
        const hash = String(item?.hash || '').trim();
        if (!hash) continue;
        const role = item.role === 'tenant' ? 'tenant' : 'admin';
        insert.run(
            hash,
            role,
            String(item.username || (role === 'admin' ? 'admin' : '')).trim() || 'admin',
            role === 'tenant' ? String(item.tenantId || '') : null,
            Number(item.createdAt) || Date.now(),
            item.lastUsedAt ? Number(item.lastUsedAt) : null,
        );
        count += 1;
    }
    return count;
}

function importAdmin(conn: any): number {
    if (!tableEmpty(conn, 'admins')) return 0;
    const data = readJson(getDataFile('admin.json'));
    const record = data?.admin && typeof data.admin === 'object' ? data.admin : data;
    if (!record || !String(record.password || '').trim()) return 0;
    const username = String(record.username || 'admin').trim() || 'admin';
    const admin = {
        username,
        password: String(record.password),
        createdAt: Number(record.createdAt) || Date.now(),
        ...(record.mustChangePassword === true ? { mustChangePassword: true } : {}),
    };
    conn.prepare('INSERT OR REPLACE INTO admins (id, username_lc, data) VALUES (?, ?, ?)')
        .run('admin', username.toLowerCase(), JSON.stringify(admin));
    return 1;
}

function importAccounts(conn: any): number {
    if (!tableEmpty(conn, 'accounts')) return 0;
    const data = readJson(getDataFile('accounts.json'));
    const accounts = Array.isArray(data?.accounts) ? data.accounts : [];
    const insert = conn.prepare(
        'INSERT OR REPLACE INTO accounts (id, tenant_id, name, updated_at, data) VALUES (?, ?, ?, ?, ?)',
    );
    let count = 0;
    for (const account of accounts) {
        const id = String(account?.id || '').trim();
        if (!id) continue;
        insert.run(
            id,
            String(account.tenantId || ''),
            String(account.name || ''),
            Number(account.updatedAt) || Date.now(),
            JSON.stringify(account),
        );
        count += 1;
    }
    return count;
}

/**
 * 账号配置有两个历史来源：
 * 1. account-configs/<id>.json（拆分后的现状）
 * 2. store.json 里内联的 accountConfigs（更早的聚合格式）
 * 两边都读，拆分文件优先。
 */
function importAccountConfigs(conn: any): number {
    if (!tableEmpty(conn, 'account_configs')) return 0;
    const insert = conn.prepare(
        'INSERT OR REPLACE INTO account_configs (account_id, data) VALUES (?, ?)',
    );
    let count = 0;

    const dir = getDataFile('account-configs');
    if (fs.existsSync(dir)) {
        for (const name of fs.readdirSync(dir)) {
            if (!name.endsWith('.json') || name.startsWith('.')) continue;
            const id = name.slice(0, -5);
            const config = readJson(path.join(dir, name));
            if (!config || typeof config !== 'object' || Array.isArray(config)) continue;
            insert.run(id, JSON.stringify(config));
            count += 1;
        }
    }

    const store = readJson(getDataFile('store.json'));
    const legacy = store?.accountConfigs;
    if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
        for (const [id, config] of Object.entries<any>(legacy)) {
            if (!config || typeof config !== 'object' || Array.isArray(config)) continue;
            if (count > 0) {
                // 拆分文件已经存在时不覆盖，避免旧聚合数据盖掉新配置。
                const exists = conn.prepare('SELECT 1 FROM account_configs WHERE account_id = ?').get(id);
                if (exists) continue;
            }
            insert.run(String(id), JSON.stringify(config));
            count += 1;
        }
    }
    return count;
}

function importGlobalConfig(conn: any): number {
    const exists = conn.prepare(`SELECT 1 FROM kv WHERE ns = 'global' AND key = 'document'`).get();
    if (exists) return 0;
    const store = readJson(getDataFile('store.json'));
    if (!store || typeof store !== 'object' || Array.isArray(store)) return 0;
    const { accountConfigs: _accounts, accountConfigStorageVersion: _version, ...document } = store;
    conn.prepare(`INSERT INTO kv (ns, key, value) VALUES ('global', 'document', ?)`)
        .run(JSON.stringify(document));
    return 1;
}

/**
 * 入口：由 sqlite-db 在 migrate 之后调用。
 * 返回每张表导入的条数，方便启动日志核对。
 */
function importLegacy(conn: any): Record<string, number> {
    const done = conn.prepare('SELECT value FROM meta WHERE key = ?').get(IMPORT_FLAG);
    if (done) return { skipped: 1 };

    const summary: Record<string, number> = {};
    const job = conn.transaction(() => {
        summary.plans = importPlans(conn);
        summary.tenants = importTenants(conn);
        summary.orders = importOrders(conn);
        summary.paymentChannels = importPaymentChannels(conn);
        summary.adminTokens = importAdminTokens(conn);
        summary.admins = importAdmin(conn);
        summary.accounts = importAccounts(conn);
        summary.accountConfigs = importAccountConfigs(conn);
        summary.globalConfig = importGlobalConfig(conn);
        setMeta(conn, IMPORT_FLAG, String(Date.now()));
    });
    job();
    return summary;
}

module.exports = { importLegacy, IMPORT_FLAG };
