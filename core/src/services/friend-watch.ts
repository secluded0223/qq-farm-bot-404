export {};
/**
 * 「近期消失的好友」监测（主进程侧）。
 *
 * 每次成功拿到**完整**好友列表时调用 observeFriendList：把当前 gid 集合与上次快照比对，
 * 上次在、这次不在的好友累积「缺失次数」，连续达到阈值才判定为「疑似删除/离开」。
 * 又出现则自动撤销，降低好友列表偶发不全导致的误报。
 *
 * 数据按账号落到 data/friend-watch-<accountId>.json。
 */
const fs = require('node:fs');
const path = require('node:path');
const { getDataFile } = require('../config/runtime-paths');

/** 连续多少次「不在好友列表」才判定为消失。 */
const MISSING_THRESHOLD: number = 2;

interface SeenEntry { name: string; lastSeenAt: number }
interface MissingEntry { name: string; firstMissingAt: number; missCount: number }
interface WatchData { lastSeen: Record<string, SeenEntry>; missing: Record<string, MissingEntry> }

function filePath(accountId: string): string {
    return getDataFile(`friend-watch-${String(accountId)}.json`);
}

function load(accountId: string): WatchData {
    try {
        const obj = JSON.parse(fs.readFileSync(filePath(accountId), 'utf8'));
        return { lastSeen: obj.lastSeen && typeof obj.lastSeen === 'object' ? obj.lastSeen : {}, missing: obj.missing && typeof obj.missing === 'object' ? obj.missing : {} };
    } catch {
        return { lastSeen: {}, missing: {} };
    }
}

function save(accountId: string, data: WatchData): void {
    try {
        const fp = filePath(accountId);
        fs.mkdirSync(path.dirname(fp), { recursive: true });
        fs.writeFileSync(fp, JSON.stringify(data), 'utf8');
    } catch {
        // 落盘失败不影响主流程
    }
}

function gidOf(item: any): number {
    const g = Number(item?.gid ?? item?.friendGid ?? item?.uin ?? item?.uid);
    return Number.isFinite(g) && g > 0 ? Math.trunc(g) : 0;
}

function nameOf(item: any, gid: number): string {
    const name = String(item?.name || item?.nick || item?.nickname || item?.remark || '').trim();
    return name || `GID:${gid}`;
}

/** 每次拿到完整好友列表时调用；空列表/非数组直接忽略，避免误判「全员消失」。 */
function observeFriendList(accountId: string, list: any[]): void {
    const id = String(accountId || '');
    if (!id || !Array.isArray(list) || list.length === 0) return;
    const now = Date.now();
    const data = load(id);

    const current = new Map<number, string>();
    for (const item of list) {
        const gid = gidOf(item);
        if (!gid) continue;
        current.set(gid, nameOf(item, gid));
    }
    if (current.size === 0) return;

    // 当前存在的好友：刷新 lastSeen，并撤销其「缺失」记录（可能是上次拉取不全的误报）。
    for (const [gid, name] of current) {
        const key = String(gid);
        data.lastSeen[key] = { name, lastSeenAt: now };
        if (data.missing[key]) delete data.missing[key];
    }
    // 上次快照里存在、这次不在的：累积缺失次数。
    for (const key of Object.keys(data.lastSeen)) {
        if (current.has(Number(key))) continue;
        const prev = data.missing[key];
        data.missing[key] = prev
            ? { name: prev.name, firstMissingAt: prev.firstMissingAt, missCount: prev.missCount + 1 }
            : { name: data.lastSeen[key].name, firstMissingAt: now, missCount: 1 };
    }
    save(id, data);
}

interface WatchRow { gid: number; name: string; missCount: number; firstMissingAt: number; lastSeenAt: number }

function getFriendWatch(accountId: string): { removed: WatchRow[], pending: WatchRow[], threshold: number } {
    const data = load(String(accountId || ''));
    const removed: WatchRow[] = [];
    const pending: WatchRow[] = [];
    for (const key of Object.keys(data.missing)) {
        const entry = data.missing[key];
        const row: WatchRow = {
            gid: Number(key),
            name: entry.name,
            missCount: entry.missCount,
            firstMissingAt: entry.firstMissingAt,
            lastSeenAt: (data.lastSeen[key] && data.lastSeen[key].lastSeenAt) || 0,
        };
        if (entry.missCount >= MISSING_THRESHOLD) removed.push(row);
        else pending.push(row);
    }
    removed.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    pending.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    return { removed, pending, threshold: MISSING_THRESHOLD };
}

function clearFriendWatch(accountId: string): void {
    save(String(accountId || ''), { lastSeen: {}, missing: {} });
}

module.exports = { observeFriendList, getFriendWatch, clearFriendWatch, MISSING_THRESHOLD };
