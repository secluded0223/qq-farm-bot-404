<script setup lang="ts">
import type { RanchPurchase, RanchRequest, RanchState } from '@/utils/ranch'
import { computed } from 'vue'
import GoodsCardShell from '@/components/shop/GoodsCardShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { affordability, formatDateTime, formatQuantity, itemLine } from '@/utils/ranch'
import { purchaseMaxCount } from '@/utils/ranch-purchase'

const props = defineProps<{ state: RanchState | null }>()

const emit = defineEmits<{ request: [payload: RanchRequest] }>()

const market = computed(() => props.state?.market ?? null)

/** 商品按服务端货架分组；货架顺序沿用后端 sort，不在前端重排。 */
const groups = computed(() => {
  const rows = market.value?.shelves || []
  const goods = market.value?.goods || []
  return rows
    .slice()
    .sort((a: any, b: any) => Number(a.sort ?? 0) - Number(b.sort ?? 0))
    .map((shelf: any) => ({
      id: String(shelf.id),
      name: String(shelf.name || `货架${shelf.id}`),
      goods: goods.filter(good => String(good.shelfId) === String(shelf.id)),
    }))
    .filter(group => group.goods.length)
})

const orphanGoods = computed(() => {
  const shelfIds = new Set((market.value?.shelves || []).map((shelf: any) => String(shelf.id)))
  return (market.value?.goods || []).filter(good => !shelfIds.has(String(good.shelfId)))
})

const displayGroups = computed(() => [
  ...groups.value.map(group => ({ ...group, orphan: false })),
  ...(orphanGoods.value.length ? [{ id: 'orphan', name: '未归架商品', goods: orphanGoods.value, orphan: true }] : []),
])

type MarketGood = NonNullable<RanchState['market']>['goods'][number]

function purchaseOf(good: MarketGood): RanchPurchase {
  return {
    itemName: good.reward.name,
    unitPrice: good.price.count,
    currencyLabel: good.price.name,
    balance: good.balance,
    // 与后端 positiveCount 的 int32 数量范围一致，不附加商店单次限制。
    maxCount: 2147483647,
    remaining: good.remaining,
    canAutoPlace: false,
  }
}

/** remaining 为 null 表示不限购；后端 exchange 会校验限购与余额，这里提前禁用避免误点。 */
function canExchange(good: MarketGood) {
  return good.available === true && (good.remaining === null || good.remaining > 0)
    && affordability(good.balance, good.price.count) === true && purchaseMaxCount(purchaseOf(good)) > 0
}

function statusLabel(good: MarketGood) {
  if (!good.available)
    return '本期不可兑换'
  if (good.remaining !== null && good.remaining <= 0)
    return '限购已用完'
  const affordable = affordability(good.balance, good.price.count)
  if (affordable === null)
    return '余额未确认'
  return affordable ? '可兑换' : `${good.price.name}不足`
}

function requestExchange(good: MarketGood) {
  if (!canExchange(good))
    return
  const round = `第 ${props.state?.market?.periodDay ?? '?'} 天 第 ${props.state?.market?.roundIndex ?? '?'} 轮`
  emit('request', {
    action: 'exchange',
    input: { goodsId: good.id, count: 1 },
    title: `兑换${good.reward.name}`,
    purchase: purchaseOf(good),
    note: `集市每期货架与价格都会变化，报价按当前期次（${round}）核算。`,
  })
}
</script>

<template>
  <div class="space-y-3">
    <div v-if="!market" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
      交易市场数据未下发，请点击刷新或在上方切到「交易市场」重新读取。
    </div>

    <template v-else>
      <div class="flex flex-wrap items-center gap-2 text-xs">
        <span
          class="rounded-lg px-3 py-1.5 font-medium"
          :class="market.opened ? 'bg-green-50 text-green-700 dark:bg-green-950/40 dark:text-green-300' : 'bg-gray-100 text-gray-500 dark:bg-gray-900/40'"
        >
          {{ market.opened ? '集市已开启' : '集市未开启' }}
        </span>
        <span
          class="rounded-lg px-3 py-1.5 font-medium"
          :class="market.present ? 'bg-green-50 text-green-700 dark:bg-green-950/40 dark:text-green-300' : 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300'"
        >
          {{ market.present ? '本期在场' : '本期已离场' }}
        </span>
        <span class="rounded-lg bg-gray-50 px-3 py-1.5 text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
          第 {{ formatQuantity(market.periodDay) }} 天 · 第 {{ formatQuantity(market.roundIndex) }} 轮
        </span>
        <span class="rounded-lg bg-gray-50 px-3 py-1.5 text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
          共 {{ market.goods.length }} 件商品
        </span>
      </div>

      <div v-if="!market.goods.length" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
        本期集市没有商品。
      </div>

      <div v-for="group in displayGroups" :key="group.id" class="space-y-2">
        <p class="text-xs text-gray-500 font-medium dark:text-gray-400">
          {{ group.name }}
        </p>
        <div class="grid grid-cols-[repeat(auto-fill,minmax(156px,1fr))] gap-3">
          <GoodsCardShell
            v-for="good in group.goods"
            :key="good.id"
            :item-id="good.reward.id"
            :name="itemLine(good.reward)"
            :image="good.reward.image"
            :level="good.requiredLevel"
            :price-label="`兑换成本 ${formatQuantity(good.price.count)} ${good.price.name}`"
            :class="good.available ? '' : 'opacity-70'"
          >
            <div class="mt-2 flex flex-col gap-1 text-xs text-gray-500 dark:text-gray-400">
              <div v-if="good.discounted && good.originalPrice" class="flex flex-wrap items-center justify-center gap-1">
                <span class="text-gray-400 line-through">{{ formatQuantity(good.originalPrice.count) }} {{ good.price.name }}</span>
                <span
                  v-if="good.discountText"
                  class="rounded bg-rose-50 px-1 py-0 font-semibold text-rose-600 dark:bg-rose-950/40 dark:text-rose-300"
                  :title="good.discountEndTime ? `折扣截止 ${formatDateTime(good.discountEndTime * 1000)}` : '限时折扣进行中'"
                >
                  {{ good.discountText }}
                </span>
              </div>
              <div v-if="good.remaining !== null">
                限购余 {{ good.remaining }}
              </div>
              <div v-if="group.orphan">
                货架位 {{ good.slot }}
              </div>
            </div>
            <template #actions>
              <BaseButton class="mt-auto w-full" variant="primary" :disabled="!canExchange(good)" @click="requestExchange(good)">
                {{ canExchange(good) ? '立即兑换' : statusLabel(good) }}
              </BaseButton>
            </template>
          </GoodsCardShell>
        </div>
      </div>
    </template>
  </div>
</template>
