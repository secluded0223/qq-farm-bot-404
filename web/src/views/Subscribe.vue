<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useToastStore } from '@/stores/toast'
import { useUserStore } from '@/stores/user'

/**
 * 套餐页（用户侧）：选购并付款。
 *
 * 产品流程：平台发账号密码 → 用户登录 → 在这里选套餐 → 跳收银台付款 →
 * 支付平台回调后自动开通，回到本页能看到「当前套餐」已经变了。
 *
 * 套餐完全来自后端 data/plans.json，前端不认识任何具体档位；
 * 价格未填的套餐显示「待定价」，点了会提示联系管理员。
 */
interface PlanItem {
  key: string
  label: string
  maxAccounts: number
  price: number | null
  durationDays: number
  description: string
  /** 后端算好的「点这个套餐会发生什么」：subscribe / renew / upgrade / locked。 */
  action: 'subscribe' | 'renew' | 'upgrade' | 'locked'
  /** 升级时抵扣掉的剩余价值（分）。 */
  credit: number
  /** 实际需要支付的钱（分）；升级时是差价，可能为 0。 */
  payable: number
  remainingDays: number
  lockReason?: string
}

interface OrderItem {
  id: string
  tradeNo: string
  planLabel: string
  amount: number
  status: string
  createdAt: number
  paidAt: number | null
}

const route = useRoute()
const router = useRouter()
const toast = useToastStore()
const userStore = useUserStore()

const plans = ref<PlanItem[]>([])
const orders = ref<OrderItem[]>([])
const loading = ref(false)
const paymentConfigured = ref(false)
const paymentReady = ref(false)
const submitting = ref('')
const current = ref<any>(null)

/* 激活码兑换：和在线支付并行的另一条开通路径（线下购买 / 代理发卡）。 */
const redeemCode = ref('')
const redeeming = ref(false)
const redeemError = ref('')

const subscribed = computed(() => current.value?.subscribed === true)
const currentPlanLabel = computed(() => {
  const key = String(current.value?.plan || '')
  return plans.value.find(item => item.key === key)?.label || userStore.planLabel || '未订阅'
})

const ORDER_STATUS: Record<string, { text: string, class: string }> = {
  pending: { text: '待支付', class: 'text-amber-600 dark:text-amber-400' },
  paid: { text: '已支付', class: 'text-emerald-600 dark:text-emerald-400' },
  closed: { text: '已关闭', class: 'text-gray-500 dark:text-gray-400' },
  failed: { text: '失败', class: 'text-red-600 dark:text-red-400' },
}

function formatPrice(price: number | null) {
  if (price === null || price === undefined)
    return '待定价'
  return `¥${(price / 100).toFixed(2)}`
}

function formatDate(timestamp: number | null) {
  if (!timestamp)
    return '长期有效'
  return new Date(timestamp).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
}

function formatTime(timestamp: number) {
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false })
}

async function loadPlans() {
  loading.value = true
  try {
    const { data } = await api.get('/api/subscription/plans')
    if (data?.ok) {
      plans.value = data.data?.plans || []
      current.value = data.data?.current || null
      paymentConfigured.value = data.data?.paymentConfigured === true
      paymentReady.value = data.data?.paymentReady === true
    }
  }
  catch {
    plans.value = []
  }
  finally {
    loading.value = false
  }
}

async function loadOrders() {
  try {
    const { data } = await api.get('/api/subscription/orders')
    if (data?.ok)
      orders.value = data.data || []
  }
  catch {
    orders.value = []
  }
}

async function refresh() {
  await loadPlans()
  await loadOrders()
  await userStore.fetchUserInfo()
}

async function subscribePlan(plan: PlanItem) {
  if (submitting.value || plan.action === 'locked')
    return
  submitting.value = plan.key
  try {
    const { data } = await api.post('/api/subscription/subscribe', { plan: plan.key }, { skipErrorToast: true } as any)
    if (!data?.ok)
      throw new Error(String(data?.error || '下单失败'))
    // 升级时剩余价值足够抵扣，后端直接开通，不会给收银台地址。
    if (data.data?.upgraded === true) {
      toast.success(String(data?.message || '升级成功'))
      submitting.value = ''
      await refresh()
      return
    }
    const payUrl = String(data.data?.payUrl || '')
    if (!payUrl)
      throw new Error('未获取到支付地址，请联系管理员')
    // 跳转到支付服务商的收银台；付完会经 /api/pay/return 回到本页。
    window.location.href = payUrl
  }
  catch (error: any) {
    // 未接入支付不是「失败」，用提示而不是报错样式。
    const message = String(error?.response?.data?.error || error?.message || '下单失败')
    toast.warning(message)
    submitting.value = ''
  }
}

/** 卡片上的主按钮文案。 */
function actionLabel(plan: PlanItem) {
  if (plan.action === 'locked')
    return '不可降级'
  if (plan.action === 'renew')
    return '续费'
  if (plan.action === 'upgrade')
    return plan.payable > 0 ? `升级（补 ¥${(plan.payable / 100).toFixed(2)}）` : '升级（抵扣后免费）'
  return '立即订阅'
}

/**
 * 兑换激活码。
 *
 * 后端把「校验码 → 占用码 → 开通套餐」放在一个事务里，失败会整笔回滚，
 * 所以这里不需要考虑「扣了码没开通」的中间态。
 * 未订阅用户也能调：这条路径在服务端的写守卫白名单里。
 */
async function redeemActivationCode() {
  if (redeeming.value)
    return
  redeemError.value = ''
  const code = redeemCode.value.trim()
  if (!code) {
    redeemError.value = '请输入激活码'
    return
  }
  redeeming.value = true
  try {
    const { data } = await api.post('/api/activation/redeem', { code }, { skipErrorToast: true } as any)
    if (!data?.ok)
      throw new Error(String(data?.error || '兑换失败'))
    toast.success(String(data?.message || '兑换成功'))
    redeemCode.value = ''
    // 套餐、到期时间都变了，整页重新拉一次，避免显示旧状态。
    await refresh()
  }
  catch (error: any) {
    redeemError.value = String(error?.response?.data?.error || error?.message || '兑换失败')
  }
  finally {
    redeeming.value = false
  }
}

onMounted(async () => {
  await refresh()
  // 从收银台跳回来时带上 tradeNo：提示「支付结果稍后同步」，避免用户以为没成功。
  if (route.query.tradeNo) {
    toast.info('支付结果正在确认中，到账后套餐会自动开通，可稍后刷新查看')
    router.replace({ path: '/subscribe' })
  }
})
</script>

<template>
  <div class="space-y-4">
    <div class="border border-gray-200 rounded-lg bg-white p-4 shadow dark:border-gray-700 dark:bg-gray-800">
      <div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 class="text-lg text-gray-900 font-bold dark:text-gray-100">
            套餐
          </h2>
          <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
            购买后即可添加并运行游戏账号。套餐只影响可挂的号数量，功能全部开放。
          </p>
        </div>
        <div class="flex items-center gap-2 text-xs">
          <span
            class="rounded px-2 py-1 ring-1" :class="subscribed
              ? 'bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900/60'
              : 'bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900/60'"
          >
            {{ subscribed ? `当前套餐：${currentPlanLabel}` : '当前未订阅' }}
          </span>
          <span v-if="subscribed" class="text-gray-500 dark:text-gray-400">
            到期 {{ formatDate(current?.expiresAt) }}
          </span>
        </div>
      </div>

      <p v-if="!paymentReady" class="mt-3 rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600 dark:bg-gray-900/60 dark:text-gray-400">
        在线支付尚未接入。选好套餐后可以联系管理员开通，或用下方的激活码自助兑换。
      </p>
      <p v-else-if="!paymentConfigured" class="mt-3 rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600 dark:bg-gray-900/60 dark:text-gray-400">
        部分套餐还没定价，标「待定价」的套餐请联系管理员开通，也可以用激活码兑换。
      </p>
    </div>

    <!-- 激活码兑换：线下购买 / 代理发卡的开通入口，和在线支付并行 -->
    <div class="border border-gray-200 rounded-lg bg-white p-4 shadow dark:border-gray-700 dark:bg-gray-800">
      <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div class="min-w-0">
          <h3 class="flex items-center gap-1.5 text-sm text-gray-900 font-bold dark:text-gray-100">
            <div class="i-carbon-ticket text-[var(--theme-primary)]" />
            激活码兑换
          </h3>
          <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
            线下购买或代理发放的激活码在这里兑换。同套餐续费会顺延到期时间；兑换更高等级的码会直接升级，从现在重新计时。
          </p>
        </div>
        <form class="w-full flex items-center gap-2 sm:w-auto" @submit.prevent="redeemActivationCode">
          <input
            v-model="redeemCode"
            type="text"
            class="min-w-0 flex-1 border border-gray-200 rounded-lg bg-white px-3 py-2 text-sm text-gray-900 tracking-wide font-mono outline-none sm:w-64 dark:border-gray-700 focus:border-[var(--theme-primary)] dark:bg-gray-900 dark:text-gray-100"
            placeholder="ABCD-EFGH-JKMN-PQRS"
            autocomplete="off"
            spellcheck="false"
            :disabled="redeeming"
          >
          <BaseButton type="submit" variant="primary" size="sm" :loading="redeeming">
            兑换
          </BaseButton>
        </form>
      </div>
      <p v-if="redeemError" role="alert" class="mt-2 text-xs text-red-600 dark:text-red-400">
        {{ redeemError }}
      </p>
    </div>

    <div class="grid gap-3 lg:grid-cols-3 sm:grid-cols-2">
      <div
        v-for="plan in plans"
        :key="plan.key"
        class="flex flex-col gap-3 border rounded-lg bg-white p-4 shadow-sm transition dark:bg-gray-800"
        :class="current?.plan === plan.key
          ? 'border-[var(--theme-primary)] ring-1 ring-[var(--theme-primary)]'
          : 'border-gray-200 dark:border-gray-700'"
      >
        <div class="flex items-start justify-between">
          <div>
            <div class="text-base text-gray-900 font-bold dark:text-gray-100">
              {{ plan.label }}
            </div>
            <div class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
              {{ plan.description }}
            </div>
          </div>
          <span
            v-if="current?.plan === plan.key"
            class="rounded px-1.5 py-0.5 text-[10px] font-bold"
            :style="{ background: 'color-mix(in srgb, var(--theme-primary) 16%, transparent)', color: 'var(--theme-primary)' }"
          >
            使用中
          </span>
        </div>

        <div>
          <div class="flex items-baseline gap-1">
            <span class="text-2xl text-gray-900 font-bold dark:text-gray-100">{{ formatPrice(plan.action === 'upgrade' ? plan.payable : plan.price) }}</span>
            <span class="text-xs text-gray-500 dark:text-gray-400">/ {{ plan.durationDays }} 天</span>
            <span v-if="plan.action === 'upgrade'" class="text-xs text-gray-400 dark:text-gray-500">差价</span>
          </div>
          <!-- 升级时把抵扣算给用户看，避免「为什么不是全价」的疑问 -->
          <p v-if="plan.action === 'upgrade'" class="mt-0.5 text-xs text-amber-600 dark:text-amber-400">
            剩余 {{ plan.remainingDays }} 天折抵 ¥{{ (plan.credit / 100).toFixed(2) }}，原价 {{ formatPrice(plan.price) }}
          </p>
          <p v-else-if="plan.action === 'locked'" class="mt-0.5 text-xs text-gray-400 dark:text-gray-500">
            需等当前套餐到期
          </p>
        </div>

        <ul class="text-xs text-gray-600 space-y-1 dark:text-gray-400">
          <li class="flex items-center gap-1.5">
            <div class="i-carbon-checkmark text-emerald-500" />
            可挂 {{ plan.maxAccounts }} 个游戏账号
          </li>
          <li class="flex items-center gap-1.5">
            <div class="i-carbon-checkmark text-emerald-500" />
            农场 / 牧场自动化全部功能
          </li>
          <li class="flex items-center gap-1.5">
            <div class="i-carbon-checkmark text-emerald-500" />
            有效期 {{ plan.durationDays }} 天，可续费顺延
          </li>
        </ul>

        <BaseButton
          class="mt-auto"
          :variant="plan.action === 'locked' || current?.plan === plan.key ? 'secondary' : 'primary'"
          size="sm"
          block
          :loading="submitting === plan.key"
          :disabled="!!submitting || plan.action === 'locked'"
          :title="plan.lockReason || ''"
          @click="subscribePlan(plan)"
        >
          {{ actionLabel(plan) }}
        </BaseButton>
      </div>
    </div>

    <p v-if="!loading && !plans.length" class="text-center text-sm text-gray-500 dark:text-gray-400">
      暂无可用套餐，请联系管理员
    </p>

    <!-- 我的订单：让用户自己核对付款是否到账，减少「我付了怎么没开」的问询 -->
    <div v-if="orders.length" class="border border-gray-200 rounded-lg bg-white shadow dark:border-gray-700 dark:bg-gray-800">
      <div class="border-b border-gray-100 px-4 py-3 dark:border-gray-700/60">
        <h3 class="text-sm text-gray-900 font-bold dark:text-gray-100">
          我的订单
        </h3>
      </div>
      <div class="overflow-x-auto">
        <table class="min-w-[520px] w-full text-sm">
          <thead class="border-b border-gray-100 text-left text-xs text-gray-500 dark:border-gray-700/60 dark:text-gray-400">
            <tr>
              <th class="px-4 py-2 font-medium">
                订单号
              </th>
              <th class="px-4 py-2 font-medium">
                套餐
              </th>
              <th class="px-4 py-2 font-medium">
                金额
              </th>
              <th class="px-4 py-2 font-medium">
                状态
              </th>
              <th class="px-4 py-2 font-medium">
                时间
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="order in orders" :key="order.id" class="border-b border-gray-50 last:border-0 dark:border-gray-700/40">
              <td class="px-4 py-2 text-xs text-gray-600 font-mono dark:text-gray-400">
                {{ order.tradeNo }}
              </td>
              <td class="px-4 py-2 text-gray-700 dark:text-gray-300">
                {{ order.planLabel }}
              </td>
              <td class="px-4 py-2 text-gray-700 dark:text-gray-300">
                ¥{{ (order.amount / 100).toFixed(2) }}
              </td>
              <td class="px-4 py-2 text-xs font-medium" :class="ORDER_STATUS[order.status]?.class">
                {{ ORDER_STATUS[order.status]?.text || order.status }}
              </td>
              <td class="px-4 py-2 text-xs text-gray-500 dark:text-gray-400">
                {{ formatTime(order.paidAt || order.createdAt) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>
