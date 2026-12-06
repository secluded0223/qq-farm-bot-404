#!/usr/bin/env node
/**
 * 租户迁移脚本（一次性，可重复执行）。
 *
 * 做两件事：
 *   1. 创建默认租户（id=1），凭据直接沿用现有管理员账号的密码哈希，
 *      所以迁移后可以用同一个密码登录租户面板，不需要重新设密码。
 *   2. 给 accounts.json 里所有没有 tenantId 的账号补上 "1"。
 *
 * 默认是演练模式，只打印将要发生的改动；加 --apply 才真正写盘，且写前会备份。
 *
 * 用法：
 *   node scripts/migrate-tenant.cjs                  # 演练
 *   node scripts/migrate-tenant.cjs --apply          # 执行
 *   node scripts/migrate-tenant.cjs --apply --name=我的农场 --plan=pro
 *   node scripts/migrate-tenant.cjs --apply --password='新密码abc123'
 *
 * 注意：--password 只在 admin.json 不存在时才有意义；密码哈希参数必须与
 * core/src/models/auth-security.ts 保持一致（PBKDF2-SHA512 / 100000 次 / 64 字节）。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SALT_LENGTH = 32;
const ITERATIONS = 100000;
const KEY_LENGTH = 64;
const DIGEST = 'sha512';
const PLAN_LIMITS = { plus: 3, pro: 5, team: 10 };

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const option = (name, fallback) => {
    const hit = args.find(item => item.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : fallback;
};

const dataDir = process.env.FARM_DATA_DIR
    ? path.resolve(process.env.FARM_DATA_DIR)
    : path.resolve(__dirname, '..', 'data');
const accountsFile = path.join(dataDir, 'accounts.json');
const adminFile = path.join(dataDir, 'admin.json');
const tenantsFile = path.join(dataDir, 'tenants.json');

function readJson(file, fallback) {
    try {
        if (!fs.existsSync(file)) return fallback;
        const raw = fs.readFileSync(file, 'utf8');
        return raw.trim() ? JSON.parse(raw) : fallback;
    }
    catch (error) {
        throw new Error(`读取 ${path.basename(file)} 失败：${error.message}`);
    }
}

function writeJsonAtomic(file, data) {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
}

function hashPassword(password) {
    const salt = crypto.randomBytes(SALT_LENGTH).toString('hex');
    const hash = crypto.pbkdf2Sync(String(password), salt, ITERATIONS, KEY_LENGTH, DIGEST).toString('hex');
    return `${salt}:${hash}`;
}

function fail(message) {
    console.error(`\n[失败] ${message}\n`);
    process.exit(1);
}

const tenantId = String(option('tenant-id', '1'));
const username = String(option('username', 'owner')).trim();
const name = String(option('name', '默认租户')).trim() || '默认租户';
const plan = String(option('plan', 'team')).trim();

if (!PLAN_LIMITS[plan]) fail(`未知套餐 ${plan}，可选：${Object.keys(PLAN_LIMITS).join(' / ')}`);
if (!/^[\w-]{3,32}$/.test(username)) fail('用户名需为 3–32 位字母、数字、下划线或短横线');
// admin 是平台管理员（不限账号），租户占用同名会导致登录时身份无法区分。
if (username.toLowerCase() === 'admin') {
    fail('admin 为平台管理员保留，请用 --username= 指定一个租户用户名（例如 --username=owner）');
}

const admin = readJson(adminFile, null);
const passwordOverride = option('password', '');
if (!admin?.admin?.password && !passwordOverride) {
    fail('未找到 admin.json 里的管理员凭据。请先启动一次服务生成默认管理员，或用 --password= 指定租户密码');
}

const accountsRaw = readJson(accountsFile, { accounts: [], nextId: 1 });
if (!Array.isArray(accountsRaw.accounts)) fail('accounts.json 结构异常：缺少 accounts 数组');

const tenantsRaw = readJson(tenantsFile, null);
const tenants = Array.isArray(tenantsRaw?.tenants) ? tenantsRaw.tenants : [];
let nextId = Number(tenantsRaw?.nextId) || 1;

const existing = tenants.find(item => String(item.id) === tenantId);
const willCreateTenant = !existing;
const pendingAccounts = accountsRaw.accounts.filter(item => !String(item.tenantId || '').trim());

if (willCreateTenant) {
    const duplicate = tenants.find(item => String(item.username || '').toLowerCase() === username.toLowerCase());
    if (duplicate) fail(`租户用户名 ${username} 已被 id=${duplicate.id} 占用，请用 --username= 换一个`);
}

const now = Date.now();
const tenantRecord = {
    id: tenantId,
    name: existing?.name || name,
    username: existing?.username || username,
    passwordHash: existing?.passwordHash
        || (passwordOverride ? hashPassword(passwordOverride) : String(admin.admin.password)),
    plan: existing?.plan || plan,
    status: existing?.status || 'active',
    maxAccounts: existing?.maxAccounts ?? PLAN_LIMITS[plan],
    expiresAt: existing?.expiresAt ?? null,
    graceDays: existing?.graceDays ?? 7,
    // 复用管理员密码哈希时必须强制改密，否则平台管理员和租户长期共用同一个密码。
    mustChangePassword: existing?.mustChangePassword
        ?? (passwordOverride ? undefined : true),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
};

const nextAccounts = accountsRaw.accounts.map(item => (
    String(item.tenantId || '').trim() ? item : { ...item, tenantId }
));

console.log('数据目录:', dataDir);
console.log('租户:', `${tenantRecord.id} · ${tenantRecord.name} · ${tenantRecord.username} · ${tenantRecord.plan}(${tenantRecord.maxAccounts} 个号)`);
console.log('租户记录:', willCreateTenant ? '新建' : '已存在，保持不变');
console.log('账号总数:', accountsRaw.accounts.length, '| 需要补 tenantId:', pendingAccounts.length);
for (const item of pendingAccounts) {
    console.log(`  - ${item.id} ${item.name || item.nick || ''} → tenantId=${tenantId}`);
}

if (!pendingAccounts.length && !willCreateTenant) {
    console.log('\n没有需要迁移的内容。');
    process.exit(0);
}

if (!apply) {
    console.log('\n[演练] 未写入任何文件。确认无误后加 --apply 执行。');
    process.exit(0);
}

fs.mkdirSync(dataDir, { recursive: true });

if (pendingAccounts.length) {
    const backup = `${accountsFile}.bak.${now}`;
    fs.copyFileSync(accountsFile, backup);
    console.log('\n已备份账号文件:', backup);
}

if (willCreateTenant) {
    tenants.push(tenantRecord);
    nextId = Math.max(nextId, Number(tenantId) + 1);
    if (tenantsRaw) {
        writeJsonAtomic(tenantsFile, { ...tenantsRaw, tenants, nextId });
    }
    else {
        writeJsonAtomic(tenantsFile, { tenants, nextId });
    }
}

if (pendingAccounts.length) {
    writeJsonAtomic(accountsFile, { ...accountsRaw, accounts: nextAccounts });
}

console.log('[完成] 租户与账号归属已写入。');
console.log('提示：登录时用户名 admin 走平台后台（账号数不限），其余用户名按租户校验，配额取套餐值。');
