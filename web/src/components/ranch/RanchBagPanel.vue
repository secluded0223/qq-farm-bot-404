<script setup lang="ts">
import type { RanchDirectRequest, RanchRequest, RanchState } from '@/utils/ranch'
import { computed, ref, watch } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import { formatQuantity, PEN_TYPE, sortFacilities } from '@/utils/ranch'

const props = defineProps<{ state: RanchState | null }>()

const emit = defineEmits<{ request: [payload: RanchRequest], direct: [payload: RanchDirectRequest] }>()

/** 幼崽按适用设施分成窝、棚两类，窝在前，避免混在一个「幼崽」里分不清能放哪。 */
type BagFilter = 'all' | 'coop' | 'shed' | 'can' | 'product'

const FILTERS: Array<{ value: BagFilter, label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'coop', label: '窝幼崽' },
  { value: 'shed', label: '棚幼崽' },
  { value: 'can', label: '罐头' },
  { value: 'product', label: '可出售产物' },
]

/** 排序权重：产物在前，其次窝幼崽、棚幼崽，最后罐头；同组内再按等级、编号稳定排列。 */
const RANK: Record<BagFilter, number> = { product: 0, coop: 1, shed: 2, can: 3, all: 4 }

const filter = ref<BagFilter>('all')
const counts = ref<Record<string, string | number>>({})
const ranchTargets = ref<Record<string, string | number>>({})

const items = computed(() => props.state?.bag || [])
/**
 * 一键出售只针对产物（type 106/107）。后端 canSell 是「有有效报价」的通用判定，
 * 幼崽与罐头同样可能有报价，直接用 canSell 会把它们一起卖掉。
 */
const PRODUCT_TYPES = [106, 107]
// 锁定批次数不进「一键出售」的份数：服务端本来就会跳过它们，界面上报多了会让人以为能卖。
const sellable = computed(() => items.value.filter(item => item.canSell && !item.locked && PRODUCT_TYPES.includes(Number(item.type))))
const ranches = computed(() => sortFacilities((props.state?.facilities || []).filter(facility => facility.isRanch)))
const ranchOptions = computed(() => ranches.value.map(facility => ({
  value: facility.id,
  // 全角空格是排版用的宽间隔，写成转义避免触发 no-irregular-whitespace。
  label: `${facility.name} Lv.${facility.level}\u3000${facility.summary.animalText}`,
})))

/** 分类只看后端下发的功能位（can / animalId / canSell），不按物品 type 数字猜语义。 */
function kindOf(item: any): BagFilter {
  if (item.animalId !== null)
    return item.husbandryType === '棚' ? 'shed' : 'coop'
  if (item.can)
    return 'can'
  if (item.canSell)
    return 'product'
  return 'all'
}

/** 服务器返回的背包顺序不固定：按分类排列，同组内幼崽高等级在前，刷新后位置不变。 */
const sorted = computed(() => [...items.value].sort((a: any, b: any) => RANK[kindOf(a)] - RANK[kindOf(b)]
  || (Number(b.animalId) || 0) - (Number(a.animalId) || 0)
  || Number(a.itemId) - Number(b.itemId)
  || String(a.uid).localeCompare(String(b.uid))))

function matches(item: any) {
  return filter.value === 'all' || kindOf(item) === filter.value
}

const visible = computed(() => sorted.value.filter(matches))

function countOf(item: any) {
  const stock = Number(item.count)
  const raw = Number(counts.value[item.uid])
  const max = Number.isFinite(stock) && stock > 0 ? stock : 1
  if (!Number.isFinite(raw) || raw <= 0)
    return Math.min(1, max)
  return Math.min(raw, max)
}

function requestUseCan(item: any) {
  const count = countOf(item)
  // 罐头入桶是直投动作，点即执行，不再走第二层报价确认。
  emit('direct', {
    action: 'useCan',
    input: { uid: item.uid, count },
    title: `添加罐头：${item.name} ×${count}`,
  })
}

function requestUseItem(item: any) {
  const count = countOf(item)
  emit('request', {
    action: 'useItem',
    input: { uid: item.uid, count },
    title: `使用${item.name} ×${count}`,
    note: '使用后道具会按服务端规则消耗，获得的奖励进入牧场背包。',
  })
}

function requestSell(item: any) {
  const count = countOf(item)
  emit('request', {
    action: 'sell',
    input: { uid: item.uid, count },
    title: `出售${item.name} ×${count}`,
  })
}

function requestSellAll() {
  emit('request', {
    action: 'sell',
    input: { all: true },
    title: `一键出售全部产物（${sellable.value.length} 批）`,
    note: '服务端按当前背包重新筛选可出售产物，已锁定或有出售条件的批次不会被卖出。',
  })
}

/**
 * 道具锁定。
 *
 * 后端只对「已锁定」或保护类型（106/107）的物品放行，判定结果通过 lockable 下发，
 * 页面不自己按 type 数字猜。批量模式只在当前分类内选，切分类要清空选择，
 * 否则会把看不见的批次一起提交。
 */
const batchLockMode = ref(false)
const selectedUids = ref<string[]>([])

const hasLockable = computed(() => items.value.some((item: any) => item.lockable === true))
const selectedLockables = computed(() => visible.value.filter((item: any) => item.lockable === true && selectedUids.value.includes(item.uid)))

function toggleBatchLockMode() {
  batchLockMode.value = !batchLockMode.value
  selectedUids.value = []
}

function requestLock(item: any) {
  emit('request', {
    action: 'setItemLock',
    input: { uid: item.uid, locked: !item.locked },
    title: `${item.locked ? '解锁' : '上锁'}：${item.name}`,
    note: item.locked ? undefined : '上锁后这批物品不会被一键出售带走，需要时可以再解锁。',
  })
}

function submitBatchLock(locked: boolean) {
  const itemUids = selectedLockables.value.filter((item: any) => item.locked !== locked).map((item: any) => item.uid)
  if (!itemUids.length)
    return
  emit('request', {
    action: 'setItemLock',
    input: { itemUids, locked },
    title: `${locked ? '批量上锁' : '批量解锁'} ${itemUids.length} 批物品`,
  })
}

watch(filter, () => {
  selectedUids.value = []
})

/**
 * 同一批物品可以同时有多个动作：幼崽既能放养也能卖，罐头既能入桶也能卖。
 * 之前按分类只给一个动作，导致背包里的幼崽与罐头根本卖不掉。
 */
type BagActionKey = 'useCan' | 'useItem' | 'place' | 'sell'

function actionsFor(item: any): Array<{ key: BagActionKey, label: string, primary: boolean }> {
  if (item.locked || Number(item.count) <= 0)
    return []
  const actions: Array<{ key: BagActionKey, label: string, primary: boolean }> = []
  if (item.can)
    actions.push({ key: 'useCan', label: '加入罐头桶', primary: true })
  else if (item.animalId)
    actions.push({ key: 'place', label: '放养', primary: true })
  else if (item.canUse)
    actions.push({ key: 'useItem', label: '使用', primary: true })
  if (item.canSell)
    actions.push({ key: 'sell', label: '出售', primary: actions.length === 0 })
  return actions
}

function onAction(item: any, key: BagActionKey) {
  if (key === 'place')
    requestPlace(item)
  else if (key === 'useCan')
    requestUseCan(item)
  else if (key === 'useItem')
    requestUseItem(item)
  else
    requestSell(item)
}

/** 放养只能选对应设施：窝幼崽只列窝、棚幼崽只列棚；未知类型才放开全部栏舍。 */
const activeTargets = computed(() => {
  const result: Record<string, Array<{ label: string, value: any }>> = {}
  for (const item of items.value) {
    const type = item.husbandryType ? PEN_TYPE[item.husbandryType] : undefined
    result[item.uid] = type === undefined
      ? ranchOptions.value
      : ranchOptions.value.filter((option: any) => {
          const facility = ranches.value.find(entry => entry.id === option.value)
          return Number(facility?.moduleType) === type
        })
  }
  return result
})

function targetOptions(item: any) {
  return activeTargets.value[item.uid] || []
}

function requestPlace(item: any) {
  const count = countOf(item)
  const destination = ranchTargets.value[item.uid] || targetOptions(item)[0]?.value || ''
  emit('request', {
    action: 'place',
    input: { ranchId: destination, itemId: item.id, count },
    title: `放养${item.name} ×${count}`,
    note: `幼崽只能放进${item.husbandryType || '对应栏舍'}，栏舍空位不足时服务端会拒绝本次放养。`,
  })
}

/** 一条物品可能有多个报价，全部拼出来；后端已保证多货币报价要么全有效要么整批作废。 */
function unitPrice(item: any) {
  return item.sellPrices.map((price: any) => `${price.name} ×${formatQuantity(price.count)}`).join(' + ')
}

/** 卡片只留一个「操作」按钮，具体数量/栏舍/动作放弹窗里选，卡片更矮更整齐。 */
const activeItem = ref<any>(null)
function openItem(item: any) {
  if (!actionsFor(item).length)
    return
  if (counts.value[item.uid] === undefined)
    counts.value[item.uid] = 1
  if (item.animalId && !ranchTargets.value[item.uid]) {
    const first = targetOptions(item)[0]
    if (first)
      ranchTargets.value[item.uid] = first.value
  }
  activeItem.value = item
}
function closeItemDialog() {
  activeItem.value = null
}
function onDialogAction(key: BagActionKey) {
  const item = activeItem.value
  if (!item)
    return
  onAction(item, key)
  closeItemDialog()
}
/** 一键填入最大可用数量，省去手动输入。 */
function fillMaxCount() {
  const item = activeItem.value
  if (!item)
    return
  const max = Number(item.count)
  counts.value[item.uid] = Number.isFinite(max) && max > 0 ? max : 1
}
</script>

<template>
  <div class="space-y-3">
    <div v-if="!state?.bag" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
      后端本次未下发牧场背包段落，请点击刷新重新读取。
    </div>

    <template v-else>
      <div class="flex flex-wrap items-center gap-2">
        <div class="segmented">
          <button
            v-for="row in FILTERS"
            :key="row.value"
            class="segmented-item"
            :class="{ 'is-active': filter === row.value }"
            :aria-pressed="filter === row.value"
            @click="filter = row.value"
          >
            {{ row.label }}
            <span class="ml-1 text-xs opacity-70">({{ row.value === 'all' ? items.length : items.filter(item => kindOf(item) === row.value).length }})</span>
          </button>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <BaseButton v-if="hasLockable" :variant="batchLockMode ? 'primary' : 'secondary'" size="sm" :aria-pressed="batchLockMode" @click="toggleBatchLockMode">
            {{ batchLockMode ? '退出锁定' : '锁定管理' }}
          </BaseButton>
          <BaseButton v-if="!batchLockMode" variant="primary" size="sm" :disabled="!sellable.length" @click="requestSellAll">
            一键出售产物
          </BaseButton>
          <span class="ml-auto text-sm text-gray-500">共 {{ items.length }} 批物品</span>
        </div>
      </div>

      <div v-if="batchLockMode" class="flex flex-wrap items-center gap-2 rounded-lg bg-gray-50 px-3 py-2 dark:bg-gray-900/40">
        <span class="text-xs text-gray-600 dark:text-gray-300">已选 {{ selectedLockables.length }} 批</span>
        <BaseButton variant="secondary" size="sm" :disabled="!selectedLockables.some((item: any) => !item.locked)" @click="submitBatchLock(true)">
          批量上锁
        </BaseButton>
        <BaseButton variant="secondary" size="sm" :disabled="!selectedLockables.some((item: any) => item.locked)" @click="submitBatchLock(false)">
          批量解锁
        </BaseButton>
      </div>

      <div v-if="!items.length" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
        牧场背包是空的。
      </div>
      <div v-else-if="!visible.length" class="border border-gray-200 rounded-lg border-dashed px-6 py-8 text-center text-sm text-gray-500 dark:border-gray-700">
        该分类下暂无物品。
      </div>

      <div class="grid grid-cols-1 gap-3 2xl:grid-cols-4 sm:grid-cols-2 xl:grid-cols-3">
        <div
          v-for="item in visible"
          :key="item.uid"
          class="group relative min-w-0 flex flex-col items-center border border-gray-200 rounded-lg bg-white p-3 text-center transition-colors dark:border-gray-700 hover:border-gray-300 dark:bg-gray-800 dark:hover:border-gray-600"
          :class="{
            'ring-1 ring-amber-500 dark:ring-amber-400': batchLockMode && selectedUids.includes(item.uid),
            'opacity-50': batchLockMode && !item.lockable,
          }"
        >
          <button
            v-if="item.lockable && !batchLockMode"
            type="button"
            class="absolute right-1.5 top-1.5 h-6 w-6 inline-flex items-center justify-center rounded-md text-gray-300 transition hover:bg-gray-100 hover:text-gray-500 dark:hover:bg-gray-700"
            :class="item.locked ? 'text-amber-500 dark:text-amber-300' : ''"
            :aria-label="`${item.locked ? '解锁' : '上锁'}${item.name}`"
            :title="item.locked ? '已锁定，点击解锁' : '锁定此批物品'"
            @click="requestLock(item)"
          >
            <span class="text-[13px]" :class="item.locked ? 'i-carbon-locked' : 'i-carbon-unlocked'" />
          </button>

          <div class="mb-2 mt-1 h-16 w-16 flex items-center justify-center rounded-lg bg-gray-50 ring-1 ring-gray-100 dark:bg-gray-700/40 dark:ring-gray-700">
            <img v-if="item.image" :src="item.image" :alt="item.name" class="h-full w-full object-contain p-1.5" loading="lazy">
            <div v-else class="i-carbon-package text-2xl text-gray-300" />
          </div>
          <div class="w-full truncate text-[13px] text-gray-800 font-medium leading-snug dark:text-gray-100" :title="item.name">
            {{ item.name }}
          </div>
          <div class="mt-0.5 text-[13px] text-gray-600 font-semibold tabular-nums dark:text-gray-300">
            ×{{ formatQuantity(item.count) }}
          </div>
          <div class="mt-1.5 min-h-[18px] flex flex-wrap items-center justify-center gap-1 text-[10px] leading-none">
            <span
              v-if="item.husbandryType"
              class="rounded px-1.5 py-0.5"
              :class="item.husbandryType === '棚'
                ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300'
                : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'"
            >{{ item.husbandryType }}幼崽</span>
            <span v-if="item.giantCub" class="rounded bg-purple-50 px-1.5 py-0.5 text-purple-600 dark:bg-purple-950/40 dark:text-purple-300">巨大幼崽</span>
            <span v-if="!actionsFor(item).length" class="rounded bg-gray-50 px-1.5 py-0.5 text-gray-500 dark:bg-gray-900/40">无牧场操作</span>
            <span v-if="item.canSell && !PRODUCT_TYPES.includes(Number(item.type))" class="rounded bg-sky-50 px-1.5 py-0.5 text-sky-600 dark:bg-sky-950/40 dark:text-sky-300">可单卖</span>
            <span v-if="item.locked" class="rounded bg-gray-100 px-1.5 py-0.5 text-gray-500 dark:bg-gray-900/40">已锁定</span>
          </div>
          <div class="mt-1 min-h-[16px] w-full truncate text-[11px] text-gray-400" :title="item.sellPrices.length ? `单价 ${unitPrice(item)}` : ''">
            <template v-if="item.sellPrices.length">
              单价 {{ unitPrice(item) }}
            </template>
          </div>

          <div class="mt-auto w-full pt-2.5">
            <label v-if="batchLockMode && item.lockable" class="h-9 flex items-center justify-center gap-2 rounded-md bg-amber-50 text-xs text-amber-700 dark:bg-amber-950/30 dark:text-amber-300">
              <input v-model="selectedUids" type="checkbox" :value="item.uid" :aria-label="`选择${item.name}`" class="h-4 w-4 accent-amber-500">
              选择此项
            </label>
            <button
              v-else-if="!batchLockMode && actionsFor(item).length"
              type="button"
              class="h-9 w-full rounded-lg text-xs text-white font-medium transition hover:brightness-105"
              style="background: var(--theme-primary)"
              @click="openItem(item)"
            >
              操作
            </button>
          </div>
        </div>
      </div>
    </template>

    <Teleport to="body">
      <div v-if="activeItem" class="fixed inset-0 z-[9999] flex items-end justify-center bg-black/40 p-4 sm:items-center" @click.self="closeItemDialog">
        <div class="max-w-sm w-full rounded-xl bg-white p-4 shadow-xl dark:bg-gray-800">
          <div class="mb-3 flex items-center gap-3">
            <div class="h-14 w-14 flex shrink-0 items-center justify-center rounded-lg bg-gray-50 ring-1 ring-gray-100 dark:bg-gray-700/40 dark:ring-gray-700">
              <img v-if="activeItem.image" :src="activeItem.image" :alt="activeItem.name" class="h-full w-full object-contain p-1">
              <div v-else class="i-carbon-package text-2xl text-gray-300" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="truncate text-sm text-gray-800 font-medium dark:text-gray-100">
                {{ activeItem.name }}
              </div>
              <div class="mt-0.5 truncate text-xs text-gray-500 tabular-nums dark:text-gray-400">
                拥有 ×{{ formatQuantity(activeItem.count) }}<span v-if="activeItem.sellPrices.length"> · 单价 {{ unitPrice(activeItem) }}</span>
              </div>
            </div>
            <button type="button" class="h-7 w-7 inline-flex items-center justify-center rounded-md text-gray-400 transition hover:bg-gray-100 dark:hover:bg-gray-700" aria-label="关闭" @click="closeItemDialog">
              <div class="i-carbon-close" />
            </button>
          </div>

          <div class="space-y-3">
            <BaseSelect
              v-if="activeItem.animalId"
              v-model="ranchTargets[activeItem.uid]"
              :options="targetOptions(activeItem)"
              :placeholder="activeItem.husbandryType ? `选择${activeItem.husbandryType}` : '选择栏舍'"
              label="放养栏舍"
              class="min-w-0 w-full"
              :aria-label="`${activeItem.name}放养栏舍`"
            />
            <div class="flex flex-col gap-1.5">
              <span class="text-sm text-gray-700 font-medium dark:text-gray-300">{{ activeItem.animalId ? '只数' : '数量' }}</span>
              <div class="flex items-center gap-2">
                <BaseInput
                  v-model="counts[activeItem.uid]"
                  type="number"
                  class="min-w-0 flex-1"
                  :min="1"
                  :max="Number(activeItem.count) || 1"
                  :aria-label="`${activeItem.name}数量`"
                />
                <button
                  type="button"
                  class="h-10 shrink-0 border border-gray-200 rounded-lg px-3 text-sm text-gray-600 font-medium transition dark:border-gray-600 hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-gray-700"
                  @click="fillMaxCount"
                >
                  最大
                </button>
              </div>
            </div>

            <div class="flex flex-wrap gap-2 pt-1">
              <button
                v-for="row in actionsFor(activeItem)"
                :key="row.key"
                type="button"
                class="h-10 min-w-[6rem] flex-1 rounded-lg text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50"
                :class="row.primary ? 'text-white shadow-sm hover:brightness-105' : 'border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-700/40 dark:text-gray-300 dark:hover:bg-gray-700'"
                :style="row.primary ? { background: 'var(--theme-primary)' } : {}"
                :disabled="!!activeItem.animalId && row.key === 'place' && !targetOptions(activeItem).length"
                @click="onDialogAction(row.key)"
              >
                {{ row.label }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
