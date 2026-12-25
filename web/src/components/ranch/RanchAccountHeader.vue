<script setup lang="ts">
import type { RanchResource } from '@/utils/ranch'
import { computed } from 'vue'
import { formatQuantity } from '@/utils/ranch'

/**
 * 牧场商店的账号头。
 *
 * 牧场用的是牧场自己的货币（金券 / 点券 / 松果 / 便便，见 state.currencies）；
 * 金豆豆（1005）不是牧场货币，只是牧场背包里碰巧也有的农场道具，这里不展示。
 * 没有农场商城的 金币 / 钻石；这里只展示牧场快照里真实下发的 currency 资源，
 * 数值直接取后端 balance，不拿农场商城的值顶替。
 */
const props = defineProps<{
  accountName?: string
  level: number
  resources: RanchResource[]
}>()

/** 1005 金豆豆 是农场货币（出售黄金果实获得），牧场商店没有任何商品用它，不显示。 */
const NON_RANCH_CURRENCY_IDS = new Set([1005])

const currencies = computed(() => props.resources.filter(resource => (
  resource.key.startsWith('currency:') && !NON_RANCH_CURRENCY_IDS.has(resource.itemId)
)))

const L = {
  none: '\u672A\u9009\u62E9',
}
</script>

<template>
  <div class="min-w-0 flex flex-wrap items-center gap-2">
    <div
      v-for="item in currencies"
      :key="item.key"
      class="h-8 flex items-center gap-2 border border-[var(--surface-border)] rounded-lg bg-[var(--surface-1)] px-2.5 text-xs text-[var(--text-1)]"
    >
      <img v-if="item.image" :src="item.image" :alt="item.label" class="h-4.5 w-4.5 shrink-0 object-contain">
      <span>{{ item.label }} {{ formatQuantity(item.value) }}</span>
    </div>
    <div class="h-8 flex items-center rounded-lg bg-[var(--surface-2)] px-2.5 text-xs text-[var(--text-2)]">
      Lv.{{ level }} {{ accountName || L.none }}
    </div>
  </div>
</template>
