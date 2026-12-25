<script setup lang="ts">
import type { RanchRequest, RanchState } from '@/utils/ranch'
import { computed } from 'vue'
import GoodsCardShell from '@/components/shop/GoodsCardShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { affordability, formatQuantity } from '@/utils/ranch'

const props = withDefaults(defineProps<{ state: RanchState | null, ascending?: boolean }>(), {
  ascending: true,
})

const emit = defineEmits<{
  request: [payload: RanchRequest]
  shopId: [shopId: number]
}>()

/** shopId 5=幼崽商店、6=牧草商店，与后台自动补栏/补草用的是同两个店（automation.ts:117、133）。 */
const SHOP_TABS = [
  { value: 5, label: '幼崽商店' },
  { value: 6, label: '牧草商店' },
]

const shopId = computed(() => props.state?.shop?.shopId ?? 5)
const goods = computed(() => {
  return [...(props.state?.shop?.goods || [])].sort((a, b) => {
    if (a.requiredLevel === null && b.requiredLevel === null)
      return 0
    if (a.requiredLevel === null)
      return 1
    if (b.requiredLevel === null)
      return -1
    return props.ascending ? a.requiredLevel - b.requiredLevel : b.requiredLevel - a.requiredLevel
  })
})

function maxCount(good: any) {
  const limit = good.remaining === null ? good.maxCount : Math.min(good.maxCount, good.remaining)
  return limit > 0 ? limit : 0
}

/** 余额未确认（null）或不足时都不可购买，避免把未知余额当成可支付。 */
function canBuy(good: any) {
  return good.available === true && maxCount(good) > 0 && affordability(good.balance, good.price.count) === true
}

function statusLabel(good: any) {
  if (!good.available)
    return '未解锁'
  if (maxCount(good) <= 0)
    return '限购已用完'
  const affordable = affordability(good.balance, good.price.count)
  if (affordable === null)
    return '余额未确认'
  return affordable ? '可购买' : `${good.price.name}不足`
}

/** 幼崽商店的动物配置带着生产/收获经验（MCAnimalConfig.produce_exp / harvest_exp），像农场种子的「每季经验」一样直接展示。 */
function expText(good: any) {
  const produceExp = good?.animal?.produce_exp
  if (produceExp === undefined)
    return ''
  return `生产经验 ${produceExp}`
}

function harvestExpText(good: any) {
  const harvestExp = good?.animal?.harvest_exp
  if (harvestExp === undefined)
    return ''
  return `收获经验 ${harvestExp}`
}

function requestBuy(good: any) {
  if (!canBuy(good))
    return
  emit('request', {
    action: 'buy',
    input: { goodsId: good.id, count: 1, shopId: good.shopId },
    title: `购买${good.reward.name}`,
    purchase: {
      itemName: good.reward.name,
      unitPrice: good.price.count,
      currencyLabel: good.price.name,
      balance: good.balance,
      maxCount: good.maxCount,
      remaining: good.remaining,
      canAutoPlace: !!good.animal,
    },
  })
}
</script>

<template>
  <div class="space-y-3">
    <div v-if="!state?.shop" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
      商店数据未下发，请点击刷新或在上方切到「牧场商店」重新读取。
    </div>

    <template v-else>
      <div class="flex flex-wrap items-center gap-2">
        <div class="segmented">
          <button
            v-for="tab in SHOP_TABS"
            :key="tab.value"
            class="segmented-item"
            :class="{ 'is-active': shopId === tab.value }"
            :aria-pressed="shopId === tab.value"
            @click="emit('shopId', tab.value)"
          >
            {{ tab.label }}
          </button>
        </div>
        <span class="rounded-lg bg-gray-50 px-3 py-1.5 text-xs text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
          共 {{ goods.length }} 件商品
        </span>
      </div>

      <div v-if="!goods.length" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
        该商店暂无商品。
      </div>

      <div class="grid grid-cols-[repeat(auto-fill,minmax(156px,1fr))] gap-3">
        <GoodsCardShell
          v-for="good in goods"
          :key="good.id"
          :item-id="good.reward.id"
          :name="good.reward.name"
          :image="good.reward.image"
          :level="good.requiredLevel"
          :price-label="`${formatQuantity(good.price.count)} ${good.price.name}`"
        >
          <div class="mt-2 text-xs text-gray-500 leading-5 dark:text-gray-400">
            <div v-if="expText(good)">{{ expText(good) }}</div>
            <div v-if="harvestExpText(good)">{{ harvestExpText(good) }}</div>
            <div v-if="good.remaining !== null">限购余 {{ good.remaining }}</div>
          </div>
          <template #actions>
            <BaseButton class="mt-auto w-full" variant="primary" :disabled="!canBuy(good)" @click="requestBuy(good)">
              {{ canBuy(good) ? '立即购买' : statusLabel(good) }}
            </BaseButton>
          </template>
        </GoodsCardShell>
      </div>
    </template>
  </div>
</template>
