<script setup lang="ts">
import type { RanchPurchase, RanchRequest, RanchState } from '@/utils/ranch'
import { computed } from 'vue'
import GoodsCardShell from '@/components/shop/GoodsCardShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { affordability, formatQuantity, itemLine } from '@/utils/ranch'
import { purchaseMaxCount } from '@/utils/ranch-purchase'

/**
 * 牧场礼包商城（合并原「罐头商城」入口，并合并「礼包 / 特惠」两个槽位）：
 * 后端 state.ts: mallCatalogAll 已按 slot 6（礼包）在前、slot 7（特惠）在后合并成一页，
 * 每件商品自带 slotType，购买统一走 buyMall。
 */
const props = defineProps<{ state: RanchState | null }>()

const emit = defineEmits<{
  request: [payload: RanchRequest]
}>()

const goods = computed(() => props.state?.mall?.goods || [])

type CanGood = NonNullable<RanchState['canShop']>['goods'][number]

function purchaseOf(good: CanGood): RanchPurchase {
  return {
    itemName: good.name,
    unitPrice: good.price.count,
    currencyLabel: good.price.name,
    balance: good.balance,
    maxCount: good.maxCount,
    remaining: good.remaining,
    canAutoPlace: false,
    isFree: good.free,
  }
}

function canBuy(good: CanGood) {
  return good.available === true && purchaseMaxCount(purchaseOf(good)) > 0
}

function statusLabel(good: CanGood) {
  if (!good.available)
    return '已拥有/不可购'
  if (good.remaining !== null && good.remaining <= 0)
    return '限购已用完'
  if (!good.free) {
    const affordable = affordability(good.balance, good.price.count)
    if (affordable === null)
      return '余额未确认'
    if (!affordable)
      return `${good.price.name}不足`
  }
  return canBuy(good) ? (good.free ? '可领取' : '可购买') : '暂无可购数量'
}

function requestBuy(good: CanGood) {
  if (!canBuy(good))
    return
  emit('request', {
    action: 'buyMall',
    input: { goodsId: good.id, count: 1, slotType: good.slotType },
    title: `${good.free ? '领取' : '购买'}${good.name}`,
    purchase: purchaseOf(good),
  })
}
</script>

<template>
  <div class="space-y-3">
    <div v-if="!state?.mall" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
      礼包商城数据未下发，请点击刷新或在上方切回该分页重新读取。
    </div>

    <template v-else>
      <div class="flex flex-wrap items-center gap-2">
        <span class="rounded-lg bg-gray-50 px-3 py-1.5 text-xs text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
          共 {{ goods.length }} 件可购商品
        </span>
      </div>

      <div v-if="!goods.length" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
        暂无可购买的商品。
      </div>

      <div class="grid grid-cols-[repeat(auto-fill,minmax(156px,1fr))] gap-3">
        <GoodsCardShell
          v-for="good in goods"
          :key="`${good.slotType}-${good.id}`"
          :item-id="good.id"
          :name="good.name"
          :image="good.rewards[0]?.image"
          :price-label="good.free ? '免费领取' : `${formatQuantity(good.price.count)} ${good.price.name}`"
          :class="good.available ? '' : 'opacity-70'"
        >
          <div class="mt-2 break-words text-xs text-gray-500 leading-5 dark:text-gray-400">
            <div v-for="(reward, index) in good.rewards" :key="`${reward.id}-${index}`">
              {{ itemLine(reward) }}
            </div>
            <div v-if="good.remaining !== null">限购余 {{ good.remaining }}</div>
          </div>
          <template #actions>
            <BaseButton class="mt-auto w-full" variant="primary" :disabled="!canBuy(good)" @click="requestBuy(good)">
              {{ canBuy(good) ? (good.free ? '立即领取' : '立即购买') : statusLabel(good) }}
            </BaseButton>
          </template>
        </GoodsCardShell>
      </div>
    </template>
  </div>
</template>
