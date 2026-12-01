<script setup lang="ts">
import type { RanchPurchase, RanchRequest, RanchState } from '@/utils/ranch'
import { computed } from 'vue'
import GoodsCardShell from '@/components/shop/GoodsCardShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { affordability, formatQuantity, itemLine } from '@/utils/ranch'
import { purchaseMaxCount } from '@/utils/ranch-purchase'

/**
 * 罐头商城与礼包商城在后端是同一个协议分页（state.ts: ranchMallCatalog），
 * 差别只有两点：礼包商城额外放行沙漏（1006），购买动作分别是 buyCan / buyMall。
 * 所以这里用一份组件按 catalog 切换，避免两套几乎一样的列表各改一遍。
 */
const props = withDefaults(defineProps<{ state: RanchState | null, catalog?: 'cans' | 'mall' }>(), {
  catalog: 'cans',
})

const emit = defineEmits<{
  request: [payload: RanchRequest]
  slotType: [slotType: number]
}>()

/**
 * 服务端只允许 slot_type 6 / 7，且没有下发分页名称。
 * 罐头商城按编号展示；礼包商城沿用游戏里「礼包 / 特惠」的说法。
 */
const SLOT_TABS = computed(() => props.catalog === 'mall'
  ? [{ value: 6, label: '礼包商城' }, { value: 7, label: '特惠商城' }]
  : [{ value: 6, label: '罐头商城 6' }, { value: 7, label: '罐头商城 7' }])

const isMall = computed(() => props.catalog === 'mall')

const slotType = computed(() => (isMall.value ? props.state?.mall?.slotType : props.state?.canShop?.slotType) ?? 6)
const goods = computed(() => (isMall.value ? props.state?.mall?.goods : props.state?.canShop?.goods) || [])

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
    action: isMall.value ? 'buyMall' : 'buyCan',
    input: { goodsId: good.id, count: 1, slotType: good.slotType },
    title: `${good.free ? '领取' : '购买'}${good.name}`,
    purchase: purchaseOf(good),
    note: isMall.value
      ? undefined
      : '罐头买完只是进背包，仍需在背包里「加入罐头桶」才会换算成加速时长。',
  })
}

</script>

<template>
  <div class="space-y-3">
    <div v-if="isMall ? !state?.mall : !state?.canShop" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
      {{ isMall ? '礼包商城' : '罐头商城' }}数据未下发，请点击刷新或在上方切回该分页重新读取。
    </div>

    <template v-else>
      <div class="min-w-0 flex flex-nowrap items-center gap-2 overflow-x-auto">
        <div class="h-9 shrink-0 inline-flex overflow-hidden border border-gray-200 rounded-lg bg-white p-0.5 whitespace-nowrap dark:border-gray-700 dark:bg-gray-800">
          <button
            v-for="tab in SLOT_TABS"
            :key="tab.value"
            class="min-w-28 shrink-0 whitespace-nowrap rounded-md px-3 text-sm font-medium transition"
            :class="slotType === tab.value ? 'text-white shadow-sm' : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700'"
            :style="slotType === tab.value ? { backgroundColor: 'var(--theme-primary)' } : {}"
            @click="emit('slotType', tab.value)"
          >
            {{ tab.label }}
          </button>
        </div>
        <span class="rounded-lg bg-gray-50 px-3 py-1.5 text-xs text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
          共 {{ goods.length }} 件可购{{ isMall ? '商品' : '罐头' }}
        </span>
      </div>

      <div v-if="!goods.length" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
        该分页暂无可购买的商品{{ isMall ? '' : '（只展示服务端确认的罐头奖励商品）' }}。
      </div>

      <div class="grid grid-cols-[repeat(auto-fill,minmax(156px,1fr))] gap-3">
        <GoodsCardShell
          v-for="good in goods"
          :key="good.id"
          :item-id="good.id"
          :name="good.name"
          :image="good.rewards[0]?.image"
          :price-label="good.free ? '免费领取' : `价格 ${formatQuantity(good.price.count)} ${good.price.name}`"
          :class="good.available ? '' : 'opacity-70'"
        >
          <div class="mt-2 break-words text-[11px] text-gray-500 leading-5 dark:text-gray-400">
            <div v-for="(reward, index) in good.rewards" :key="`${reward.id}-${index}`">
              {{ itemLine(reward) }}
            </div>
            <div>{{ good.remaining === null ? '不限购' : `限购余 ${good.remaining}` }}</div>
            <div>{{ statusLabel(good) }}</div>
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
