import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { readFileSync } from 'node:fs'

// 牧场动物黑名单的静态契约：后端 persistence/API 与前端入口必须成对存在，
// 避免只改了界面或只改了自动化导致「拉黑了但不生效」。
const read = relative => readFileSync(new URL(relative, import.meta.url), 'utf8')

const configRules = read('../../core/src/config/account-config-rules.ts')
const accountConfig = read('../../core/src/models/store/account-config.ts')
const storeIndex = read('../../core/src/models/store/index.ts')
const commerceRoutes = read('../../core/src/controllers/admin/commerce-routes.ts')
const automationSource = read('../../core/src/services/ranch/automation.ts')
const giantTargetSource = read('../../core/src/services/ranch/giant-book-target.ts')
const labSource = read('../../core/src/services/ranch/lab.ts')
const ranchBlacklistStore = read('../src/stores/ranch-blacklist.ts')
const illustratedPanel = read('../src/components/ranch/RanchIllustratedPanel.vue')

test('牧场动物黑名单按账号存 account-config，默认空并做去重过滤', () => {
  assert.match(configRules, /ranchAnimalBlacklist: \[\]/, '默认黑名单必须为空')
  assert.match(configRules, /ranchAnimalBlacklist: normalizeKnownFriendGids\(rawRanchAnimalBlacklist, \[\]\)/)
  assert.match(configRules, /if \(Array\.isArray\(src\.ranchAnimalBlacklist\)\)[\s\S]{0,120}normalizeKnownFriendGids\(src\.ranchAnimalBlacklist, \[\]\)/)
  assert.match(accountConfig, /function getRanchAnimalBlacklist\(accountId\?: unknown\): number\[\]/)
  assert.match(accountConfig, /function setRanchAnimalBlacklist\(accountId: unknown, list: unknown\[\]\): number\[\]/)
  assert.match(accountConfig, /getRanchAnimalBlacklist,\n\s+setRanchAnimalBlacklist,/)
  assert.match(storeIndex, /getRanchAnimalBlacklist: accountConfig\.getRanchAnimalBlacklist/)
  assert.match(storeIndex, /setRanchAnimalBlacklist: accountConfig\.setRanchAnimalBlacklist/)
})

test('牧场动物黑名单 API：读取/添加/移除/批量/清空与农场作物黑名单同构', () => {
  assert.match(commerceRoutes, /app\.get\('\/api\/ranch-animal-blacklist'/)
  assert.match(commerceRoutes, /app\.post\('\/api\/ranch-animal-blacklist'/)
  assert.match(commerceRoutes, /app\.delete\('\/api\/ranch-animal-blacklist\/:animalId'/)
  assert.match(commerceRoutes, /app\.post\('\/api\/ranch-animal-blacklist\/batch'/)
  assert.match(commerceRoutes, /app\.delete\('\/api\/ranch-animal-blacklist'/)
  // 写操作后广播配置，让正在跑的 worker 立即拿到新名单。
  const section = commerceRoutes.slice(commerceRoutes.indexOf("'/api/ranch-animal-blacklist'"))
  assert.ok((section.match(/broadcastConfig\(accountId\)/g) || []).length >= 3)
})

test('牧场自动化应用黑名单：补栏购买/背包放养/巨大图鉴/实验室培育均跳过', () => {
  assert.match(automationSource, /getRanchAnimalBlacklist/)
  assert.match(automationSource, /function selectAnimal\(goods: any\[\], settings: RanchAutomationConfig, kind: number, blacklist\?: Set<number> \| number\[\] \| null\)/)
  assert.match(automationSource, /!excluded\(good\.animal\.id\)/)
  assert.match(automationSource, /const animalBlacklist = new Set<number>\(currentRanchAnimalBlacklist\(\)\)/)
  assert.match(automationSource, /!animalBlacklist\.has\(Number\(item\.animalId\)\)/)
  assert.match(automationSource, /selectGiantBookTarget\(giantBookEntries, shop\.goods, kind, animalBlacklist\)/)
  assert.match(automationSource, /selectAnimal\(shop\.goods, auto, kind, animalBlacklist\)/)
  assert.match(automationSource, /buildLabAutoPlan\(info\.animals, currentRanchAnimalBlacklist\(\)\)/)
  assert.match(giantTargetSource, /function selectGiantBookTarget\(entries: any\[\], goods: any\[\], kind: number, blacklist\?: Set<number> \| number\[\] \| null\)/)
  assert.match(giantTargetSource, /isAnimalBlacklisted\(blacklist, Number\(entry\.animalId\)\)/)
  assert.match(labSource, /function buildLabAutoPlan\(animals: any\[\], blacklist\?: Set<number> \| number\[\] \| null\)/)
})

test('牧场动物黑名单前端：新 store + 图鉴页管理入口与卡片按钮', () => {
  assert.match(ranchBlacklistStore, /defineStore\('ranch-blacklist'/)
  for (const path of ['/api/ranch-animal-blacklist', '/api/ranch-animal-blacklist/batch', 'ranch-animal-blacklist/${animalId}']) {
    assert.ok(ranchBlacklistStore.includes(path), `store 缺少接口 ${path}`)
  }
  assert.match(ranchBlacklistStore, /addAllToBlacklist/)
  assert.match(ranchBlacklistStore, /clearBlacklist/)
  assert.match(illustratedPanel, /useRanchBlacklistStore/)
  assert.match(illustratedPanel, /动物黑名单/)
  assert.match(illustratedPanel, /加入黑名单/)
  assert.match(illustratedPanel, /移出黑名单/)
  assert.match(illustratedPanel, /全部加入黑名单/)
  assert.match(illustratedPanel, /清空黑名单/)
  // 动物卡片内可直接拉黑/移出，不能只藏在管理页里。
  assert.match(illustratedPanel, /<template #actions>[\s\S]{0,900}toggleAnimalBlacklist\(animal\)/)
  // 和农场作物黑名单一样是页签切换，不是只能进不能出的独立视图。
  assert.match(illustratedPanel, /\{ value: 'blacklist', label: '动物黑名单' \}/)
  assert.match(illustratedPanel, /tab === 'blacklist'/)
  assert.match(illustratedPanel, /@click="tab = row\.value"/)
  assert.doesNotMatch(illustratedPanel, /showBlacklist/)
  // 黑名单页签本身照农场布局：只列已拉黑的动物，可逐行移出，空态有提示。
  assert.match(illustratedPanel, /const blacklistRows = computed\(\(\) =>/)
  assert.match(illustratedPanel, /v-for="row in blacklistRows"/)
  assert.match(illustratedPanel, /暂无黑名单动物/)
  assert.match(illustratedPanel, /@click="toggleAnimalBlacklist\(row\)"/)
})
