export {};

/**
 * SQLite 连接与表结构（data/app.db）。
 *
 * 设计取舍：
 * - 用 better-sqlite3 的**同步** API。整个服务本来就是同步读写文件，
 *   换成同步 SQLite 不会改变调用时序，控制器不用改一个字符。
 * - 每张表既存索引列（用于查询/排序/唯一约束），也存一份完整 JSON（`data` 列）。
 *   索引列负责「查得动」，JSON 列负责「字段不用跟着改表」——
 *   加一个业务字段不需要迁移表结构，normalize 逻辑保持原样。
 * - WAL + busy_timeout：账号运行在 worker 线程里也会读写，多个写入者排队而不是报错。
 *
 * 这个文件只负责连接、建表、事务，不碰业务语义。
 */

const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');
const { ensureDataDir, getDataFile } = require('../config/runtime-paths');
const { importLegacy } = require('./sqlite-import');

/**
 * pkg 打包后原生模块（better-sqlite3 的 .node）无法从虚拟快照加载，必须从磁盘真实路径加载。
 * 打包时通过 tools/copy-native-binding.cjs 把 better_sqlite3.node 放到 exe 同级目录，
 * 这里显式作为 nativeBinding 传给 better-sqlite3。
 */
function resolveNativeBinding(): string | undefined {
    if (!(process as any).pkg) return undefined;
    const candidate = path.join(path.dirname(process.execPath), 'better_sqlite3.node');
    return fs.existsSync(candidate) ? candidate : undefined;
}

const DB_FILE: string = getDataFile('app.db');
/** 表结构版本；以后加表/加列时递增，在 migrate 里按版本补。 */
const SCHEMA_VERSION = 2;

let connection: any = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS plans (
    key        TEXT PRIMARY KEY,
    sort       INTEGER NOT NULL DEFAULT 0,
    enabled    INTEGER NOT NULL DEFAULT 1,
    data       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenants (
    id           TEXT PRIMARY KEY,
    username     TEXT NOT NULL,
    username_lc  TEXT NOT NULL UNIQUE,
    plan         TEXT,
    status       TEXT NOT NULL DEFAULT 'active',
    data         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tenants_plan ON tenants(plan);

CREATE TABLE IF NOT EXISTS orders (
    id          TEXT PRIMARY KEY,
    trade_no    TEXT NOT NULL UNIQUE,
    tenant_id   TEXT NOT NULL DEFAULT '',
    plan        TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'pending',
    amount      INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL,
    paid_at     INTEGER,
    data        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_tenant  ON orders(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status  ON orders(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at DESC);

CREATE TABLE IF NOT EXISTS payment_channels (
    id          TEXT PRIMARY KEY,
    enabled     INTEGER NOT NULL DEFAULT 0,
    updated_at  INTEGER,
    data        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_tokens (
    hash          TEXT PRIMARY KEY,
    role          TEXT NOT NULL,
    username      TEXT NOT NULL DEFAULT '',
    tenant_id     TEXT,
    created_at    INTEGER NOT NULL,
    last_used_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tokens_created ON admin_tokens(created_at DESC);

CREATE TABLE IF NOT EXISTS admins (
    id           TEXT PRIMARY KEY,
    username_lc  TEXT NOT NULL UNIQUE,
    data         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
    id          TEXT PRIMARY KEY,
    tenant_id   TEXT NOT NULL DEFAULT '',
    name        TEXT NOT NULL DEFAULT '',
    updated_at  INTEGER NOT NULL DEFAULT 0,
    data        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_accounts_tenant ON accounts(tenant_id);

CREATE TABLE IF NOT EXISTS account_configs (
    account_id  TEXT PRIMARY KEY,
    data        TEXT NOT NULL
);

/*
 * 激活码：线下售卖 / 分销发卡用。
 *
 * code 存**归一化后**的大写串（不含横线），展示时才插横线；
 * status 走索引列是为了后台按状态筛选不用扫 JSON。
 * used_by_* 只是留痕，真正的归属判定永远看 tenants 表。
 */
CREATE TABLE IF NOT EXISTS activation_codes (
    code        TEXT PRIMARY KEY,
    plan        TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'unused',
    batch_id    TEXT NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL,
    expires_at  INTEGER,
    used_at     INTEGER,
    data        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activation_status ON activation_codes(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activation_batch  ON activation_codes(batch_id);
CREATE INDEX IF NOT EXISTS idx_activation_plan   ON activation_codes(plan);

CREATE TABLE IF NOT EXISTS kv (
    ns     TEXT NOT NULL,
    key    TEXT NOT NULL,
    value  TEXT NOT NULL,
    PRIMARY KEY (ns, key)
);

CREATE TABLE IF NOT EXISTS meta (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
);
`;

function migrate(conn: any): void {
    conn.exec(SCHEMA);
    const current = Number(readMetaWith(conn, 'schema_version')) || 0;
    if (current < SCHEMA_VERSION) writeMetaWith(conn, 'schema_version', String(SCHEMA_VERSION));
}

function readMetaWith(conn: any, key: string): string | null {
    try {
        const row = conn.prepare('SELECT value FROM meta WHERE key = ?').get(key);
        return row ? String(row.value) : null;
    }
    catch {
        return null;
    }
}

function writeMetaWith(conn: any, key: string, value: string): void {
    conn.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(key, String(value));
}

function getDb(): any {
    if (connection) return connection;
    ensureDataDir();
    const nativeBinding = resolveNativeBinding();
    const conn = nativeBinding ? new Database(DB_FILE, { nativeBinding }) : new Database(DB_FILE);
    conn.pragma('journal_mode = WAL');
    // NORMAL 在 WAL 下已经能保证「进程崩溃不丢已提交事务」，只在断电时可能回滚最后几笔，
    // 对本地单机服务是合适的性价比。
    conn.pragma('synchronous = NORMAL');
    conn.pragma('busy_timeout = 5000');
    conn.pragma('foreign_keys = ON');
    migrate(conn);
    // 建表之后、任何业务读取之前，把旧 JSON 数据搬进来（幂等）。
    // 放在这里是因为 store 一旦被 require 就会读数据，晚一步就可能读到空表。
    try {
        const summary: Record<string, number> = importLegacy(conn);
        const imported = Object.entries(summary)
            .filter(([, count]) => count > 0)
            .map(([table, count]) => `${table}=${count}`);
        if (imported.length) console.log(`[数据库] 已从旧 JSON 导入: ${imported.join(', ')}`);
    }
    catch (error: any) {
        console.error('[数据库] 旧 JSON 导入失败，已跳过（原文件未改动）:', error?.message || error);
    }
    connection = conn;
    return connection;
}

/** 事务：抛错自动回滚。嵌套调用会复用外层事务（better-sqlite3 的 savepoint 行为）。 */
function tx<T>(fn: () => T): T {
    const conn = getDb();
    return conn.transaction(fn)();
}

function all(sql: string, params: any = []): any[] {
    return getDb().prepare(sql).all(...(Array.isArray(params) ? params : [params]));
}

function get(sql: string, params: any = []): any {
    return getDb().prepare(sql).get(...(Array.isArray(params) ? params : [params]));
}

function run(sql: string, params: any = []): any {
    return getDb().prepare(sql).run(...(Array.isArray(params) ? params : [params]));
}

function readMeta(key: string): string | null {
    return readMetaWith(getDb(), key);
}

function writeMeta(key: string, value: string): void {
    writeMetaWith(getDb(), key, value);
}

/** 自增序号统一走 meta，避免每次插入都 MAX(id) 扫一遍。 */
function nextSequence(name: string, initial = 1): number {
    return tx(() => {
        const current = Number(readMetaWith(getDb(), `seq:${name}`)) || 0;
        const next = current > 0 ? current : initial;
        writeMetaWith(getDb(), `seq:${name}`, String(next + 1));
        return next;
    });
}

/** 把序号推到至少 value，用于导入存量数据后对齐。 */
function bumpSequence(name: string, value: number): void {
    tx(() => {
        const current = Number(readMetaWith(getDb(), `seq:${name}`)) || 0;
        if (value > current) writeMetaWith(getDb(), `seq:${name}`, String(value));
    });
}

function jsonParse<T>(text: unknown, fallback: T): T {
    try {
        const parsed = JSON.parse(String(text ?? ''));
        return parsed === null || parsed === undefined ? fallback : parsed as T;
    }
    catch {
        return fallback;
    }
}

function closeDb(): void {
    if (!connection) return;
    try {
        connection.close();
    }
    catch {
        // 关闭失败不影响退出流程
    }
    connection = null;
}

module.exports = {
    DB_FILE,
    SCHEMA_VERSION,
    getDb,
    tx,
    all,
    get,
    run,
    readMeta,
    writeMeta,
    nextSequence,
    bumpSequence,
    jsonParse,
    closeDb,
};
