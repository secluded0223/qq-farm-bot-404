<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import { useToastStore } from '@/stores/toast'

/**
 * 订单管理（仅平台管理员）。
 *
 * 支付回调丢了、用户线下转账、或者要关掉作废的单，都在这里处理。
 * 补单走的是和回调同一个「置为已支付 + 开通套餐」实现，重复点不会顺延两次。
 */
interface OrderRow {
  id: string
  tradeNo: string
  tenantName: string
  username: string
  plan: string
  planLabel: string
  planExists: boolean
  amount: number
  /** 升级单的金额是抵扣后的差价，credit 是抵扣掉的剩余价值（分）。 */
  kind: 'new' | 'renew' | 'upgrade' | 'code'
  credit: number
  status: 'pending' | 'paid' | 'closed' | 'failed'
  channel: string
  gatewayTradeNo: string | null
  createdAt: number
  paidAt: number | null
  note: string
}

const toast = useToastStore()

const orders = ref<OrderRow[]>([])
const stats = ref({ totalPaid: 0, todayPaid: 0, pending: 0 })
const loading = ref(false)
const keyword = ref('')
const statusFilter = ref('')
const acting = ref('')

const statusOptions = [
  { label: '全部状态', value: '' },
  { label: '待支付', value: 'pending' },
  { label: '已支付', value: 'paid' },
  { label: '已关闭', value: 'closed' },
  { label: '失败', value: 'failed' },
]

const STATUS_STYLE: Record<string, string> = {
  pending: 'bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900/60',
  paid: 'bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900/60',
  closed: 'bg-gray-100 text-gray-600 ring-gray-200 dark:bg-gray-700/60 dark:text-gray-300 dark:ring-gray-600',
  failed: 'bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900/60',
}

const STATUS_TEXT: Record<string, string> = {
  pending: '待支付',
  paid: '已支付',
  closed: '已关闭',
  failed: '失败',
}

const totalRevenue = computed(() => `¥${(stats.value.totalPaid / 100).toFixed(2)}`)
const todayRevenue = computed(() => `¥${(stats.value.todayPaid / 100).toFixed(2)}`)

async function loadOrders() {
  loading.value = true
  try {
    const { data } = await api.get('/api/orders', {
      params: { q: keyword.value.trim() || undefined, status: statusFilter.value || undefined },
    })
    if (data?.ok) {
      orders.value = data.data?.orders || []
      stats.value = data.data?.stats || { totalPaid: 0, todayPaid: 0, pending: 0 }
    }
  }
  catch {
    orders.value = []
  }
  finally {
    loading.value = false
  }
}

function formatMoney(amount: number) {
  return `¥${(Number(amount || 0) / 100).toFixed(2)}`
}

function formatTime(timestamp: number | null) {
  if (!timestamp)
    return '—'
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false })
}

async function completeOrder(row: OrderRow) {
  const action = row.kind === 'upgrade' ? '升级到' : '开通'
  if (!window.confirm(`确认已收到「${row.tenantName || row.username}」的 ${formatMoney(row.amount)}？确认后将立即为其${action} ${row.planLabel}。`))
    return
  acting.value = row.id
  try {
    const { data } = await api.post(`/api/orders/${row.id}/complete`, {})
    if (!data?.ok)
      throw new Error(data?.error || '补单失败')
    toast.success(data.data?.changed ? '已补单并开通套餐' : '该订单此前已处理，未重复开通')
    await loadOrders()
  }
  catch (error: any) {
    toast.error(String(error?.response?.data?.error || error?.message || '补单失败'))
  }
  finally {
    acting.value = ''
  }
}

async function closeOrder(row: OrderRow) {
  if (!window.confirm(`确定关闭订单 ${row.tradeNo}？关闭后不能再补单。`))
    return
  acting.value = row.id
  try {
    const { data } = await api.post(`/api/orders/${row.id}/close`, {})
    if (!data?.ok)
      throw new Error(data?.error || '关闭失败')
    toast.success('订单已关闭')
    await loadOrders()
  }
  catch (error: any) {
    toast.error(String(error?.response?.data?.error || error?.message || '关闭失败'))
  }
  finally {
    acting.value = ''
  }
}

onMounted(loadOrders)
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-col gap-3 border border-gray-200 rounded-lg bg-white p-4 shadow sm:flex-row sm:items-center sm:justify-between dark:border-gray-700 dark:bg-gray-800">
      <div>
        <h2 class="text-lg text-gray-900 font-bold dark:text-gray-100">
          订单
        </h2>
        <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
          用户订阅产生的订单。回调入账失败的可以用「补单」手工开通，未支付的可以关闭。
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-4 text-xs">
        <div>
          <div class="text-gray-500 dark:text-gray-400">
            今日收入
          </div>
          <div class="text-base text-gray-900 font-bold dark:text-gray-100">
            {{ todayRevenue }}
          </div>
        </div>
        <div>
          <div class="text-gray-500 dark:text-gray-400">
            累计收入
          </div>
          <div class="text-base text-gray-900 font-bold dark:text-gray-100">
            {{ totalRevenue }}
          </div>
        </div>
        <div>
          <div class="text-gray-500 dark:text-gray-400">
            待支付
          </div>
          <div class="text-base text-amber-600 font-bold dark:text-amber-400">
            {{ stats.pending }}
          </div>
        </div>
        <BaseButton variant="secondary" size="sm" :loading="loading" @click="loadOrders">
          <div class="i-carbon-renew mr-1.5" />
          刷新
        </BaseButton>
      </div>
    </div>

    <div class="flex flex-col gap-2 border border-gray-200 rounded-lg bg-white p-3 shadow sm:flex-row sm:items-end dark:border-gray-700 dark:bg-gray-800">
      <div class="flex-1">
        <BaseInput v-model="keyword" placeholder="搜索订单号、用户名称或账号" clearable @keyup.enter="loadOrders" @clear="loadOrders" />
      </div>
      <div class="w-full sm:w-40">
        <BaseSelect v-model="statusFilter" :options="statusOptions" @change="loadOrders" />
      </div>
      <BaseButton variant="secondary" size="sm" @click="loadOrders">
        查询
      </BaseButton>
    </div>

    <div class="overflow-x-auto border border-gray-200 rounded-lg bg-white shadow dark:border-gray-700 dark:bg-gray-800">
      <table class="min-w-[980px] w-full text-sm">
        <thead class="border-b border-gray-200 text-left text-xs text-gray-500 dark:border-gray-700 dark:text-gray-400">
          <tr>
            <th class="px-4 py-2.5 font-medium">
              订单号
            </th>
            <th class="px-4 py-2.5 font-medium">
              用户
            </th>
            <th class="px-4 py-2.5 font-medium">
              套餐
            </th>
            <th class="px-4 py-2.5 font-medium">
              金额
            </th>
            <th class="px-4 py-2.5 font-medium">
              状态
            </th>
            <th class="px-4 py-2.5 font-medium">
              时间
            </th>
            <th class="px-4 py-2.5 text-right font-medium">
              操作
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in orders"
            :key="row.id"
            class="border-b border-gray-100 last:border-0 dark:border-gray-700/60 hover:bg-gray-50/70 dark:hover:bg-gray-700/30"
          >
            <td class="px-4 py-3">
              <div class="text-xs text-gray-900 font-mono dark:text-gray-100">
                {{ row.tradeNo }}
              </div>
              <div v-if="row.gatewayTradeNo" class="mt-0.5 text-[11px] text-gray-400 font-mono dark:text-gray-500">
                平台 {{ row.gatewayTradeNo }}
              </div>
            </td>
            <td class="px-4 py-3">
              <div class="text-gray-900 font-medium dark:text-gray-100">
                {{ row.tenantName || row.username || '—' }}
              </div>
              <div class="mt-0.5 text-xs text-gray-500 font-mono dark:text-gray-400">
                {{ row.username }}
              </div>
            </td>
            <td class="px-4 py-3">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-gray-700 dark:text-gray-300">{{ row.planLabel || row.plan }}</span>
                <span
                  v-if="row.kind === 'upgrade'"
                  class="rounded bg-violet-50 px-1.5 py-0.5 text-[10px] text-violet-700 ring-1 ring-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:ring-violet-900/60"
                  :title="`已抵扣剩余价值 ¥${(row.credit / 100).toFixed(2)}`"
                >
                  升级差价
                </span>
                <span
                  v-else-if="row.kind === 'code'"
                  class="rounded bg-cyan-50 px-1.5 py-0.5 text-[10px] text-cyan-700 ring-1 ring-cyan-200 dark:bg-cyan-950/40 dark:text-cyan-300 dark:ring-cyan-900/60"
                  title="激活码兑换，金额为生成码时填的实收单价"
                >
                  激活码
                </span>
              </div>
              <div v-if="!row.planExists" class="mt-0.5 text-[10px] text-red-500">
                套餐已删除
              </div>
            </td>
            <td class="px-4 py-3 text-gray-900 font-medium dark:text-gray-100">
              {{ formatMoney(row.amount) }}
            </td>
            <td class="px-4 py-3">
              <span class="inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium ring-1" :class="STATUS_STYLE[row.status]">
                {{ STATUS_TEXT[row.status] || row.status }}
              </span>
              <div v-if="row.note" class="mt-0.5 max-w-[160px] truncate text-[10px] text-gray-400" :title="row.note">
                {{ row.note }}
              </div>
            </td>
            <td class="px-4 py-3 text-xs text-gray-500 dark:text-gray-400">
              <div>创建 {{ formatTime(row.createdAt) }}</div>
              <div v-if="row.paidAt">
                支付 {{ formatTime(row.paidAt) }}
              </div>
            </td>
            <td class="px-4 py-3">
              <div class="flex flex-wrap items-center justify-end gap-1">
                <button
                  v-if="row.status !== 'paid' && row.status !== 'closed'"
                  type="button"
                  class="rounded px-2 py-1 text-xs text-emerald-600 hover:bg-gray-100 dark:text-emerald-400 disabled:opacity-40 dark:hover:bg-gray-700"
                  :disabled="acting === row.id"
                  @click="completeOrder(row)"
                >
                  补单
                </button>
                <button
                  v-if="row.status === 'pending'"
                  type="button"
                  class="rounded px-2 py-1 text-xs text-red-600 hover:bg-gray-100 dark:text-red-400 disabled:opacity-40 dark:hover:bg-gray-700"
                  :disabled="acting === row.id"
                  @click="closeOrder(row)"
                >
                  关闭
                </button>
                <span v-if="row.status === 'paid' || row.status === 'closed'" class="text-xs text-gray-400">—</span>
              </div>
            </td>
          </tr>
          <tr v-if="!orders.length">
            <td colspan="7" class="px-4 py-10 text-center text-sm text-gray-500 dark:text-gray-400">
              {{ loading ? '加载中…' : '暂无订单' }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
