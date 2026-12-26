<script setup lang="ts">
import type { RanchRequest, RanchState } from '@/utils/ranch'
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import api from '@/api'
import GoodsCardShell from '@/components/shop/GoodsCardShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useAccountStore } from '@/stores/account'
import { useRanchBlacklistStore } from '@/stores/ranch-blacklist'
import { useRanchStore } from '@/stores/ranch'
import { useToastStore } from '@/stores/toast'
import { formatQuantity, itemListLine } from '@/utils/ranch'

const props = defineProps<{ state: RanchState | null }>()

const emit = defineEmits<{ request: [payload: RanchRequest] }>()

const { currentAccountId } = storeToRefs(useAccountStore())
const toast = useToastStore()
const ranchStore = useRanchStore()
const blacklistStore = useRanchBlacklistStore()
const { blacklist, saving: blacklistSaving } = storeToRefs(blacklistStore)

/** 动物黑名单与图鉴页签同级，像农场作物黑名单一样用顶部页签来回切换。 */
const blacklistError = ref('')
const blacklistedSet = computed(() => new Set(blacklist.value.map(Number)))

/** 黑名单管理列表：图鉴动物（带图/名）∪ 可养动物选项 ∪ 名单里可能残留的孤立 id。 */
const animalChoices = computed(() => {
  const seen = new Set<number>()
  const rows: Array<{ id: number, name: string, image?: string, kind: string }> = []
  const optionById = new Map(ranchStore.animalOptions.map(opt => [Number(opt.value), opt]))
  for (const animal of animals.value) {
    const id = Number(animal.id)
    if (!id || seen.has(id))
      continue
    seen.add(id)
    rows.push({
      id,
      name: String(animal.name || optionById.get(id)?.label || `#${id}`),
      image: animal.image || '',
      kind: optionById.get(id)?.kind || '',
    })
  }
  for (const opt of ranchStore.animalOptions) {
    const id = Number(opt.value)
    if (!id || seen.has(id))
      continue
    seen.add(id)
    rows.push({ id, name: String(opt.label || `#${id}`), kind: opt.kind || '' })
  }
  for (const raw of blacklist.value) {
    const id = Number(raw)
    if (!id || seen.has(id))
      continue
    seen.add(id)
    rows.push({ id, name: `#${id}`, kind: '' })
  }
  return rows
})

/** 黑名单页签只列已拉黑的动物，和农场作物黑名单一样按名单逐行展示。 */
const blacklistRows = computed(() => {
  const byId = new Map(animalChoices.value.map(row => [row.id, row]))
  return blacklist.value
    .map(Number)
    .filter(id => id > 0)
    .map(id => byId.get(id) || { id, name: `#${id}`, kind: '', image: '' })
})

function isBlacklisted(animalId: number | string) {
  return blacklistedSet.value.has(Number(animalId))
}

async function loadBlacklist() {
  blacklistError.value = ''
  try {
    await blacklistStore.fetchBlacklist()
  }
  catch (cause: any) {
    blacklistError.value = cause?.response?.data?.error || cause?.message || '牧场动物黑名单读取失败'
  }
}

async function toggleAnimalBlacklist(animal: { id?: number | string, name?: string }) {
  const animalId = Number(animal?.id)
  if (!animalId || blacklistSaving.value)
    return
  const wanted = !blacklistedSet.value.has(animalId)
  try {
    if (wanted)
      await blacklistStore.addToBlacklist(animalId)
    else
      await blacklistStore.removeFromBlacklist(animalId)
    blacklistError.value = ''
    toast.success(wanted ? `${animal.name || `#${animalId}`} 已加入黑名单` : `${animal.name || `#${animalId}`} 已移出黑名单`)
  }
  catch (cause: any) {
    toast.error(cause?.response?.data?.error || cause?.message || '操作失败')
  }
}

async function addAllToBlacklist() {
  if (blacklistSaving.value)
    return
  const ids = animalChoices.value.map(row => row.id).filter(id => !blacklistedSet.value.has(id))
  if (!ids.length) {
    toast.info('可养动物已全部在黑名单中')
    return
  }
  if (!window.confirm(`确认将剩余 ${ids.length} 种动物全部加入黑名单？加入后自动补栏、背包放养和实验室培育都会跳过它们。`))
    return
  try {
    await blacklistStore.addAllToBlacklist(ids)
    blacklistError.value = ''
    toast.success(`已将 ${ids.length} 种动物加入黑名单`)
  }
  catch (cause: any) {
    toast.error(cause?.response?.data?.error || cause?.message || '批量加入黑名单失败')
  }
}

async function clearAnimalBlacklist() {
  if (blacklistSaving.value || !blacklist.value.length)
    return
  if (!window.confirm('确认清空牧场动物黑名单？清空后自动补栏、背包放养和实验室培育会重新考虑这些动物。'))
    return
  try {
    await blacklistStore.clearBlacklist()
    blacklistError.value = ''
    toast.success('已清空牧场动物黑名单')
  }
  catch (cause: any) {
    toast.error(cause?.response?.data?.error || cause?.message || '清空黑名单失败')
  }
}

onMounted(() => {
  void loadBlacklist()
  // 黑名单管理需要完整可养动物列表；设置页共用这份缓存，重复调用有防重入。
  if (!ranchStore.animalOptions.length)
    void ranchStore.fetchAutomationOptions()
})

watch(currentAccountId, () => {
  blacklistError.value = ''
  void loadBlacklist()
})

const TABS = [
  { value: 'animals', label: '动物图鉴' },
  { value: 'giant', label: '巨大图鉴' },
  { value: 'shiny', label: '闪耀图鉴' },
  { value: 'reward', label: '图鉴奖励' },
  { value: 'mutation', label: '变异规则' },
  { value: 'blacklist', label: '动物黑名单' },
] as const

const tab = ref<'animals' | 'giant' | 'shiny' | 'reward' | 'mutation' | 'blacklist'>('animals')

const book = computed(() => props.state?.book ?? null)
const animals = computed(() => book.value?.animals || [])
const mutations = computed(() => book.value?.mutations || [])
const giantLevels = computed(() => book.value?.giant.levels || [])
const normal = computed(() => book.value?.normal ?? null)
const giant = computed(() => book.value?.giant ?? null)
const shinyBook = computed(() => book.value?.shiny ?? null)
const shinyAnimals = computed(() => shinyBook.value?.animals || [])
const shinyUnlockedCount = computed(() => shinyAnimals.value.filter(entry => entry.hasShine).length)
const selectedShinyId = ref<number | null>(null)
const selectedShiny = computed(() => shinyAnimals.value.find(entry => entry.id === selectedShinyId.value) || null)
const shinyColorDots: Record<number, string> = {
  1: 'bg-amber-400',
  2: 'bg-purple-500',
  3: 'bg-sky-500',
  4: 'bg-gray-200',
  5: 'bg-gray-800',
}
const giantClaimable = computed(() => giantLevels.value.filter(level => level.canClaim))
const unlockedCount = computed(() => animals.value.filter(animal => animal.unlocked).length)
// 巨大图鉴按巨大产物单独成条目：图标与名称都取 giantItem，进度/解锁状态沿用所属动物。
// 后端在巨大产物与普通产物共用同一张图时会清空 giantItem.image，这里按缺图降级。
const giantEntries = computed(() => animals.value
  .filter(animal => animal.giantItem)
  .map(animal => ({ ...animal, ...animal.giantItem, giantItem: undefined })))
const giantUnlockedCount = computed(() => giantEntries.value.filter(entry => entry.unlocked).length)
// 「全部已读」只针对巨大图鉴的未读条目：后端按 fruit_id 清除，未读标记在所属动物的 giant 上。
const freshGiantIds = computed(() => animals.value
  .filter(animal => animal.giantItem && animal.giant?.isNew)
  .map(animal => Number(animal.id) || 0)
  .filter(id => id > 0))
const clearing = ref(false)

function claimNormal() {
  emit('request', {
    action: 'claimIllustrated',
    input: { kind: 'normal' },
    title: '领取图鉴等级奖励',
    note: '服务端按当前图鉴进度结算所有可领等级，重复领取会被判为无需执行。',
  })
}

function claimGiant() {
  emit('request', {
    action: 'claimIllustrated',
    input: { kind: 'giant' },
    title: `领取巨大化重量积分奖励（${giantClaimable.value.length} 档）`,
    note: '逐档领取巨大变异重量积分奖励，只领取服务端标记为可领取的档位。',
  })
}

function claimShiny() {
  emit('request', {
    action: 'claimIllustrated',
    input: { kind: 'shiny' },
    title: '领取闪耀图鉴奖励',
    note: '按闪耀图鉴总分领取所有可领档位奖励，重复领取会被判为无需执行。',
  })
}

function shinyTileName(entry: any) {
  return [entry.layer ? `${entry.layer}品` : '', entry.name].filter(Boolean).join(' ')
}

function shinyColorSummary(entry: any) {
  const colors = Array.isArray(entry.colors) ? entry.colors : []
  const collected = colors.filter((color: any) => color.collected)
  if (!collected.length)
    return '暂无成色'
  return collected.map((color: any) => `${color.colorName}${color.tierName ? `·${color.tierName}` : ''}`).join('、')
}

/**
 * 巨大图鉴「全部已读」：交给后端按牧场图鉴列表自行收集未读项并逐条上报。
 * 该接口不接受 fruitIds，且要等回读确认，所以单独放宽超时；
 * 回包只带被服务端确认清除的 id，这里按 cleared 精确改本地标记，而不是整体清空。
 */
async function clearGiantNew() {
  const accountId = String(currentAccountId.value || '')
  if (clearing.value || !accountId)
    return
  if (!freshGiantIds.value.length) {
    toast.warning('没有未读的巨大图鉴')
    return
  }
  clearing.value = true
  try {
    const { data } = await api.post('/api/ranch/illustrated/clear-new', {}, {
      headers: { 'x-account-id': accountId },
      skipErrorToast: true,
      // 后端要逐条上报再回读确认，比普通牧场请求慢得多。
      timeout: 45_000,
    } as any)
    if (!data?.ok)
      throw new Error(data?.error || '清除巨大图鉴已读失败')
    const cleared: number[] = Array.isArray(data?.data?.cleared) ? data.data.cleared.map((id: any) => Number(id)) : []
    const notice: string = String(data?.data?.notice || '')
    if (cleared.length) {
      const done = new Set(cleared)
      for (const animal of animals.value) {
        if (done.has(Number(animal.id)) && animal.giant)
          animal.giant.isNew = false
      }
      // 后端可能只确认了部分条目，此时它是 warning 性质的提示，不能一律当成功。
      if (/未确认/.test(notice))
        toast.warning(notice)
      else
        toast.success(notice || `已读 ${cleared.length} 条巨大图鉴`)
    }
    else {
      toast.warning(notice || '没有未读的巨大图鉴')
    }
  }
  catch (cause: any) {
    toast.error(cause?.response?.data?.error || cause?.message || '清除巨大图鉴已读失败')
  }
  finally {
    clearing.value = false
  }
}

function giantText(animal: any) {
  const giant = animal.giant
  if (!giant)
    return ''
  const range = giant.maxWeightKg ? ` · 区间 ${giant.minWeightKg}~${giant.maxWeightKg} kg` : ''
  return `最佳 ${giant.weightKg} kg${giant.tierName ? ` · ${giant.tierName}` : ''}${range} · 收获 ${formatQuantity(giant.harvestCount)} 次`
}
</script>

<template>
  <div class="space-y-3">
    <div v-if="!state?.book" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
      牧场图鉴数据未下发，请稍候或重新进入该页面。
    </div>

    <template v-else>
      <div class="flex flex-wrap items-center gap-2">
        <div class="segmented">
          <button
            v-for="row in TABS"
            :key="row.value"
            class="segmented-item"
            :class="{ 'is-active': tab === row.value }"
            :aria-pressed="tab === row.value"
            @click="tab = row.value"
          >
            {{ row.value === 'blacklist' && blacklist.length ? `${row.label} (${blacklist.length})` : row.label }}
          </button>
        </div>
        <span class="rounded-lg bg-gray-50 px-3 py-1.5 text-xs text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
          <template v-if="tab === 'blacklist'">已拉黑 {{ blacklist.length }} 种</template>
          <template v-else-if="tab === 'giant'">已收录 {{ giantUnlockedCount }} / {{ giantEntries.length }} 种巨大化</template>
          <template v-else-if="tab === 'shiny'">已点亮 {{ shinyUnlockedCount }} / {{ shinyAnimals.length }} 种闪耀动物</template>
          <template v-else>已收录 {{ unlockedCount }} / {{ animals.length }} 种</template>
        </span>
        <BaseButton
          v-if="tab === 'giant'"
          variant="outline"
          size="sm"
          :loading="clearing"
          :disabled="!freshGiantIds.length || !currentAccountId"
          @click="clearGiantNew"
        >
          全部已读<span v-if="freshGiantIds.length" class="ml-1">（{{ freshGiantIds.length }}）</span>
        </BaseButton>
      </div>

      <!-- 动物黑名单：和农场作物黑名单同款页签，只列已拉黑的动物；拉黑入口在「动物图鉴」卡片上。 -->
      <div
        v-if="tab === 'blacklist'"
        class="overflow-hidden border border-gray-200 rounded-lg bg-white shadow dark:border-gray-700 dark:bg-gray-800"
      >
        <div class="border-b border-gray-200 bg-gray-50 p-4 dark:border-gray-700 dark:bg-gray-700/50">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-3">
              <div class="i-carbon-subtract-alt text-xl text-red-500" />
              <div>
                <h3 class="text-gray-700 font-semibold dark:text-gray-300">
                  动物黑名单
                </h3>
                <p class="text-xs text-gray-500 dark:text-gray-400">
                  加入黑名单的动物在自动补栏、背包放养和实验室培育时会被跳过，不影响手动操作
                </p>
              </div>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <button
                class="flex items-center gap-1 rounded-lg bg-orange-50 px-3 py-2 text-sm text-orange-600 transition dark:bg-orange-900/20 hover:bg-orange-100 dark:text-orange-400 disabled:opacity-50 dark:hover:bg-orange-900/30"
                :disabled="blacklistSaving || !animalChoices.length || blacklist.length >= animalChoices.length"
                @click="addAllToBlacklist"
              >
                <div v-if="blacklistSaving" class="i-svg-spinners-90-ring-with-bg" />
                <div v-else class="i-carbon-add" />
                一键全部加入黑名单
              </button>
              <button
                v-if="blacklist.length > 0"
                class="flex items-center gap-1 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600 transition dark:bg-red-900/20 hover:bg-red-100 dark:text-red-400 disabled:opacity-50 dark:hover:bg-red-900/30"
                :disabled="blacklistSaving"
                @click="clearAnimalBlacklist"
              >
                <div class="i-carbon-trash-can" />
                清空黑名单
              </button>
            </div>
          </div>
        </div>

        <div class="p-4">
          <div v-if="blacklistError" class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600 dark:bg-red-950/40 dark:text-red-300">
            <span>{{ blacklistError }}</span>
            <BaseButton variant="secondary" size="sm" @click="loadBlacklist()">
              重试
            </BaseButton>
          </div>
          <div v-else-if="blacklist.length === 0" class="py-8 text-center text-gray-500 dark:text-gray-400">
            暂无黑名单动物，可在「动物图鉴」中把动物加入黑名单
          </div>
          <div v-else class="space-y-3">
            <div
              v-for="row in blacklistRows"
              :key="row.id"
              class="flex items-center justify-between gap-3 rounded-lg bg-gray-50 px-4 py-3 dark:bg-gray-700/50"
            >
              <div class="flex min-w-0 items-center gap-3">
                <div class="relative h-10 w-10 flex shrink-0 items-center justify-center overflow-hidden border border-gray-200 rounded-lg bg-gray-100 dark:border-gray-600 dark:bg-gray-700">
                  <img
                    v-if="row.image"
                    :src="row.image"
                    :alt="row.name"
                    class="h-8 w-8 object-contain"
                    loading="lazy"
                  >
                  <div v-else class="i-carbon-ai-status text-xl text-gray-400" />
                </div>
                <div class="min-w-0">
                  <div class="truncate text-sm text-gray-900 font-medium dark:text-white">
                    {{ row.name }}
                  </div>
                  <div class="text-xs text-gray-400">
                    ID: {{ row.id }}<template v-if="row.kind"> · {{ row.kind }}</template>
                  </div>
                </div>
              </div>
              <button
                class="shrink-0 rounded bg-red-100 px-3 py-1.5 text-sm text-red-700 transition dark:bg-red-900/30 hover:bg-red-200 dark:text-red-400 disabled:opacity-50 dark:hover:bg-red-900/50"
                :disabled="blacklistSaving"
                @click="toggleAnimalBlacklist(row)"
              >
                移出黑名单
              </button>
            </div>
          </div>
        </div>
      </div>

      <template v-else-if="tab === 'reward'">
        <div class="grid gap-3 lg:grid-cols-3">
          <div class="h-full min-w-0 flex flex-col border border-gray-200 rounded-xl bg-white p-3 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <div class="flex items-start justify-between gap-2">
              <div>
                <p class="text-sm font-medium">
                  普通图鉴 · Lv.{{ normal?.level }}
                </p>
                <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                  收集进度 {{ formatQuantity(normal?.progress ?? "0") }} / 下一级 {{ formatQuantity(normal?.nextProgress ?? "0") }}
                </p>
              </div>
              <BaseButton variant="primary" size="sm" :disabled="!normal?.canClaim" @click="claimNormal">
                领取
              </BaseButton>
            </div>
            <div class="mt-2 flex flex-wrap items-center gap-1.5">
              <img v-if="normal?.rewards[0]?.image" :src="normal?.rewards[0]?.image" :alt="normal?.rewards[0]?.name" class="h-5 w-5 rounded object-contain">
              <span class="truncate text-xs text-gray-500 dark:text-gray-400">
                本次可领奖励 {{ itemListLine(normal?.rewards) }}
              </span>
            </div>
          </div>

          <div class="h-full min-w-0 flex flex-col border border-gray-200 rounded-xl bg-white p-3 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <div class="flex items-start justify-between gap-2">
              <div>
                <p class="text-sm font-medium">
                  巨大化重量积分 · {{ formatQuantity(giant?.score ?? "0") }}
                </p>
                <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                  计分模式取值 {{ giant?.calculationMode ?? "未下发" }}（服务端未提供该字段释义，此处原样展示）
                </p>
              </div>
              <BaseButton variant="primary" size="sm" :disabled="!giantClaimable.length" @click="claimGiant">
                领取 {{ giantClaimable.length }} 档
              </BaseButton>
            </div>

            <div class="mt-3 space-y-1.5">
              <div
                v-for="level in giantLevels"
                :key="level.id"
                class="flex items-center gap-2 rounded-lg bg-gray-50 px-2 py-1.5 text-xs dark:bg-gray-900/40"
              >
                <span class="shrink-0 font-medium">需 {{ formatQuantity(level.score) }} 分</span>
                <span class="min-w-0 flex-1 truncate text-gray-500 dark:text-gray-400">{{ itemListLine(level.rewards) }}</span>
                <span
                  class="shrink-0 rounded px-1.5 py-0.5 text-[12px]"
                  :class="level.claimed ? 'bg-gray-100 text-gray-500 dark:bg-gray-700' : (level.canClaim ? 'bg-green-50 text-green-700 dark:bg-green-950/40 dark:text-green-300' : 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300')"
                >
                  {{ level.claimed ? '已领取' : (level.canClaim ? '可领取' : '未达标') }}
                </span>
              </div>
              <p v-if="!giantLevels.length" class="text-xs text-gray-500">
                服务端未下发巨大化档位。
              </p>
            </div>
          </div>

          <div class="h-full min-w-0 flex flex-col border border-gray-200 rounded-xl bg-white p-3 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <p class="text-sm font-medium">
                  闪耀图鉴 · {{ formatQuantity(shinyBook?.totalProgress ?? 0) }} 分
                </p>
                <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                  下一档 {{ shinyBook?.nextProgress ? formatQuantity(shinyBook.nextProgress) : '已达最高' }}
                </p>
              </div>
              <BaseButton variant="primary" size="sm" class="shrink-0" :disabled="!shinyBook?.canClaim" @click="claimShiny">
                领取
              </BaseButton>
            </div>
            <div class="mt-2 flex flex-wrap items-center gap-1.5">
              <span v-for="buff in shinyBook?.buffs || []" :key="buff.attrId" class="rounded bg-amber-50 px-1.5 py-0.5 text-[12px] text-amber-700 dark:bg-amber-950/30 dark:text-amber-300">
                {{ buff.name }} +{{ buff.percent }}%
              </span>
            </div>
            <p class="mt-2 text-xs text-gray-500 dark:text-gray-400">
              本次可领奖励 {{ itemListLine(shinyBook?.rewards) }}
            </p>
            <p v-if="!shinyBook" class="mt-2 text-xs text-gray-500">
              服务端未下发闪耀图鉴数据。
            </p>
          </div>
        </div>
      </template>

      <template v-else-if="tab === 'shiny'">
        <div v-if="!shinyAnimals.length" class="border border-gray-200 rounded-lg border-dashed px-6 py-8 text-center text-sm text-gray-500 dark:border-gray-700">
          服务端未下发闪耀图鉴条目，请刷新后重试。
        </div>
        <template v-else>
          <div
            v-if="selectedShiny"
            class="border border-amber-200 rounded-xl bg-white p-4 shadow-sm dark:border-amber-800/60 dark:bg-gray-800"
          >
            <div class="flex items-start gap-3">
              <img v-if="selectedShiny.image" :src="selectedShiny.image" :alt="selectedShiny.name" class="h-14 w-14 shrink-0 rounded-lg object-contain">
              <div class="min-w-0 flex-1">
                <div class="flex items-center justify-between gap-2">
                  <p class="truncate text-sm text-gray-900 font-semibold dark:text-gray-100">
                    {{ shinyTileName(selectedShiny) }}
                  </p>
                  <button
                    type="button"
                    class="shrink-0 text-xs text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
                    @click="selectedShinyId = null"
                  >
                    关闭
                  </button>
                </div>
                <p class="mt-1 text-xs text-gray-500 leading-5 dark:text-gray-400">
                  {{ selectedShiny.description || '牧场培育闪耀幼崽，成熟收获后触发闪耀变异。' }}
                </p>
              </div>
            </div>
            <div class="grid mt-3 gap-2 sm:grid-cols-2 xl:grid-cols-5">
              <div
                v-for="color in selectedShiny.colors"
                :key="color.colorId"
                class="flex items-center gap-2 border rounded-lg px-2.5 py-2 text-xs"
                :class="color.collected ? 'border-amber-200 bg-amber-50/60 text-gray-900 dark:border-amber-800/50 dark:bg-amber-950/20 dark:text-gray-100' : 'border-gray-200 text-gray-400 dark:border-gray-700'"
              >
                <span class="h-2.5 w-2.5 shrink-0 rounded-full" :class="shinyColorDots[color.colorId] || 'bg-gray-400'" />
                <span class="font-medium">{{ color.colorName }}</span>
                <span class="ml-auto text-right">
                  {{ color.collected ? `${color.tierName || ''} · ${color.score}` : '未收集' }}
                </span>
              </div>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
            <GoodsCardShell
              v-for="entry in shinyAnimals"
              :key="entry.id"
              :name="shinyTileName(entry)"
              :image="entry.image"
              role="button"
              tabindex="0"
              class="cursor-pointer transition"
              :class="[
                entry.hasShine ? '' : 'opacity-65',
                selectedShinyId === entry.id ? 'ring-2 ring-amber-300/70 dark:ring-amber-600/60' : '',
              ]"
              @click="selectedShinyId = entry.id"
              @keydown.enter.prevent="selectedShinyId = entry.id"
              @keydown.space.prevent="selectedShinyId = entry.id"
            >
              <div class="mt-1 text-center text-xs text-gray-500 leading-5 dark:text-gray-400">
                <div>稀有度 {{ entry.rarity }} · 闪耀成色 {{ entry.collectedColors }}/5</div>
                <div class="line-clamp-2 mt-1">
                  {{ entry.hasShine ? shinyColorSummary(entry) : '尚未点亮成色' }}
                </div>
              </div>
              <div class="mt-auto min-h-5 flex flex-wrap items-center justify-center gap-1.5 pt-2 text-xs">
                <span v-if="entry.isNew" class="rounded bg-blue-50 px-1.5 py-0.5 text-[11px] text-blue-600 dark:bg-blue-950/40 dark:text-blue-300">NEW</span>
                <span class="inline-flex items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-amber-700 dark:bg-amber-950/30 dark:text-amber-300">
                  <span class="i-carbon-star" />已点亮 {{ entry.collectedColors }}/5 色
                </span>
              </div>
            </GoodsCardShell>
          </div>
        </template>
      </template>

      <template v-else-if="tab === 'giant'">
        <div v-if="!giantEntries.length" class="border border-gray-200 rounded-lg border-dashed px-6 py-8 text-center text-sm text-gray-500 dark:border-gray-700">
          服务端未下发巨大化产物条目。
        </div>
        <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
          <GoodsCardShell
            v-for="entry in giantEntries"
            :key="entry.id"
            :name="entry.name"
            :image="entry.image"
            :class="entry.unlocked ? '' : 'opacity-60'"
          >
            <div class="mt-1 text-center text-xs text-gray-500 leading-5 dark:text-gray-400">
              <div>巨大化产物 · 进度 {{ formatQuantity(entry.progress) }}</div>
              <div class="mt-1 break-words">
                {{ entry.unlocked ? (entry.giant ? giantText(entry) : '已获得巨大化个体') : '未收录' }}
              </div>
            </div>
            <div class="mt-auto min-h-5 flex flex-wrap items-center justify-center gap-1.5 pt-2 text-xs">
              <span v-if="entry.giant?.isNew" class="rounded bg-blue-50 px-1.5 py-0.5 text-[11px] text-blue-600 dark:bg-blue-950/40 dark:text-blue-300">NEW</span>
              <span v-if="entry.giant" class="rounded bg-purple-50 px-1.5 py-0.5 text-purple-600 dark:bg-purple-950/40 dark:text-purple-300">
                {{ entry.giant.unlocked ? `巨大化 ${entry.giant.tierName || `T${entry.giant.tier}`}` : '巨大化未解锁' }}
              </span>
            </div>
          </GoodsCardShell>
        </div>
      </template>

      <template v-else-if="tab === 'mutation'">
        <div v-if="!mutations.length" class="border border-gray-200 rounded-lg border-dashed px-6 py-8 text-center text-sm text-gray-500 dark:border-gray-700">
          暂无变异规则配置。
        </div>
        <div class="grid grid-cols-1 gap-3 2xl:grid-cols-6 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
          <div
            v-for="row in mutations"
            :key="row.type"
            class="h-full min-w-0 flex flex-col border border-gray-200 rounded-xl bg-white p-3 shadow-sm dark:border-gray-700 dark:bg-gray-800"
          >
            <div class="flex items-center justify-between gap-2">
              <p class="truncate text-sm font-medium">
                {{ row.name }}
              </p>
              <span class="shrink-0 rounded bg-gray-50 px-1.5 py-0.5 text-[12px] text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
                基础概率 {{ row.baseProbabilityPercent }}%
              </span>
            </div>
            <p class="mt-1 text-xs text-gray-500 leading-5 dark:text-gray-400">
              {{ row.description || '服务端未提供该变异的说明文案' }}
            </p>
          </div>
        </div>
      </template>

      <template v-else>
        <div v-if="!animals.length" class="border border-gray-200 rounded-lg border-dashed px-6 py-8 text-center text-sm text-gray-500 dark:border-gray-700">
          图鉴列表为空。
        </div>
        <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
          <GoodsCardShell
            v-for="animal in animals"
            :key="animal.id"
            :name="animal.name"
            :image="animal.image"
            :class="[animal.unlocked ? '' : 'opacity-60', isBlacklisted(animal.id) ? 'ring-1 ring-red-300 dark:ring-red-800' : '']"
          >
            <div class="mt-1 text-center text-xs text-gray-500 leading-5 dark:text-gray-400">
              <div>稀有度 {{ animal.rarity }} · 层级 {{ animal.layer }} · 进度 {{ formatQuantity(animal.progress) }}</div>
              <div class="mt-1 break-words">
                {{ animal.unlocked ? (animal.giant ? giantText(animal) : '尚未获得巨大化个体') : '未收录' }}
              </div>
            </div>
            <div class="mt-auto min-h-5 flex flex-wrap items-center justify-center gap-1.5 pt-2 text-xs">
              <span v-if="animal.giant?.isNew" class="rounded bg-blue-50 px-1.5 py-0.5 text-[11px] text-blue-600 dark:bg-blue-950/40 dark:text-blue-300">NEW</span>
              <span v-if="animal.giant" class="rounded bg-purple-50 px-1.5 py-0.5 text-purple-600 dark:bg-purple-950/40 dark:text-purple-300">
                {{ animal.giant.unlocked ? `巨大化 ${animal.giant.tierName || `T${animal.giant.tier}`}` : '巨大化未解锁' }}
              </span>
            </div>
            <template #actions>
              <button
                type="button"
                class="mt-2 w-full rounded-lg border px-2 py-1 text-xs transition disabled:opacity-60"
                :class="isBlacklisted(animal.id)
                  ? 'border-red-200 bg-red-50 text-red-600 hover:bg-red-100 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300'
                  : 'border-gray-200 bg-white text-gray-500 hover:border-gray-300 hover:text-gray-700 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-400 dark:hover:text-gray-200'"
                :disabled="blacklistSaving"
                @click.stop="toggleAnimalBlacklist(animal)"
              >
                {{ isBlacklisted(animal.id) ? '移出黑名单' : '加入黑名单' }}
              </button>
            </template>
          </GoodsCardShell>
        </div>
      </template>
    </template>
  </div>
</template>