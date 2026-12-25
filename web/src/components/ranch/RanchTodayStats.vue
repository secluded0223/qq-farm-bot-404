<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { onMounted, ref, watch } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'

/**
 * 牧场「今日统计」：与农场仪表盘的今日统计同一套视觉（2 列行式：图标 + 名称 … 数值）。
 * 数据来自牧场操作流水（scene=ranch，days=1）的按动作汇总：
 * - 普通动作显示「次数」；
 * - 收获显示「金券收益」而不是幼崽数量（牧场收获的产出主要是金券，幼崽明细不再展开）。
 */
interface ActionSummary {
  key: string
  label: string
  times: number
  income: number
  expense: number
}

const accountStore = useAccountStore()
const { currentAccountId } = storeToRefs(accountStore)

const actions = ref<ActionSummary[]>([])
let generation = 0

async function load() {
  const id = currentAccountId.value
  const current = ++generation
  if (!id) {
    actions.value = []
    return
  }
  try {
    const { data } = await api.get('/api/operation-ledger', {
      headers: { 'x-account-id': id },
      params: { scene: 'ranch', days: 1, limit: 1 },
    })
    if (current !== generation)
      return
    actions.value = Array.isArray(data?.data?.summary?.actions) ? data.data.summary.actions : []
  }
  catch {
    if (current === generation)
      actions.value = []
  }
}

onMounted(load)
watch(currentAccountId, load)

const META: Record<string, { icon: string, color: string }> = {
  addGrass: { icon: 'i-carbon-sprout', color: 'text-lime-500' },
  buy: { icon: 'i-carbon-shopping-cart', color: 'text-blue-500' },
  place: { icon: 'i-carbon-add-alt', color: 'text-emerald-500' },
  feed: { icon: 'i-carbon-restaurant', color: 'text-amber-500' },
  produce: { icon: 'i-carbon-arrow-up-right', color: 'text-teal-500' },
  harvest: { icon: 'i-carbon-crop-growth', color: 'text-emerald-500' },
  sell: { icon: 'i-carbon-currency', color: 'text-rose-500' },
  clean: { icon: 'i-carbon-clean', color: 'text-red-400' },
  useCan: { icon: 'i-carbon-cube', color: 'text-purple-500' },
  exchange: { icon: 'i-carbon-switcher', color: 'text-indigo-500' },
  claimTasks: { icon: 'i-carbon-task-complete', color: 'text-violet-500' },
  reportEntry: { icon: 'i-carbon-growth', color: 'text-cyan-500' },
  claimIllustrated: { icon: 'i-carbon-book', color: 'text-fuchsia-500' },
  claimDailyShare: { icon: 'i-carbon-share', color: 'text-pink-500' },
  steal: { icon: 'i-carbon-shopping-bag', color: 'text-orange-500' },
  stroke: { icon: 'i-carbon-hand-1', color: 'text-teal-500' },
  putMosquito: { icon: 'i-carbon-mosquito', color: 'text-orange-500' },
  cleanFriend: { icon: 'i-carbon-clean', color: 'text-red-400' },
  activateShed: { icon: 'i-carbon-unlocked', color: 'text-amber-500' },
  upgrade: { icon: 'i-carbon-arrow-up', color: 'text-blue-500' },
  completeUpgrade: { icon: 'i-carbon-checkmark', color: 'text-emerald-500' },
  release: { icon: 'i-carbon-arrow-down', color: 'text-gray-500' },
}

function metaOf(key: string) {
  return META[key] || { icon: 'i-carbon-circle-dash', color: 'text-gray-400' }
}

function labelOf(action: ActionSummary) {
  // 收获显示金券口径，措辞点明是金券收益，避免和幼崽数量混淆。
  if (action.key === 'harvest')
    return '收获金券'
  return action.label || action.key
}

function valueOf(action: ActionSummary) {
  if (action.key === 'harvest')
    return action.income
  return action.times
}
</script>

<template>
  <div class="ui-card min-h-0 flex flex-1 flex-col overflow-hidden rounded-lg p-4">
    <h3 class="mb-3 flex shrink-0 items-center gap-2 text-sm text-gray-500">
      <div class="i-carbon-chart-column" />
      <span>今日统计</span>
    </h3>

    <div v-if="!actions.length" class="ui-subtle-panel flex flex-1 flex-col items-center justify-center gap-2 rounded-lg p-4 text-center">
      <div class="i-carbon-chart-column text-2xl text-gray-300" />
      <div class="text-xs text-gray-500">
        暂无牧场操作统计
      </div>
      <div class="text-[11px] text-gray-400">
        牧场执行巡查、投喂、收获等操作后会在这里汇总。
      </div>
    </div>

    <div v-else class="grid auto-rows-fr grid-cols-2 min-h-0 flex-1 gap-1.5 overflow-y-auto">
      <div
        v-for="action in actions"
        :key="action.key"
        class="ui-subtle-panel min-w-0 flex items-center justify-between rounded-lg px-2 py-1.5"
      >
        <div class="min-w-0 flex items-center gap-1.5">
          <div class="shrink-0 text-base" :class="[metaOf(action.key).icon, metaOf(action.key).color]" />
          <span class="min-w-0 text-xs text-gray-500 leading-4">{{ labelOf(action) }}</span>
        </div>
        <div class="shrink-0 text-sm font-bold tabular-nums">
          {{ valueOf(action) }}
        </div>
      </div>
    </div>
  </div>
</template>
