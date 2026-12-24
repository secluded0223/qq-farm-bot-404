<script setup lang="ts">
import type { RanchCareer } from '@/utils/ranch'
import { computed } from 'vue'
import { formatQuantity } from '@/utils/ranch'

/**
 * 牧场生涯。
 *
 * 数据来自生涯接口的 ranch 段（core/src/services/career.ts），只有 overview 视图会带。
 * 三个累计数是服务端长期累计值，不是本次会话统计，所以不加「今日」之类的措辞。
 */
const props = defineProps<{ career: RanchCareer }>()

const metrics = computed(() => [
  { key: 'harvest', label: '累计收获', icon: 'i-carbon-crop-growth', value: formatQuantity(props.career.harvest) },
  { key: 'mature', label: '培养成熟', icon: 'i-carbon-growth', value: formatQuantity(props.career.mature) },
  { key: 'steal', label: '累计偷取', icon: 'i-carbon-shopping-bag', value: formatQuantity(props.career.steal) },
  { key: 'products', label: '产物种类', icon: 'i-carbon-catalog', value: String(props.career.products.length) },
])

/** 产物排行：count 是十进制字符串，可能超出安全整数，必须用 BigInt 比较。 */
const ranking = computed(() => [...props.career.products]
  .sort((left, right) => {
    const a = BigInt(/^-?\d+$/.test(left.count) ? left.count : '0')
    const b = BigInt(/^-?\d+$/.test(right.count) ? right.count : '0')
    return a === b ? 0 : (a > b ? -1 : 1)
  })
  .slice(0, 4))
</script>

<template>
  <div class="ui-card metric-card flex flex-col rounded-lg p-4">
    <div class="mb-3 flex items-center gap-1.5 text-sm text-gray-500">
      <div class="i-carbon-chart-column" />
      统计
    </div>

    <div class="grid grid-cols-2 gap-2">
      <div v-for="metric in metrics" :key="metric.key" class="min-w-0 border border-gray-200 rounded-lg bg-white px-2.5 py-2.5 dark:border-gray-700 dark:bg-gray-800/60">
        <div class="min-w-0 flex items-center gap-1.5 text-xs text-gray-500">
          <div class="shrink-0 text-base" :class="metric.icon" />
          <span class="truncate">{{ metric.label }}</span>
        </div>
        <div class="mt-1 truncate text-lg font-bold tabular-nums" :title="metric.value">
          {{ metric.value }}
        </div>
      </div>
    </div>

    <div v-if="ranking.length" class="mt-3 border-t border-gray-100 pt-3 dark:border-gray-700">
      <div class="mb-2 text-xs text-gray-500">
        产物累计
      </div>
      <div class="grid grid-cols-2 gap-2">
        <div v-for="product in ranking" :key="product.id" class="min-w-0 rounded-md bg-gray-50 px-2 py-1.5 text-xs dark:bg-gray-900/40" :title="`${product.name} ${formatQuantity(product.count)}`">
          <div class="truncate text-gray-500">
            {{ product.name }}
          </div>
          <b class="tabular-nums">{{ formatQuantity(product.count) }}</b>
        </div>
      </div>
    </div>
  </div>
</template>
