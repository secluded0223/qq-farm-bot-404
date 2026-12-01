<script setup lang="ts">
import GoodsCardShell from '@/components/shop/GoodsCardShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { formatGoldAmount } from '@/utils/number-format'

defineProps<{
  item: any
  currentLevel: number
  canAfford: boolean
  statusLabel: string
  hint: string
}>()

const emit = defineEmits<{
  (e: 'buy', item: any): void
}>()

const L = {
  price: '价格',
  gold: '金币',
  requiredLevel: '需求等级',
  seasons: '季数',
  exp: '每季经验',
  buy: '立即购买',
  canBuy: '可购买',
  priceUnknown: '价格未确认',
  valueUnknown: '—',
}
</script>

<template>
  <GoodsCardShell
    :item-id="item.itemId"
    :name="item.name"
    :image="item.image"
    :level="item.seedLevel"
    :price-label="item.price === null ? L.priceUnknown : `${L.price} ${formatGoldAmount(item.price)} ${L.gold}`"
  >
    <div class="mt-2 text-[11px] text-gray-500 leading-5 dark:text-gray-400">
      <div>{{ L.requiredLevel }} {{ item.requiredLevel }}</div>
      <div class="truncate">
        {{ L.seasons }} {{ item.seasons ?? L.valueUnknown }} / {{ L.exp }} {{ item.expPerSeason?.toLocaleString?.() ?? L.valueUnknown }}
      </div>
    </div>
    <p class="line-clamp-2 mt-1 text-[11px] text-gray-500 leading-5 dark:text-gray-400">
      {{ hint }}
    </p>
    <template #actions>
      <BaseButton
        class="mt-auto w-full"
        variant="primary"
        :disabled="!item.id || !item.unlocked || item.isSoldOut || currentLevel < item.requiredLevel || !canAfford"
        @click="emit('buy', item)"
      >
        {{ statusLabel === L.canBuy ? L.buy : statusLabel }}
      </BaseButton>
    </template>
  </GoodsCardShell>
</template>
