<script setup lang="ts">
import type { RanchQuoteHandle } from '@/stores/ranch'
import type { RanchRequest } from '@/utils/ranch'
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import { useModalFocus } from '@/composables/useModalFocus'
import { useRanchStore } from '@/stores/ranch'
import { describeQuote, formatQuantity, itemLine } from '@/utils/ranch'
import { purchaseMaxCount, purchaseQuantity, purchaseTotal } from '@/utils/ranch-purchase'

const props = defineProps<{
  show: boolean
  accountId: string | null
  request: RanchRequest | null
}>()

const emit = defineEmits<{
  close: []
  done: [result: { ok: boolean, message?: string, error?: string, action?: string }]
}>()

const ranchStore = useRanchStore()
const surface = ref<HTMLElement | null>(null)
const quantityId = useId()
const handle = ref<RanchQuoteHandle | null>(null)
const quoteError = ref('')
const quantity = ref<string | number>(1)
const autoPlace = ref(false)
const quoteBusy = ref(false)
const executing = ref(false)
const quotedKey = ref('')
let generation = 0
let pendingQuote = false
let resetting = false
let disposed = false

useModalFocus(() => props.show, surface, () => close())

const purchase = computed(() => props.request?.purchase)
const maxBuyCount = computed(() => purchase.value ? purchaseMaxCount(purchase.value) : 0)
const count = computed(() => purchaseQuantity(quantity.value, maxBuyCount.value))
const purchaseVerb = computed(() => props.request?.action === 'exchange' ? '兑换' : purchase.value?.isFree ? '领取' : '购买')
const totalCost = computed(() => purchase.value ? purchaseTotal(purchase.value.isFree ? '0' : purchase.value.unitPrice, count.value) : null)
const purchaseValid = computed(() => !purchase.value || count.value !== null)
const input = computed(() => {
  const original = props.request?.input ?? {}
  if (!purchase.value)
    return original
  const next: Record<string, any> = { ...original, count: count.value }
  if (purchase.value.canAutoPlace && autoPlace.value)
    next.autoPlace = true
  else
    delete next.autoPlace
  return next
})
const parameterKey = computed(() => JSON.stringify([props.accountId, props.request?.action, input.value, purchase.value]))
const displayedHandle = ref<RanchQuoteHandle | null>(null)
const summary = computed(() => describeQuote(displayedHandle.value?.quote))
const executingNow = computed(() => executing.value || ranchStore.acting)
const debounceTimer = ref<ReturnType<typeof setTimeout> | null>(null)
const loading = computed(() => quoteBusy.value || ranchStore.quoting || executingNow.value)
const canConfirm = computed(() => props.show && !!props.accountId && !!handle.value && quotedKey.value === parameterKey.value && purchaseValid.value && !loading.value && !debounceTimer.value)
let quoteInFlight = false

function clearQuoteTimer() {
  if (debounceTimer.value !== null)
    clearTimeout(debounceTimer.value)
  debounceTimer.value = null
}

function invalidateQuote(clearDisplay = false) {
  generation++
  handle.value = null
  quotedKey.value = ''
  pendingQuote = false
  clearQuoteTimer()
  if (clearDisplay)
    displayedHandle.value = null
}

function scheduleQuote(immediate = false) {
  invalidateQuote()
  quoteError.value = ''
  if (disposed || !props.show || !props.request || !props.accountId)
    return
  if (!purchaseValid.value) {
    quoteError.value = maxBuyCount.value === 0 ? `暂无可${purchaseVerb.value}数量，请核对${purchase.value?.isFree ? '' : '余额与'}限购后刷新。` : `请输入 1 至 ${maxBuyCount.value} 的正整数数量。`
    return
  }
  pendingQuote = true
  if (immediate) {
    void drainQuote()
    return
  }
  debounceTimer.value = setTimeout(() => {
    debounceTimer.value = null
    void drainQuote()
  }, 300)
}

function loadQuote() {
  scheduleQuote(true)
}

async function drainQuote() {
  if (!pendingQuote || debounceTimer.value || quoteInFlight || executingNow.value || disposed || !props.show || !props.request || !props.accountId || !purchaseValid.value)
    return
  pendingQuote = false
  quoteInFlight = true
  const version = generation
  const request = props.request
  const accountId = props.accountId
  const key = parameterKey.value
  const quotedInput = { ...input.value }
  const isCurrent = () => !disposed && props.show && version === generation && props.request === request && props.accountId === accountId && parameterKey.value === key
  quoteBusy.value = true
  try {
    const result = await ranchStore.quote(accountId, request.action, quotedInput)
    if (!isCurrent())
      return
    if (result) {
      handle.value = result
      displayedHandle.value = result
      quotedKey.value = key
    }
    else {
      quoteError.value = ranchStore.error || '牧场报价失败'
    }
  }
  catch (error) {
    if (isCurrent())
      quoteError.value = error instanceof Error ? error.message : '牧场报价失败'
  }
  finally {
    quoteBusy.value = false
    quoteInFlight = false
    if (pendingQuote && !debounceTimer.value)
      void drainQuote()
  }
}

function setQuantity(value: string | number) {
  if (!executingNow.value)
    quantity.value = value
}

function setAutoPlace(value: boolean | undefined) {
  if (!executingNow.value)
    autoPlace.value = value === true
}

function close() {
  if (executingNow.value)
    return
  invalidateQuote()
  quoteError.value = ''
  emit('close')
}

async function confirm() {
  if (!canConfirm.value || !props.accountId || !handle.value)
    return
  const target = handle.value
  const accountId = props.accountId
  const request = props.request
  const action = target.action
  // skipped 只关闭弹窗，不发写请求。其余句柄在执行前消费，失败后也不能复用。
  if (summary.value.skipped) {
    invalidateQuote()
    executing.value = true
    emit('done', { ok: true, action, message: target.quote.message || '当前没有需要执行的操作' })
    executing.value = false
    close()
    return
  }
  invalidateQuote()
  const version = generation
  executing.value = true
  try {
    const result = await ranchStore.execute(accountId, target)
    if (disposed || !props.show || generation !== version || props.accountId !== accountId || props.request !== request)
      return
    if (!result.ok)
      quoteError.value = result.error || '牧场操作失败，请重新取价后再确认'
    emit('done', {
      ok: result.ok,
      action,
      message: result.ok ? (result.message || '操作已完成') : undefined,
      error: result.ok ? undefined : (result.error || '牧场操作失败'),
    })
    if (result.ok) {
      executing.value = false
      close()
    }
  }
  catch (error) {
    if (!disposed && generation === version && props.accountId === accountId && props.request === request)
      quoteError.value = error instanceof Error ? error.message : '牧场操作失败，请重新取价后再确认'
  }
  finally {
    executing.value = false
    if (pendingQuote)
      void drainQuote()
  }
}

watch(() => [props.show, props.accountId, props.request] as const, () => {
  resetting = true
  invalidateQuote(true)
  quantity.value = 1
  autoPlace.value = !!(props.request?.purchase?.canAutoPlace && props.request.input.autoPlace)
  resetting = false
  scheduleQuote(true)
}, { immediate: true, flush: 'sync' })

// 参数变化立即废弃可执行句柄，报价在停止调整后统一发出。
watch(parameterKey, () => {
  if (!resetting)
    scheduleQuote()
}, { flush: 'sync' })
watch(() => [ranchStore.quoting, ranchStore.acting], () => {
  if (!debounceTimer.value)
    void drainQuote()
})
onBeforeUnmount(() => {
  disposed = true
  invalidateQuote(true)
})
</script>

<template>
  <Teleport to="body">
    <div v-if="show && request" class="fixed inset-0 z-[10050] flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm" @click="close">
      <div
        ref="surface"
        class="max-h-[85vh] max-w-md w-full overflow-y-auto rounded-2xl bg-white p-5 shadow-xl dark:bg-gray-800"
        role="dialog"
        aria-modal="true"
        tabindex="-1"
        @click.stop
      >
        <div class="flex items-start justify-between gap-3">
          <h3 class="text-base font-semibold">
            {{ request.title }}
          </h3>
          <span v-if="request.danger" class="shrink-0 rounded-md bg-red-50 px-2 py-1 text-xs text-red-600 dark:bg-red-950/40 dark:text-red-300">
            不可撤销
          </span>
        </div>
        <p v-if="request.note" class="mt-2 text-xs text-gray-500 leading-5 dark:text-gray-400">
          {{ request.note }}
        </p>
        <p
          v-if="handle?.quote?.message && handle.quote.message !== request.note"
          class="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700 leading-5 dark:bg-amber-950/40 dark:text-amber-300"
        >
          {{ handle.quote.message }}
        </p>

        <div v-if="purchase" class="mt-5 text-left space-y-4">
          <p class="text-sm text-gray-600 dark:text-gray-300">
            {{ purchase.itemName }}
          </p>
          <div v-if="!purchase.isFree" class="grid grid-cols-2 gap-3 text-sm">
            <div class="rounded-lg bg-gray-50 px-3 py-2 dark:bg-gray-900/40">
              <div class="text-xs text-gray-500 dark:text-gray-400">
                {{ request.action === 'exchange' ? '单次兑换成本' : '单价' }}
              </div>
              <div class="mt-1 break-all font-semibold">
                {{ formatQuantity(purchase.unitPrice) }} {{ purchase.currencyLabel }}
              </div>
            </div>
            <div class="rounded-lg bg-gray-50 px-3 py-2 dark:bg-gray-900/40">
              <div class="text-xs text-gray-500 dark:text-gray-400">
                余额
              </div>
              <div class="mt-1 break-all font-semibold">
                {{ purchase.balance === null ? '余额未确认' : `${formatQuantity(purchase.balance)} ${purchase.currencyLabel}` }}
              </div>
            </div>
          </div>
          <div>
            <div class="mb-2 flex items-center justify-between">
              <label :for="quantityId" class="text-sm text-gray-700 font-medium dark:text-gray-300">数量</label>
              <span class="text-xs text-gray-500 dark:text-gray-400">最大 {{ maxBuyCount }}</span>
            </div>
            <div class="grid grid-cols-[40px_minmax(0,1fr)_40px_64px] gap-2">
              <button type="button" :aria-label="`减少${purchaseVerb}数量`" class="quantity-control" :disabled="executingNow || count === null || count <= 1" @click="setQuantity((count ?? 1) - 1)">
                −
              </button>
              <input :id="quantityId" :value="quantity" type="number" min="1" step="1" :max="maxBuyCount" class="quantity-control min-w-0 w-full px-2 text-center" :disabled="executingNow || maxBuyCount === 0" @input="setQuantity(($event.target as HTMLInputElement).value)">
              <button type="button" :aria-label="`增加${purchaseVerb}数量`" class="quantity-control" :disabled="executingNow || count === null || count >= maxBuyCount" @click="setQuantity((count ?? 1) + 1)">
                +
              </button>
              <button type="button" class="quantity-control" :disabled="executingNow || maxBuyCount === 0" @click="setQuantity(maxBuyCount)">
                最大
              </button>
            </div>
          </div>
          <div class="break-all rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300">
            {{ purchase.isFree ? '免费领取' : `合计 ${totalCost === null ? '—' : `${formatQuantity(totalCost)} ${purchase.currencyLabel}`}` }}
          </div>
          <BaseSwitch v-if="purchase.canAutoPlace" :model-value="autoPlace" :disabled="executingNow || maxBuyCount === 0" label="购买后立即放养" @update:model-value="setAutoPlace" />
          <p v-if="purchase.canAutoPlace && autoPlace" class="text-xs text-gray-500 leading-5 dark:text-gray-400">
            购买后直接放养到空位，空位不足时服务端会拒绝整笔购买。
          </p>
        </div>

        <div class="mt-4 space-y-3" :class="purchase ? '' : 'min-h-[7rem]'">
          <p class="min-h-5 text-xs text-gray-500 dark:text-gray-400">
            {{ quoteBusy || ranchStore.quoting ? '正在更新报价…' : debounceTimer ? '等待更新报价…' : '' }}
            {{ !canConfirm && displayedHandle && !quoteBusy && !debounceTimer ? '当前报价已失效，不能提交。' : '' }}
          </p>
          <div v-show="quoteError" class="rounded-lg bg-red-50 p-3 text-sm text-red-600 dark:bg-red-950/40 dark:text-red-300">
            {{ quoteError }}
            <BaseButton class="mt-2" size="sm" variant="secondary" :disabled="executingNow || !purchaseValid" @click="loadQuote">
              重新取价
            </BaseButton>
          </div>
          <div v-show="displayedHandle && !purchase" class="space-y-3">
            <div class="rounded-lg bg-gray-50 p-3 text-sm dark:bg-gray-900/40">
              <p class="font-medium">
                {{ displayedHandle?.quote.label || request.title }}
              </p>
              <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {{ summary.summary }}
              </p>
            </div>
            <div v-if="summary.detail.length" class="grid grid-cols-2 gap-2 text-xs">
              <div v-for="(item, index) in summary.detail" :key="`${item.id}-${index}`" class="flex items-center gap-2 border border-gray-200 rounded-lg px-2 py-1.5 dark:border-gray-700">
                <img v-if="item.image" :src="item.image" :alt="item.name" class="h-6 w-6 rounded object-contain">
                <span class="truncate">{{ itemLine(item) }}</span>
              </div>
            </div>
            <p class="text-[12px] text-gray-500 leading-5 dark:text-gray-400">
              价格与奖励由服务端当场核算，确认后按这份报价执行；若期间状态变化，后端会拒绝并要求重新确认。
            </p>
            <div v-if="summary.skipped" class="rounded-lg bg-amber-50 p-3 text-xs text-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
              当前没有需要执行的操作，确认后不会发起写请求。
            </div>
          </div>
        </div>

        <div v-if="executing || ranchStore.acting" class="mt-3 rounded-lg bg-blue-50 p-3 text-xs text-blue-700 dark:bg-blue-950/40 dark:text-blue-300">
          {{ ranchStore.error || '正在执行…' }}
        </div>

        <div class="grid grid-cols-2 mt-5 gap-3">
          <BaseButton variant="secondary" :disabled="executingNow" @click="close">
            取消
          </BaseButton>
          <BaseButton :variant="request.danger ? 'danger' : 'primary'" :loading="executingNow" :disabled="!canConfirm" @click="confirm">
            {{ summary.skipped && handle ? '已知悉' : purchase ? `确认${purchaseVerb}` : '确认执行' }}
          </BaseButton>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.quantity-control {
  min-height: 40px;
  border: 1px solid rgba(148, 163, 184, 0.42);
  border-radius: 10px;
  background: transparent;
  color: inherit;
  font-size: 0.92rem;
  font-weight: 700;
}
.quantity-control:focus-visible {
  outline: 2px solid var(--theme-primary);
  outline-offset: 2px;
}
.quantity-control:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}
</style>
