<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import { useToastStore } from '@/stores/toast'

/**
 * 激活码管理（仅平台管理员）。
 *
 * 定位：线下售卖 / 代理分销 / 活动发卡。用户拿到码后自己在「套餐」页兑换，
 * 兑换成功和在线支付走同一条开通链路（activatePlan），所以这里不需要碰用户表。
 *
 * 页面只做三件事：发码（按批次）、查码（状态/套餐/关键词）、废码（单张或整批）。
 * 已使用的码不允许作废或删除——那是已经卖出去的服务，留痕比整洁重要。
 */
interface CodeRow {
  code: string
  plan: string
  planLabel: string
  days: number
  /** 实收单价（分）；0 = 赠送，null = 老数据（按套餐标价）。 */
  price: number | null
  status: 'unused' | 'used' | 'void'
  batchId: string
  note: string
  createdAt: number
  expiresAt: number | null
  usedAt: number | null
  usedByUsername: string | null
  usedPlanLabel: string | null
  voidedAt: number | null
}

interface PlanOption {
  key: string
  label: string
  durationDays: number
  price: number | null
  enabled: boolean
}

const toast = useToastStore()

const items = ref<CodeRow[]>([])
const total = ref(0)
const stats = ref({ unused: 0, used: 0, void: 0 })
const loading = ref(false)

const page = ref(1)
const pageSize = 20
const keyword = ref('')
const statusFilter = ref('')
const planFilter = ref('')
const batchFilter = ref('')

const plans = ref<PlanOption[]>([])

const statusOptions = [
  { label: '全部状态', value: '' },
  { label: '未使用', value: 'unused' },
  { label: '已使用', value: 'used' },
  { label: '已作废', value: 'void' },
]

const planOptions = computed(() => [
  { label: '全部套餐', value: '' },
  ...plans.value.map(plan => ({ label: plan.label, value: plan.key })),
])

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)))
const totalCount = computed(() => stats.value.unused + stats.value.used + stats.value.void)

const STATUS_META: Record<string, { text: string, class: string }> = {
  unused: { text: '未使用', class: 'bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900/60' },
  used: { text: '已使用', class: 'bg-blue-50 text-blue-700 ring-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:ring-blue-900/60' },
  void: { text: '已作废', class: 'bg-gray-100 text-gray-600 ring-gray-200 dark:bg-gray-700/60 dark:text-gray-300 dark:ring-gray-600' },
}

function formatTime(timestamp: number | null) {
  if (!timestamp)
    return '—'
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false })
}

function formatDate(timestamp: number | null) {
  if (!timestamp)
    return '永久'
  return new Date(timestamp).toLocaleDateString('zh-CN')
}

async function loadCodes() {
  loading.value = true
  try {
    const { data } = await api.get('/api/activation-codes', {
      params: {
        status: statusFilter.value || undefined,
        plan: planFilter.value || undefined,
        batchId: batchFilter.value || undefined,
        keyword: keyword.value.trim() || undefined,
        limit: pageSize,
        offset: (page.value - 1) * pageSize,
      },
    })
    if (data?.ok) {
      items.value = data.data?.items || []
      total.value = Number(data.data?.total) || 0
      stats.value = data.data?.stats || { unused: 0, used: 0, void: 0 }
    }
  }
  catch {
    items.value = []
    total.value = 0
  }
  finally {
    loading.value = false
  }
}

async function loadPlans() {
  try {
    const { data } = await api.get('/api/plans')
    if (data?.ok)
      plans.value = (data.data || []).filter((plan: PlanOption) => plan.enabled)
  }
  catch {
    plans.value = []
  }
}

function applyFilters() {
  page.value = 1
  void loadCodes()
}

let keywordTimer: ReturnType<typeof setTimeout> | null = null
watch(keyword, () => {
  if (keywordTimer)
    clearTimeout(keywordTimer)
  keywordTimer = setTimeout(applyFilters, 300)
})
watch([statusFilter, planFilter, batchFilter], applyFilters)

function goPage(next: number) {
  const target = Math.min(Math.max(next, 1), totalPages.value)
  if (target === page.value)
    return
  page.value = target
  void loadCodes()
}

async function copyText(text: string, tip = '已复制') {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(tip)
  }
  catch {
    toast.warning('浏览器不允许自动复制，请手动选中')
  }
}

/* ── 生成 ─────────────────────────────────────────── */
const drawerOpen = ref(false)
const generating = ref(false)
const formError = ref('')
const form = ref({ plan: '', days: 30, count: 10, priceYuan: '', note: '', expiresDate: '' })

const selectedPlan = computed(() => plans.value.find(plan => plan.key === form.value.plan) || null)
const expiresHint = computed(() => {
  if (!form.value.expiresDate)
    return '不填表示码永久可用（兑换后套餐照样按天数走）'
  return `超过 ${form.value.expiresDate} 后这串码就不能再兑换`
})

function openGenerate() {
  formError.value = ''
  const first = plans.value[0]
  form.value = {
    plan: first?.key || '',
    days: first?.durationDays || 30,
    count: 10,
    priceYuan: first ? ((Number(first.price) || 0) / 100).toFixed(2) : '',
    note: '',
    expiresDate: '',
  }
  drawerOpen.value = true
}

function onPlanChange(value: string | number) {
  const plan = plans.value.find(item => item.key === value)
  if (!plan)
    return
  form.value.days = plan.durationDays
  // 换套餐时把实收单价重置成新套餐标价，避免沿用上一个套餐的价格。
  form.value.priceYuan = ((Number(plan.price) || 0) / 100).toFixed(2)
}

const generated = ref<{ batchId: string, items: CodeRow[] } | null>(null)

async function submitGenerate() {
  formError.value = ''
  if (!form.value.plan) {
    formError.value = '请选择套餐'
    return
  }
  const count = Number(form.value.count)
  if (!Number.isFinite(count) || count < 1 || count > 200) {
    formError.value = '生成数量需在 1–200 之间'
    return
  }
  const priceInput = form.value.priceYuan.trim()
  const price = priceInput === '' ? undefined : Math.round(Number(priceInput) * 100)
  if (price !== undefined && (!Number.isFinite(price) || price < 0)) {
    formError.value = '实收单价不能为负数'
    return
  }
  generating.value = true
  try {
    const expiresAt = form.value.expiresDate
      ? new Date(`${form.value.expiresDate}T23:59:59`).getTime()
      : null
    const { data } = await api.post('/api/activation-codes', {
      plan: form.value.plan,
      days: Number(form.value.days),
      count,
      price,
      note: form.value.note,
      expiresAt,
    })
    if (!data?.ok)
      throw new Error(String(data?.error || '生成失败'))
    generated.value = { batchId: data.data?.batchId || '', items: data.data?.items || [] }
    drawerOpen.value = false
    toast.success(`已生成 ${generated.value.items.length} 张激活码`)
    await loadCodes()
  }
  catch (error: any) {
    formError.value = String(error?.response?.data?.error || error?.message || '生成失败')
  }
  finally {
    generating.value = false
  }
}

/* ── 作废 / 删除 ───────────────────────────────────── */
const busyCode = ref('')

async function voidOne(row: CodeRow) {
  busyCode.value = row.code
  try {
    const { data } = await api.post(`/api/activation-codes/${encodeURIComponent(row.code)}/void`)
    if (!data?.ok)
      throw new Error(String(data?.error || '作废失败'))
    toast.success('已作废')
    await loadCodes()
  }
  catch (error: any) {
    toast.error(String(error?.response?.data?.error || error?.message || '作废失败'))
  }
  finally {
    busyCode.value = ''
  }
}

async function voidCurrentBatch() {
  if (!batchFilter.value)
    return
  if (!window.confirm(`确定作废批次 ${batchFilter.value} 里所有未使用的激活码？已使用的不会受影响。`))
    return
  try {
    const { data } = await api.post('/api/activation-codes/void-batch', { batchId: batchFilter.value })
    if (!data?.ok)
      throw new Error(String(data?.error || '作废失败'))
    toast.success(`已作废 ${data.data?.changed || 0} 张`)
    await loadCodes()
  }
  catch (error: any) {
    toast.error(String(error?.response?.data?.error || error?.message || '作废失败'))
  }
}

async function removeOne(row: CodeRow) {
  if (!window.confirm(`确定删除 ${row.code}？删除后无法恢复。`))
    return
  busyCode.value = row.code
  try {
    const { data } = await api.delete(`/api/activation-codes/${encodeURIComponent(row.code)}`)
    if (!data?.ok)
      throw new Error(String(data?.error || '删除失败'))
    toast.success('已删除')
    await loadCodes()
  }
  catch (error: any) {
    toast.error(String(error?.response?.data?.error || error?.message || '删除失败'))
  }
  finally {
    busyCode.value = ''
  }
}

/* ── 导出 ─────────────────────────────────────────── */
const exporting = ref(false)

async function exportCsv(batchId = '') {
  exporting.value = true
  try {
    const response = await api.get('/api/activation-codes/export', {
      params: {
        status: statusFilter.value || undefined,
        plan: planFilter.value || undefined,
        batchId: batchId || batchFilter.value || undefined,
        keyword: keyword.value.trim() || undefined,
      },
      responseType: 'blob',
    })
    const blob = new Blob([response.data], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `激活码-${new Date().toISOString().slice(0, 10)}.csv`
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    URL.revokeObjectURL(url)
  }
  catch {
    toast.error('导出失败，请稍后重试')
  }
  finally {
    exporting.value = false
  }
}

function copyGeneratedAll() {
  const text = (generated.value?.items || []).map(item => item.code).join('\n')
  if (text)
    void copyText(text, `已复制 ${generated.value?.items.length || 0} 张`)
}

onMounted(async () => {
  await loadPlans()
  await loadCodes()
})
</script>

<template>
  <div class="space-y-4">
    <!-- 头部 -->
    <div class="flex flex-col gap-3 border border-gray-200 rounded-lg bg-white p-4 shadow sm:flex-row sm:items-center sm:justify-between dark:border-gray-700 dark:bg-gray-800">
      <div>
        <h2 class="text-lg text-gray-900 font-bold dark:text-gray-100">
          激活码
        </h2>
        <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
          用于线下售卖、代理分销和活动发卡。用户在「套餐」页输入兑换，立即开通对应套餐，和在线支付走同一条开通链路。
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <BaseButton variant="primary" size="sm" @click="openGenerate">
          <div class="i-carbon-add mr-1.5" />
          生成激活码
        </BaseButton>
        <BaseButton variant="secondary" size="sm" :loading="exporting" @click="exportCsv()">
          <div class="i-carbon-download mr-1.5" />
          导出 CSV
        </BaseButton>
        <BaseButton variant="secondary" size="sm" :loading="loading" @click="loadCodes">
          <div class="i-carbon-renew mr-1.5" />
          刷新
        </BaseButton>
      </div>
    </div>

    <!-- 统计 -->
    <div class="grid gap-3 lg:grid-cols-4 sm:grid-cols-2">
      <div class="border border-gray-200 rounded-lg bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
        <div class="text-xs text-gray-500 dark:text-gray-400">
          总码数
        </div>
        <div class="mt-1 text-2xl text-gray-900 font-bold tabular-nums dark:text-gray-100">
          {{ totalCount }}
        </div>
      </div>
      <div class="border border-gray-200 rounded-lg bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
        <div class="text-xs text-gray-500 dark:text-gray-400">
          未使用
        </div>
        <div class="mt-1 text-2xl text-emerald-600 font-bold tabular-nums dark:text-emerald-400">
          {{ stats.unused }}
        </div>
      </div>
      <div class="border border-gray-200 rounded-lg bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
        <div class="text-xs text-gray-500 dark:text-gray-400">
          已使用
        </div>
        <div class="mt-1 text-2xl text-blue-600 font-bold tabular-nums dark:text-blue-400">
          {{ stats.used }}
        </div>
      </div>
      <div class="border border-gray-200 rounded-lg bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
        <div class="text-xs text-gray-500 dark:text-gray-400">
          已作废
        </div>
        <div class="mt-1 text-2xl text-gray-500 font-bold tabular-nums dark:text-gray-400">
          {{ stats.void }}
        </div>
      </div>
    </div>

    <!-- 筛选 -->
    <div class="flex flex-col gap-2 border border-gray-200 rounded-lg bg-white p-3 shadow-sm sm:flex-row sm:items-center dark:border-gray-700 dark:bg-gray-800">
      <div class="flex-1 sm:max-w-xs">
        <BaseInput v-model="keyword" placeholder="搜激活码 / 备注 / 使用人" clearable />
      </div>
      <div class="sm:w-36">
        <BaseSelect v-model="statusFilter" :options="statusOptions" />
      </div>
      <div class="sm:w-40">
        <BaseSelect v-model="planFilter" :options="planOptions" />
      </div>
      <div
        v-if="batchFilter"
        class="flex items-center gap-2 rounded-lg bg-gray-100 px-2.5 py-1.5 text-xs text-gray-700 dark:bg-gray-700/60 dark:text-gray-200"
      >
        <span class="font-mono">批次 {{ batchFilter }}</span>
        <button type="button" class="text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-100" @click="batchFilter = ''">
          清除
        </button>
        <button type="button" class="text-amber-600 dark:text-amber-400 hover:underline" @click="voidCurrentBatch">
          整批作废
        </button>
        <button type="button" class="text-blue-600 dark:text-blue-400 hover:underline" @click="exportCsv(batchFilter)">
          导出本批
        </button>
      </div>
    </div>

    <!-- 列表 -->
    <div class="overflow-x-auto border border-gray-200 rounded-lg bg-white shadow dark:border-gray-700 dark:bg-gray-800">
      <table class="min-w-[980px] w-full text-sm">
        <thead class="border-b border-gray-200 text-left text-xs text-gray-500 dark:border-gray-700 dark:text-gray-400">
          <tr>
            <th class="px-4 py-2.5 font-medium">
              激活码
            </th>
            <th class="px-4 py-2.5 font-medium">
              套餐
            </th>
            <th class="px-4 py-2.5 font-medium">
              天数
            </th>
            <th class="px-4 py-2.5 font-medium">
              状态
            </th>
            <th class="px-4 py-2.5 font-medium">
              批次 / 备注
            </th>
            <th class="px-4 py-2.5 font-medium">
              生成时间
            </th>
            <th class="px-4 py-2.5 font-medium">
              码有效期
            </th>
            <th class="px-4 py-2.5 font-medium">
              使用情况
            </th>
            <th class="px-4 py-2.5 text-right font-medium">
              操作
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in items"
            :key="row.code"
            class="border-b border-gray-100 last:border-0 dark:border-gray-700/60 hover:bg-gray-50/70 dark:hover:bg-gray-700/30"
          >
            <td class="px-4 py-3">
              <button
                type="button"
                class="rounded text-xs text-gray-900 tracking-wide font-mono dark:text-gray-100 hover:text-[var(--theme-primary)]"
                title="点击复制"
                @click="copyText(row.code, '激活码已复制')"
              >
                {{ row.code }}
              </button>
            </td>
            <td class="px-4 py-3">
              <div class="text-gray-700 dark:text-gray-300">
                {{ row.usedPlanLabel || row.planLabel || row.plan }}
              </div>
              <div class="mt-0.5 text-xs" :class="row.price === 0 ? 'text-gray-400 dark:text-gray-500' : 'text-gray-500 dark:text-gray-400'">
                {{ row.price === 0 ? '赠送' : row.price === null ? '按套餐标价' : `实收 ¥${(row.price / 100).toFixed(2)}` }}
              </div>
            </td>
            <td class="px-4 py-3 text-gray-700 tabular-nums dark:text-gray-300">
              {{ row.days }} 天
            </td>
            <td class="px-4 py-3">
              <span
                class="inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium ring-1"
                :class="STATUS_META[row.status]?.class"
              >
                {{ STATUS_META[row.status]?.text || row.status }}
              </span>
            </td>
            <td class="px-4 py-3">
              <button
                type="button"
                class="text-xs text-gray-600 font-mono dark:text-gray-400 hover:text-[var(--theme-primary)]"
                title="只看这一批"
                @click="batchFilter = row.batchId"
              >
                {{ row.batchId }}
              </button>
              <div v-if="row.note" class="mt-0.5 max-w-[180px] truncate text-xs text-gray-500 dark:text-gray-400" :title="row.note">
                {{ row.note }}
              </div>
            </td>
            <td class="px-4 py-3 text-xs text-gray-500 dark:text-gray-400">
              {{ formatTime(row.createdAt) }}
            </td>
            <td class="px-4 py-3 text-xs" :class="row.expiresAt ? 'text-gray-500 dark:text-gray-400' : 'text-gray-400 dark:text-gray-500'">
              {{ formatDate(row.expiresAt) }}
            </td>
            <td class="px-4 py-3 text-xs">
              <template v-if="row.status === 'used'">
                <div class="text-gray-700 dark:text-gray-300">
                  {{ row.usedByUsername || '—' }}
                </div>
                <div class="mt-0.5 text-gray-500 dark:text-gray-400">
                  {{ formatTime(row.usedAt) }}
                </div>
              </template>
              <span v-else class="text-gray-400 dark:text-gray-500">—</span>
            </td>
            <td class="px-4 py-3">
              <div class="flex flex-wrap items-center justify-end gap-1">
                <button
                  type="button"
                  class="rounded px-2 py-1 text-xs disabled:cursor-not-allowed hover:bg-gray-100 disabled:opacity-40 dark:hover:bg-gray-700"
                  @click="copyText(row.code, '激活码已复制')"
                >
                  复制
                </button>
                <button
                  v-if="row.status === 'unused'"
                  type="button"
                  class="rounded px-2 py-1 text-xs text-amber-600 disabled:cursor-not-allowed hover:bg-gray-100 dark:text-amber-400 disabled:opacity-40 dark:hover:bg-gray-700"
                  :disabled="busyCode === row.code"
                  @click="voidOne(row)"
                >
                  作废
                </button>
                <button
                  v-if="row.status !== 'used'"
                  type="button"
                  class="rounded px-2 py-1 text-xs text-red-600 disabled:cursor-not-allowed hover:bg-gray-100 dark:text-red-400 disabled:opacity-40 dark:hover:bg-gray-700"
                  :disabled="busyCode === row.code"
                  @click="removeOne(row)"
                >
                  删除
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="!loading && !items.length" class="px-4 py-10 text-center text-sm text-gray-500 dark:text-gray-400">
        没有符合条件的激活码。点「生成激活码」发一批。
      </p>
    </div>

    <!-- 分页 -->
    <div v-if="total > pageSize" class="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
      <span>共 {{ total }} 张 · 第 {{ page }} / {{ totalPages }} 页</span>
      <div class="flex items-center gap-2">
        <BaseButton variant="secondary" size="sm" :disabled="page <= 1 || loading" @click="goPage(page - 1)">
          上一页
        </BaseButton>
        <BaseButton variant="secondary" size="sm" :disabled="page >= totalPages || loading" @click="goPage(page + 1)">
          下一页
        </BaseButton>
      </div>
    </div>

    <!-- 生成抽屉 -->
    <Teleport to="body">
      <div v-if="drawerOpen" class="fixed inset-0 z-[9999] flex justify-end">
        <div class="absolute inset-0 bg-gray-950/45 backdrop-blur-sm" @click="drawerOpen = false" />
        <aside
          class="relative h-full max-w-md w-full flex flex-col border-l border-gray-200 bg-white shadow-2xl dark:border-gray-700 dark:bg-gray-900"
          role="dialog"
          aria-modal="true"
          aria-label="生成激活码"
        >
          <header class="flex shrink-0 items-center justify-between border-b border-gray-200 px-5 py-3 dark:border-gray-700">
            <div>
              <h2 class="text-base text-gray-900 font-bold dark:text-gray-100">
                生成激活码
              </h2>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                同一次生成共用一个批次号，方便整批作废和导出
              </p>
            </div>
            <button
              type="button"
              aria-label="关闭"
              class="h-9 w-9 flex items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800"
              @click="drawerOpen = false"
            >
              <div class="i-carbon-close" />
            </button>
          </header>

          <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4 space-y-4">
            <div class="flex flex-col gap-1.5">
              <span class="text-sm text-gray-700 font-medium dark:text-gray-300">套餐</span>
              <BaseSelect
                v-model="form.plan"
                :options="plans.map(plan => ({ label: `${plan.label}（${plan.durationDays} 天）`, value: plan.key }))"
                placeholder="选择套餐"
                :disabled="generating"
                @change="onPlanChange"
              />
              <span class="text-xs text-gray-500 dark:text-gray-400">
                兑换后用户会直接切到这个套餐，配额按套餐配置给
              </span>
            </div>

            <div class="grid grid-cols-2 gap-3">
              <BaseInput v-model="form.days" type="number" min="1" label="有效天数" :disabled="generating" hint="默认跟随套餐，可覆盖" />
              <BaseInput v-model="form.count" type="number" min="1" max="200" label="生成数量" :disabled="generating" hint="一次最多 200 张" />
            </div>

            <BaseInput
              v-model="form.priceYuan"
              type="number"
              min="0"
              step="0.01"
              label="实收单价（元）"
              :disabled="generating"
              hint="默认套餐价；填 0 表示赠送。兑换时按这个金额计入收入"
            />

            <BaseInput v-model="form.expiresDate" type="date" label="码有效期（可选）" :disabled="generating" :hint="expiresHint" />

            <BaseInput v-model="form.note" label="备注（可选）" placeholder="例如：双十一代理张三 100 张" :disabled="generating" />

            <p v-if="selectedPlan" class="rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600 dark:bg-gray-800/60 dark:text-gray-400">
              本批将生成 {{ Number(form.count) || 0 }} 张「{{ selectedPlan.label }}」{{ Number(form.days) || 0 }} 天激活码，
              实收 ¥{{ (Number(form.priceYuan) || 0).toFixed(2) }}/张。
            </p>

            <p v-if="formError" role="alert" class="text-sm text-red-600 dark:text-red-400">
              {{ formError }}
            </p>
          </div>

          <footer class="flex shrink-0 items-center justify-end gap-2 border-t border-gray-200 px-5 py-3 dark:border-gray-700">
            <BaseButton variant="ghost" :disabled="generating" @click="drawerOpen = false">
              取消
            </BaseButton>
            <BaseButton variant="primary" :loading="generating" :disabled="!plans.length" @click="submitGenerate">
              生成
            </BaseButton>
          </footer>
        </aside>
      </div>
    </Teleport>

    <!-- 生成结果 -->
    <Teleport to="body">
      <div v-if="generated" class="fixed inset-0 z-[9999] flex items-center justify-center p-4">
        <div class="absolute inset-0 bg-gray-950/45 backdrop-blur-sm" @click="generated = null" />
        <div class="relative max-h-[80vh] max-w-lg w-full flex flex-col border border-gray-200 rounded-xl bg-white shadow-2xl dark:border-gray-700 dark:bg-gray-900" role="dialog" aria-modal="true">
          <header class="flex shrink-0 items-start justify-between border-b border-gray-200 px-5 py-3 dark:border-gray-700">
            <div>
              <h2 class="text-base text-gray-900 font-bold dark:text-gray-100">
                生成成功
              </h2>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                批次 {{ generated.batchId }} · 共 {{ generated.items.length }} 张，请及时复制或导出
              </p>
            </div>
            <button
              type="button"
              aria-label="关闭"
              class="h-9 w-9 flex items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800"
              @click="generated = null"
            >
              <div class="i-carbon-close" />
            </button>
          </header>
          <div class="min-h-0 flex-1 overflow-y-auto px-5 py-3">
            <div class="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <button
                v-for="item in generated.items"
                :key="item.code"
                type="button"
                class="rounded-lg bg-gray-50 px-2.5 py-1.5 text-left text-xs text-gray-800 font-mono dark:bg-gray-800 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
                @click="copyText(item.code, '已复制')"
              >
                {{ item.code }}
              </button>
            </div>
          </div>
          <footer class="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-gray-200 px-5 py-3 dark:border-gray-700">
            <BaseButton variant="secondary" size="sm" @click="copyGeneratedAll">
              <div class="i-carbon-copy mr-1.5" />
              复制全部
            </BaseButton>
            <BaseButton variant="secondary" size="sm" :loading="exporting" @click="exportCsv(generated.batchId)">
              <div class="i-carbon-download mr-1.5" />
              导出本批
            </BaseButton>
            <BaseButton variant="primary" size="sm" @click="generated = null">
              完成
            </BaseButton>
          </footer>
        </div>
      </div>
    </Teleport>
  </div>
</template>
