export {};

/**
 * 全局配置 + 按账号拆分的配置存储（SQLite）。
 *
 * 全局文档存 kv(ns='global', key='document')，账号配置存 account_configs 表。
 * 原来那套「store.json 内联 → 拆分到 account-configs/*.json」的迁移逻辑
 * 已经由 data 目录一次性导入取代（services/sqlite-import.ts），这里不再保留，
 * 只负责读写。
 *
 * 对外 API 与旧实现完全一致：load / saveGlobal / saveAccount / removeAccount。
 */

const { storageError } = require('../../services/json-db');
const sqlite = require('../../services/sqlite-db');

function assertObject(value: any, file: string): Record<string, any> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw storageError('读取', file, new Error('Expected a JSON object'));
    }
    return value;
}

/** storeFile 只作为错误信息里的可读标签保留。 */
function createConfigStorage(storeFile: string) {
    let globalJson: string | null = null;

    function readGlobal(): Record<string, any> {
        const row = sqlite.get(`SELECT value FROM kv WHERE ns = 'global' AND key = 'document'`);
        if (!row) return {};
        return assertObject(sqlite.jsonParse(row.value, {}), storeFile);
    }

    function readAccounts(): Record<string, any> {
        const configs: Record<string, any> = Object.create(null);
        for (const row of sqlite.all('SELECT account_id, data FROM account_configs')) {
            const id = String(row.account_id);
            const parsed = sqlite.jsonParse(row.data, null);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) configs[id] = parsed;
        }
        return configs;
    }

    function load(): Record<string, any> {
        try {
            const document = readGlobal();
            const { accountConfigs: _legacy, accountConfigStorageVersion: _version, ...rest } = document;
            globalJson = JSON.stringify(rest);
            return { ...rest, accountConfigs: readAccounts() };
        }
        catch (error: any) {
            throw storageError('读取', storeFile, error);
        }
    }

    function saveGlobal(data: Record<string, any>): void {
        const { accountConfigs: _accounts, accountConfigStorageVersion: _version, ...document } = data;
        let json: string;
        try {
            json = JSON.stringify(document);
        }
        catch (error: any) {
            throw storageError('保存', storeFile, error);
        }
        // 内容没变就不写，避免每个账号的定时任务都触发一次写库。
        if (json === globalJson) return;
        try {
            sqlite.run(
                `INSERT INTO kv (ns, key, value) VALUES ('global', 'document', ?)
                 ON CONFLICT(ns, key) DO UPDATE SET value = excluded.value`,
                [json],
            );
        }
        catch (error: any) {
            throw storageError('保存', storeFile, error);
        }
        globalJson = json;
    }

    function saveAccount(id: string, config: any): void {
        const key = String(id || '');
        if (!key || key !== key.trim()) throw new Error('Invalid account ID');
        try {
            assertObject(config, key);
            sqlite.run(
                `INSERT INTO account_configs (account_id, data) VALUES (?, ?)
                 ON CONFLICT(account_id) DO UPDATE SET data = excluded.data`,
                [key, JSON.stringify(config)],
            );
        }
        catch (error: any) {
            throw storageError('保存', key, error);
        }
    }

    function removeAccount(id: string): void {
        const key = String(id || '');
        if (!key) return;
        try {
            sqlite.run('DELETE FROM account_configs WHERE account_id = ?', [key]);
        }
        catch (error: any) {
            throw storageError('保存', key, error);
        }
    }

    return { load, saveGlobal, saveAccount, removeAccount };
}

module.exports = { createConfigStorage };
