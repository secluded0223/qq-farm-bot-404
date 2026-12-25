import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
// eslint-disable-next-line test/no-import-node-test -- 沿用项目内置测试框架。
import test from 'node:test'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const vue = require('vue')
const { parse, compileScript } = require('vue/compiler-sfc')

function load(source, imports = {}) {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  })
  const module = { exports: {} }
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', outputText)(id => imports[id] || require(id), module, module.exports)
  return module.exports
}
const ranchUtils = load(readFileSync(new URL('../src/utils/ranch.ts', import.meta.url), 'utf8'))
const purchaseUtils = load(readFileSync(new URL('../src/utils/ranch-purchase.ts', import.meta.url), 'utf8'))
const purchase = { itemName: '幼崽', unitPrice: '3', currencyLabel: '金币', balance: '1000', maxCount: 200, remaining: null, canAutoPlace: true }
const makeRequest = () => ({ action: 'buy', input: { goodsId: '7', shopId: 5, count: 1 }, title: '购买幼崽', purchase: { ...purchase } })
async function tick() {
  await Promise.resolve()
  await vue.nextTick()
  await Promise.resolve()
}

function fakeTimers() {
  const originalSet = globalThis.setTimeout
  const originalClear = globalThis.clearTimeout
  let now = 0
  let id = 0
  const timers = new Map()
  globalThis.setTimeout = (fn, delay) => {
    const timerId = ++id
    timers.set(timerId, { fn, at: now + delay })
    return timerId
  }
  globalThis.clearTimeout = timerId => timers.delete(timerId)
  return {
    advance(ms) {
      now += ms
      for (const [timerId, timer] of [...timers]) {
        if (timer.at <= now) {
          timers.delete(timerId)
          timer.fn()
        }
      }
    },
    pending: () => timers.size,
    restore() {
      globalThis.setTimeout = originalSet
      globalThis.clearTimeout = originalClear
    },
  }
}

function mount(request = makeRequest()) {
  const calls = []
  const executions = []
  const events = []
  const cleanups = []
  const store = vue.reactive({
    quoting: false,
    acting: false,
    error: '',
    quote(accountId, action, input) {
      this.quoting = true
      return new Promise((resolve, reject) => calls.push({
        accountId,
        action,
        input,
        resolve: (skipped = false) => {
          this.quoting = false
          resolve({ action, input, quote: { count: input.count, skipped }, token: `token-${calls.length}` })
        },
        reject: () => {
          this.quoting = false
          reject(new Error('模拟取价失败'))
        },
      }))
    },
    async execute(accountId, handle) {
      executions.push({ accountId, handle })
      return { ok: false, error: '模拟执行失败' }
    },
  })
  const props = vue.reactive({ show: true, accountId: 'a', request })
  const source = readFileSync(new URL('../src/components/ranch/RanchQuoteDialog.vue', import.meta.url), 'utf8')
  const { descriptor } = parse(source)
  const compiled = compileScript(descriptor, { id: 'test-dialog' }).content
  const component = load(compiled, {
    'vue': { ...vue, useId: () => 'quantity-test', onBeforeUnmount: fn => cleanups.push(fn) },
    '@/components/ui/BaseButton.vue': {},
    '@/components/ui/BaseSwitch.vue': {},
    '@/composables/useModalFocus': { useModalFocus() {} },
    '@/stores/ranch': { useRanchStore: () => store },
    '@/utils/ranch': { describeQuote: q => ({ skipped: q?.skipped === true, summary: '', detail: [] }), formatQuantity: String, itemLine: String },
    '@/utils/ranch-purchase': purchaseUtils,
  }).default
  const scope = vue.effectScope()
  const api = scope.run(() => component.setup(props, { expose() {}, emit: (...args) => events.push(args) }))
  return {
    api,
    props,
    store,
    calls,
    executions,
    events,
    dispose: () => {
      cleanups.forEach(fn => fn())
      scope.stop()
    },
  }
}

function setupPanel(name, props) {
  const events = []
  const source = readFileSync(new URL(`../src/components/ranch/${name}.vue`, import.meta.url), 'utf8')
  const { descriptor } = parse(source)
  const component = load(compileScript(descriptor, { id: name }).content, {
    '@/components/shop/GoodsCardShell.vue': {},
    '@/components/ui/BaseButton.vue': {},
    '@/utils/ranch': ranchUtils,
    '@/utils/ranch-purchase': purchaseUtils,
  }).default
  const api = component.setup(props, { expose() {}, emit: (...args) => events.push(args) })
  return { api, events, source }
}

test('购买上限保留原限制、剩余库存及大整数余额，不附加99上限', () => {
  const { purchaseMaxCount, purchaseQuantity, purchaseTotal } = purchaseUtils
  assert.equal(purchaseMaxCount(purchase), 200)
  assert.equal(purchaseMaxCount({ ...purchase, remaining: 120 }), 120)
  assert.equal(purchaseMaxCount({ ...purchase, balance: '8' }), 2)
  assert.equal(purchaseMaxCount({ ...purchase, remaining: 0 }), 0)
  assert.equal(purchaseMaxCount({ ...purchase, maxCount: 0 }), 0)
  assert.equal(purchaseMaxCount({ ...purchase, balance: null }), 0)
  assert.equal(purchaseMaxCount({ ...purchase, unitPrice: '0', balance: '0' }), 200)
  assert.equal(purchaseMaxCount({ ...purchase, unitPrice: '0', balance: null }), 0)
  assert.equal(purchaseMaxCount({ ...purchase, unitPrice: '9007199254740993', balance: '18014398509481985' }), 1)
  assert.equal(purchaseTotal('9007199254740993', 3), '27021597764222979')
  for (const value of ['', '0', '-1', '1.5', '1e2', '201', '9007199254740993'])
    assert.equal(purchaseQuantity(value, 200), null)
  assert.equal(purchaseQuantity('120', 200), 120)
})

test('数量本地即时变化，连续调整仅在防抖后报价最新参数', async () => {
  const clock = fakeTimers()
  const m = mount()
  assert.equal(m.calls.length, 1)
  m.api.setQuantity(3)
  assert.equal(m.api.quantity.value, 3)
  assert.equal(m.api.count.value, 3)
  assert.equal(m.api.handle.value, null)
  assert.equal(m.api.canConfirm.value, false)
  m.api.setQuantity(2)
  m.calls[0].resolve()
  await tick()
  assert.equal(m.calls.length, 1)
  clock.advance(299)
  assert.equal(m.calls.length, 1)
  clock.advance(1)
  assert.equal(m.calls.length, 2)
  assert.equal(m.calls[1].input.count, 2)
  await m.api.confirm()
  assert.equal(m.executions.length, 0)
  m.calls[1].resolve()
  await tick()
  assert.equal(m.api.canConfirm.value, true)
  m.api.setAutoPlace(true)
  assert.equal(m.api.handle.value, null)
  clock.advance(300)
  assert.deepEqual(m.calls[2].input, { goodsId: '7', shopId: 5, count: 2, autoPlace: true })
  m.calls[2].resolve()
  await tick()
  assert.equal(m.executions.length, 0)
  await m.api.confirm()
  assert.equal(m.executions.length, 1)
  assert.equal(m.executions[0].handle.input.autoPlace, true)
  assert.equal(m.api.handle.value, null)
  await m.api.confirm()
  assert.equal(m.executions.length, 1)
  m.api.loadQuote()
  assert.equal(m.calls.length, 4)
  m.calls[3].resolve()
  await tick()
  assert.equal(m.api.canConfirm.value, true)
  m.dispose()
  clock.restore()
})

test('切账号和更换请求取消定时任务，取价串行并忽略旧响应', async () => {
  const clock = fakeTimers()
  const m = mount()
  m.api.setQuantity(4)
  assert.equal(clock.pending(), 1)
  m.props.accountId = 'b'
  m.props.request = makeRequest()
  assert.equal(clock.pending(), 0)
  assert.equal(m.calls.length, 1)
  m.calls[0].resolve()
  await tick()
  assert.equal(m.api.handle.value, null)
  assert.equal(m.calls.length, 2)
  assert.equal(m.calls[1].accountId, 'b')
  m.api.setQuantity(3)
  assert.equal(m.calls.length, 2)
  clock.advance(300)
  assert.equal(m.calls.length, 2)
  m.calls[1].resolve()
  await tick()
  assert.equal(m.calls.length, 3)
  assert.equal(m.calls[2].input.count, 3)
  m.calls[2].resolve()
  await tick()
  assert.equal(m.api.canConfirm.value, true)
  m.api.setQuantity(5)
  m.props.show = false
  assert.equal(clock.pending(), 0)
  assert.equal(m.api.handle.value, null)
  clock.advance(300)
  assert.equal(m.calls.length, 3)
  m.props.show = true
  m.dispose()
  assert.equal(clock.pending(), 0)
  clock.advance(300)
  assert.equal(m.calls.length, 4)
  clock.restore()
})

test('取价期间可以编辑且旧响应不回填，新响应前不可确认，执行不自动触发', async () => {
  const clock = fakeTimers()
  const m = mount()
  m.api.setQuantity(2)
  clock.advance(300)
  assert.equal(m.calls.length, 1)
  assert.equal(m.api.canConfirm.value, false)
  m.api.setQuantity(3)
  assert.equal(m.api.quantity.value, 3)
  clock.advance(300)
  assert.equal(m.calls.length, 1)
  m.calls[0].resolve()
  await tick()
  assert.equal(m.calls.length, 2)
  assert.equal(m.calls[1].input.count, 3)
  assert.equal(m.api.handle.value, null)
  assert.equal(m.api.canConfirm.value, false)
  assert.equal(m.executions.length, 0)
  m.calls[1].resolve()
  await tick()
  assert.equal(m.api.canConfirm.value, true)
  m.dispose()
  clock.restore()
})

test('报价模板保持固定展示节点且取价时不切换整块loading', () => {
  const source = readFileSync(new URL('../src/components/ranch/RanchQuoteDialog.vue', import.meta.url), 'utf8')
  const template = source.slice(source.indexOf('<template>'), source.indexOf('</template>'))
  assert.match(template, /v-show="displayedHandle && !purchase"/)
  assert.doesNotMatch(template, /purchase\.itemName \}\} ×\{\{ count/)
  assert.match(template, /合计 \$\{totalCost === null/)
  assert.match(template, /v-show="quoteError"/)
  assert.doesNotMatch(template, /v-if="quoteBusy \|\| ranchStore\.quoting"/)
  assert.match(template, /:loading="executingNow"/)
})

test('无库存或余额未知不取价，非法数量不可确认，取价失败可重试', async () => {
  for (const override of [{ balance: null }, { remaining: 0 }]) {
    const r = makeRequest()
    Object.assign(r.purchase, override)
    const m = mount(r)
    assert.equal(m.calls.length, 0)
    assert.equal(m.api.canConfirm.value, false)
    m.dispose()
  }
  const m = mount()
  m.calls[0].reject()
  await tick()
  assert.equal(m.api.handle.value, null)
  assert.match(m.api.quoteError.value, /模拟取价失败/)
  m.api.setQuantity('1.5')
  assert.equal(m.calls.length, 1)
  const clock = fakeTimers()
  m.api.setQuantity('120')
  assert.equal(m.calls.length, 1)
  clock.advance(300)
  assert.equal(m.calls[1].input.count, 120)
  m.calls[1].resolve()
  await tick()
  assert.equal(m.api.canConfirm.value, true)
  clock.restore()
  m.dispose()
})

test('免费商城无price及余额也能领取，保留目录动作、原始标识和单次限额', async () => {
  const reward = { id: '7003', name: '普通罐头', count: '2', image: '' }
  const raw = { id: '9007199254740993', name: '免费礼包', free: true, available: true, maxCount: 999, remaining: 150, rewards: [reward, { ...reward, id: '1006', name: '沙漏' }] }
  const state = ranchUtils.mapRanchState({ canShop: { slotType: 7, goods: [raw] }, mall: { slotType: 6, goods: [raw] } })
  const p = setupPanel('RanchCansPanel', { state })
  const good = p.api.goods.value[0]
  assert.equal(p.api.canBuy(good), true)
  assert.equal(good.rewards.length, 2)
  p.api.requestBuy(good)
  const request = p.events[0][1]
  assert.equal(request.action, 'buyMall')
  assert.deepEqual(request.input, { goodsId: raw.id, count: 1, slotType: 6 })
  assert.equal(purchaseUtils.purchaseMaxCount(request.purchase), 150)
  assert.equal(purchaseUtils.purchaseMaxCount({ ...request.purchase, remaining: null }), 999)
  const clock = fakeTimers()
  const m = mount(request)
  assert.equal(m.api.purchaseVerb.value, '领取')
  assert.equal(m.api.totalCost.value, '0')
  m.api.setQuantity(150)
  m.calls[0].resolve()
  await tick()
  clock.advance(299)
  assert.equal(m.calls.length, 1)
  clock.advance(1)
  assert.deepEqual(m.calls[1].input, { ...request.input, count: 150 })
  m.calls[1].resolve()
  await tick()
  assert.equal(m.executions.length, 0)
  await m.api.confirm()
  assert.equal(m.executions.length, 1)
  assert.equal(m.executions[0].handle.action, request.action)
  m.dispose()
  clock.restore()
  for (const override of [{ available: false }, { remaining: 0 }])
    assert.equal(p.api.canBuy({ ...good, ...override }), false)
})

test('商城付费未知或不足余额不请求，已用尽限购不可操作', () => {
  const p = setupPanel('RanchCansPanel', { state: null })
  const good = { id: '7', name: '礼包', slotType: 6, free: false, price: { count: '3', name: '金币' }, balance: '8', maxCount: 999, remaining: 10, available: true }
  assert.equal(purchaseUtils.purchaseMaxCount(p.api.purchaseOf(good)), 2)
  for (const override of [{ balance: null }, { balance: '2' }, { remaining: 0 }, { available: false }]) {
    const blocked = { ...good, ...override }
    assert.equal(p.api.canBuy(blocked), false)
    p.api.requestBuy(blocked)
    const m = mount({ action: 'buyMall', input: { goodsId: '7', slotType: 6, count: 1 }, title: '购买礼包', purchase: p.api.purchaseOf(blocked) })
    if (override.available !== false)
      assert.equal(m.calls.length, 0)
    m.dispose()
  }
  assert.equal(p.events.length, 0)
})

test('市场分组及未归架兑换保留单次奖励和成本，BigInt数量及总额精确', async () => {
  const raw = { id: '9007199254740993', shelfId: 2, slot: 4, reward: { id: '7003', name: '罐头', count: '5' }, price: { id: '1', name: '松果', count: '9007199254740993', balance: '27021597764222979' }, remaining: null, available: true }
  const state = ranchUtils.mapRanchState({ market: { opened: true, present: true, periodDay: '2', roundIndex: '3', shelves: [{ id: 2, sort: 2 }, { id: 1, sort: 1 }], goods: [raw, { ...raw, id: '8', shelfId: 1 }, { ...raw, id: '9', shelfId: 99 }] } })
  const p = setupPanel('RanchMarketPanel', { state })
  assert.deepEqual(p.api.displayGroups.value.map(g => g.id), ['1', '2', 'orphan'])
  for (const group of p.api.displayGroups.value) {
    const good = group.goods[0]
    p.api.requestExchange(good)
    const request = p.events.at(-1)[1]
    assert.deepEqual(request.input, { goodsId: good.id, count: 1 })
    assert.equal(request.action, 'exchange')
    assert.equal(good.reward.count, '5')
    assert.equal(purchaseUtils.purchaseMaxCount(request.purchase), 3)
    assert.equal(purchaseUtils.purchaseMaxCount({ ...request.purchase, remaining: 2 }), 2)
    const clock = fakeTimers()
    const m = mount(request)
    assert.equal(m.api.purchaseVerb.value, '兑换')
    m.api.setQuantity(3)
    assert.equal(m.api.totalCost.value, '27021597764222979')
    m.calls[0].resolve()
    await tick()
    clock.advance(300)
    assert.deepEqual(m.calls[1].input, { goodsId: good.id, count: 3 })
    m.calls[1].resolve()
    await tick()
    assert.equal(m.executions.length, 0)
    await m.api.confirm()
    assert.equal(m.executions[0].handle.action, 'exchange')
    m.dispose()
    clock.restore()
    for (const override of [{ balance: null }, { balance: '0' }, { remaining: 0 }, { available: false }]) {
      assert.equal(p.api.canExchange({ ...good, ...override }), false)
      const previous = p.events.length
      p.api.requestExchange({ ...good, ...override })
      assert.equal(p.events.length, previous)
    }
  }
})

test('商城及市场复用156px共享卡片，数量只在原报价弹窗内', () => {
  for (const name of ['RanchCansPanel', 'RanchMarketPanel']) {
    const source = readFileSync(new URL(`../src/components/ranch/${name}.vue`, import.meta.url), 'utf8')
    assert.match(source, /<GoodsCardShell/)
    assert.match(source, /minmax\(156px,1fr\)/)
    assert.doesNotMatch(source, /BaseInput|counts\[|RanchQuoteDialog/)
  }
  const cans = readFileSync(new URL('../src/components/ranch/RanchCansPanel.vue', import.meta.url), 'utf8')
  assert.match(cans, /v-for="\(reward, index\) in good\.rewards"/)
  assert.doesNotMatch(cans, /罐头商城 [67]/)
  assert.doesNotMatch(cans, /SLOT_TABS|class="segmented"|emit\('slotType'/)
})

test('礼包商城合并礼包与特惠为一页，礼包在前特惠在后并各自带上 slotType', () => {
  const reward = { id: '7003', name: '普通罐头', count: '2', image: '' }
  const base = { free: false, price: { id: 1007, count: '3', balance: '99' }, maxCount: 999, remaining: 5, available: true }
  const state = ranchUtils.mapRanchState({
    mall: {
      slotType: 6,
      goods: [
        { ...base, id: '61', slotType: 6, name: '礼包罐头', rewards: [reward] },
        { ...base, id: '71', slotType: 7, name: '特惠罐头', rewards: [reward] },
      ],
    },
  })
  const p = setupPanel('RanchCansPanel', { state })
  assert.deepEqual(p.api.goods.value.map(g => [g.id, g.slotType]), [['61', 6], ['71', 7]])
  p.api.requestBuy(p.api.goods.value[1])
  assert.deepEqual(p.events[0][1].input, { goodsId: '71', count: 1, slotType: 7 })
  p.api.requestBuy(p.api.goods.value[0])
  assert.deepEqual(p.events[1][1].input, { goodsId: '61', count: 1, slotType: 6 })
})

test('牧场商店合并为单页，牧草商品排在幼崽前面', () => {
  const state = ranchUtils.mapRanchState({
    shop: {
      shopId: 5,
      goods: [
        { id: '11', shopId: 5, reward: { id: '101', name: '鸡', count: '1' }, price: { id: 1007, count: '100', balance: '1000' }, available: true, maxCount: 1, remaining: null, requiredLevel: 5 },
        { id: '12', shopId: 6, reward: { id: '7001', name: '牧草', count: '10' }, price: { id: 1007, count: '20', balance: '1000' }, available: true, maxCount: 10, remaining: null, requiredLevel: 10 },
        { id: '13', shopId: 5, reward: { id: '102', name: '鸭', count: '1' }, price: { id: 1007, count: '200', balance: '1000' }, available: true, maxCount: 1, remaining: null, requiredLevel: 2 },
      ],
    },
  })
  assert.deepEqual(state.shop.goods.map(g => g.shopId), [5, 6, 5])
  const p = setupPanel('RanchShopPanel', { state, ascending: true })
  assert.deepEqual(p.api.goods.value.map(g => g.id), ['12', '13', '11'])
  p.api.requestBuy(p.api.goods.value[0])
  assert.equal(p.events[0][1].input.shopId, 6)
  p.api.requestBuy(p.api.goods.value[1])
  assert.equal(p.events[1][1].input.shopId, 5)
  assert.doesNotMatch(p.source, /SHOP_TABS|label: '牧草商店'|label: '幼崽商店'|class="segmented"/)
  assert.doesNotMatch(p.source, /emit\('shopId'/)
})

test('礼包商城合并为单一入口，不再保留重复的罐头商城页签', () => {
  const shop = readFileSync(new URL('../src/views/Shop.vue', import.meta.url), 'utf8')
  assert.match(shop, /const RANCH_SHOP_VIEWS = \(\['shop', 'mall', 'market'\] as const\)/)
  assert.doesNotMatch(shop, /activeView === 'cans'/)
  assert.doesNotMatch(shop, /catalog="mall"/)
  const panel = readFileSync(new URL('../src/components/ranch/RanchCansPanel.vue', import.meta.url), 'utf8')
  assert.match(panel, /action: 'buyMall'/)
  assert.doesNotMatch(panel, /catalog\?: 'cans' \| 'mall'/)
})

test('其他动作保留原输入，skipped不执行交易', async () => {
  const m = mount({ action: 'upgrade', title: '升级', input: { facilityId: '9' } })
  assert.deepEqual(m.calls[0].input, { facilityId: '9' })
  m.calls[0].resolve(true)
  await tick()
  await m.api.confirm()
  assert.equal(m.executions.length, 0)
  assert.ok(m.events.some(([type]) => type === 'done'))
  assert.ok(m.events.some(([type]) => type === 'close'))
  m.dispose()
})

test('农场和牧场共享卡片外壳，保留农场禁用规则与牧场排序', () => {
  const read = name => readFileSync(new URL(`../src/components/${name}`, import.meta.url), 'utf8')
  const seed = read('shop/SeedGoodsCard.vue')
  const ranch = read('ranch/RanchShopPanel.vue')
  assert.match(seed, /<GoodsCardShell/)
  assert.match(ranch, /<GoodsCardShell/)
  assert.match(seed, /!item.id \|\| !item.unlocked \|\| item.isSoldOut \|\| currentLevel < item.requiredLevel \|\| !canAfford/)
  assert.match(ranch, /minmax\(156px,1fr\)/)
  assert.match(ranch, /props.ascending \? a.requiredLevel - b.requiredLevel : b.requiredLevel - a.requiredLevel/)
  assert.doesNotMatch(ranch, /BaseInput|BaseSwitch|unitTotal|counts\[/)
})
