<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import api from '@/api'
import TenantDrawer from '@/components/admin/TenantDrawer.vue'
import TenantPlanBadge from '@/components/admin/TenantPlanBadge.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import { useToastStore } from '@/stores/toast'

/**
 * 用户管理（仅平台管理员）。
 *
 * 这里是控制面：新建、改套餐、重置密码、停用。
 * 账号本身的增删仍在「设置 → 账号管理」里按用户身份操作。
 *
 * 停用与到期是两回事：停用会立刻吊销令牌、断 socket、停全部 worker，
 * 用于违规/欠费这类需要马上掐断的场景；到期只是只读，宽限期结束才停 worker。
 */
interface TenantRow {
  id: string
  name: string
  username: string
  plan: string
  status: string
  maxAccounts: number
  accountCount: number
  subscribed: boolean
  /** 用户挂着的套餐在 plans.json 里已经不存在（被删了）。 */
  planMissing?: boolean
  expiresAt: number | null
  graceDays: number
  isExpired: boolean
  isInGrace: boolean
  overQuota: boolean
  createdAt: number
}

const toast = useToastStore()
const router = useRouter()

const tenants = ref<TenantRow[]>([])
const plans = ref<{ key: string, label: string, maxAccounts: number }[]>([])
const loading = ref(false)
const keyword = ref('')
const statusFilter = ref('')

const drawerOpen = ref(false)
const drawerTenant = ref<any>(null)
const drawerSaving = ref(false)
const drawerError = ref('')

// 详情走独立页面，列表这边只管跳转

const statusOptions = [
  { label: '全部状态', value: '' },
  { label: '正常', value: 'active' },
  { label: '待激活', value: 'pending' },
  { label: '已停用', value: 'disabled' },
]

const planLabelMap = computed(() => {
  const map: Record<string, string> = {}
  for (const item of plans.value)
    map[item.key] = item.label
  return map
})

async function loadPlans() {
  if (plans.value.length)
    return
  try {
    const { data } = await api.get('/api/tenants/plans')
    if (data?.ok)
      plans.value = data.data || []
  }
  catch {
    // 套餐拉不到不影响列表展示，徽标会退化成原始 key。
  }
}

async function loadTenants() {
  loading.value = true
  try {
    const { data } = await api.get('/api/tenants', {
      params: { q: keyword.value.trim() || undefined, status: statusFilter.value || undefined },
    })
    if (data?.ok)
      tenants.value = data.data || []
  }
  catch {
    tenants.value = []
  }
  finally {
    loading.value = false
  }
}

function formatDate(timestamp: number | null) {
  if (!timestamp)
    return '长期有效'
  return new Date(timestamp).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
}

function expiryText(row: TenantRow) {
  if (!row.expiresAt)
    return '长期有效'
  if (!row.isExpired)
    return formatDate(row.expiresAt)
  return row.isInGrace ? `${formatDate(row.expiresAt)}（宽限期）` : `${formatDate(row.expiresAt)}（已到期）`
}

function expiryClass(row: TenantRow) {
  if (!row.expiresAt)
    return 'text-gray-500 dark:text-gray-400'
  if (row.isExpired)
    return 'text-red-600 dark:text-red-400 font-medium'
  const days = Math.ceil((row.expiresAt - Date.now()) / 86_400_000)
  if (days <= 7)
    return 'text-amber-600 dark:text-amber-400 font-medium'
  return 'text-gray-600 dark:text-gray-300'
}

function quotaText(row: TenantRow) {
  // 未订阅没有配额概念，显示 0/0 会让人以为「配额用完了」。
  if (!row.plan)
    return '—'
  if (row.maxAccounts === -1)
    return `${row.accountCount} / 不限`
  return `${row.accountCount} / ${row.maxAccounts}`
}

function statusText(row: TenantRow) {
  if (row.status === 'disabled')
    return '已停用'
  if (row.status === 'pending')
    return '待激活'
  if (row.isExpired)
    return '已到期'
  return '正常'
}

function statusClass(row: TenantRow) {
  if (row.status === 'disabled')
    return 'bg-gray-100 text-gray-600 ring-gray-200 dark:bg-gray-700/60 dark:text-gray-300 dark:ring-gray-600'
  if (row.status === 'pending')
    return 'bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900/60'
  if (row.isExpired)
    return 'bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900/60'
  return 'bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900/60'
}

function openCreate() {
  drawerTenant.value = null
  drawerError.value = ''
  drawerOpen.value = true
}

function openEdit(row: TenantRow) {
  drawerTenant.value = { ...row }
  drawerError.value = ''
  drawerOpen.value = true
}

function openDetail(row: TenantRow) {
  router.push({ name: 'tenantDetail', params: { id: row.id } })
}

async function handleSubmit(payload: any) {
  drawerSaving.value = true
  drawerError.value = ''
  try {
    const isEdit = !!drawerTenant.value?.id
    const { data } = isEdit
      ? await api.patch(`/api/tenants/${drawerTenant.value.id}`, payload)
      : await api.post('/api/tenants', payload)
    if (!data?.ok)
      throw new Error(data?.error || '保存失败')
    toast.success(isEdit ? '用户已更新' : '用户已创建')
    drawerOpen.value = false
    await loadTenants()
  }
  catch (error: any) {
    drawerError.value = String(error?.response?.data?.error || error?.message || '保存失败')
  }
  finally {
    drawerSaving.value = false
  }
}

async function toggleStatus(row: TenantRow) {
  const next = row.status === 'disabled' ? 'active' : 'disabled'
  if (next === 'disabled' && !window.confirm(`停用后「${row.name}」将立即退出登录且无法再登录，确定继续？`))
    return
  try {
    const { data } = await api.patch(`/api/tenants/${row.id}`, { status: next })
    if (!data?.ok)
      throw new Error(data?.error || '操作失败')
    toast.success(next === 'disabled' ? '已停用该用户' : '已恢复该用户')
    await loadTenants()
  }
  catch (error: any) {
    toast.error(String(error?.response?.data?.error || error?.message || '操作失败'))
  }
}

// ---- 重置密码 ----
// 固定重置成平台临时密码，管理员不用自己想强密码；强度要求交给「下次登录强制改密」。
// 密码值由后端下发，避免前后端各写一份对不上。
const passwordModal = ref(false)
const passwordTarget = ref<TenantRow | null>(null)
const passwordSaving = ref(false)
const defaultPassword = ref('123456')

async function loadDefaultPassword() {
  try {
    const { data } = await api.get('/api/tenants/defaults')
    if (data?.ok && data.data?.defaultPassword)
      defaultPassword.value = String(data.data.defaultPassword)
  }
  catch {
    // 拿不到就沿用兜底值，不影响重置本身
  }
}

function openPassword(row: TenantRow) {
  passwordTarget.value = row
  passwordModal.value = true
  void loadDefaultPassword()
}

async function submitPassword() {
  if (!passwordTarget.value)
    return
  passwordSaving.value = true
  try {
    const { data } = await api.post(`/api/tenants/${passwordTarget.value.id}/password`)
    if (!data?.ok)
      throw new Error(data?.error || '重置失败')
    if (data.data?.password)
      defaultPassword.value = String(data.data.password)
    toast.success(`密码已重置为 ${defaultPassword.value}，该用户的登录状态已全部失效`)
    passwordModal.value = false
  }
  catch (error: any) {
    toast.error(String(error?.response?.data?.error || error?.message || '重置失败'))
  }
  finally {
    passwordSaving.value = false
  }
}

// ---- 一键开通 / 手工补单 ----
// 用户线下转账、或者管理员想先给人试用时用：选套餐直接开通，不经过支付回调。
// 比编辑抽屉多的能力是「按套餐时长自动算到期日」和「续费顺延」，所以单独保留。
const activateModal = ref(false)
const activateTarget = ref<TenantRow | null>(null)
const activatePlan = ref('')
const activateExtend = ref(true)
const activateSaving = ref(false)

const activateOptions = computed(() => plans.value
  .filter(item => item.key)
  .map(item => ({ label: `${item.label}（${item.maxAccounts} 个账号）`, value: item.key })))

function openActivate(row: TenantRow) {
  activateTarget.value = row
  activatePlan.value = row.plan || plans.value[0]?.key || ''
  // 已经在订阅中的人默认按「续费顺延」，未订阅的从现在开始算。
  activateExtend.value = !!row.plan
  activateModal.value = true
}

async function submitActivate() {
  if (!activateTarget.value || !activatePlan.value) {
    toast.warning('请选择套餐')
    return
  }
  activateSaving.value = true
  try {
    const { data } = await api.post(`/api/tenants/${activateTarget.value.id}/activate`, {
      plan: activatePlan.value,
      extend: activateExtend.value,
    })
    if (!data?.ok)
      throw new Error(data?.error || '开通失败')
    toast.success('已开通套餐')
    activateModal.value = false
    await loadTenants()
  }
  catch (error: any) {
    toast.error(String(error?.response?.data?.error || error?.message || '开通失败'))
  }
  finally {
    activateSaving.value = false
  }
}

onMounted(async () => {
  await loadPlans()
  await loadTenants()
})
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-col gap-3 border border-gray-200 rounded-lg bg-white p-4 shadow sm:flex-row sm:items-center sm:justify-between dark:border-gray-700 dark:bg-gray-800">
      <div>
        <h2 class="text-lg text-gray-900 font-bold dark:text-gray-100">
          用户管理
        </h2>
        <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
          平台发账号密码，用户登录后在「套餐」页自己选套餐。账号配额随套餐变化，套餐在「套餐」页维护。
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <BaseButton variant="primary" size="sm" @click="openCreate">
          <div class="i-carbon-add mr-1.5" />
          新建用户
        </BaseButton>
        <BaseButton variant="secondary" size="sm" :loading="loading" @click="loadTenants">
          <div class="i-carbon-renew mr-1.5" />
          刷新
        </BaseButton>
      </div>
    </div>

    <div class="flex flex-col gap-2 border border-gray-200 rounded-lg bg-white p-3 shadow sm:flex-row sm:items-end dark:border-gray-700 dark:bg-gray-800">
      <div class="flex-1">
        <BaseInput v-model="keyword" placeholder="搜索用户名称或账号" clearable @keyup.enter="loadTenants" @clear="loadTenants" />
      </div>
      <div class="w-full sm:w-44">
        <BaseSelect v-model="statusFilter" :options="statusOptions" @change="loadTenants" />
      </div>
      <BaseButton variant="secondary" size="sm" @click="loadTenants">
        查询
      </BaseButton>
    </div>

    <div class="overflow-x-auto border border-gray-200 rounded-lg bg-white shadow dark:border-gray-700 dark:bg-gray-800">
      <table class="min-w-[900px] w-full text-sm">
        <thead class="border-b border-gray-200 text-left text-xs text-gray-500 dark:border-gray-700 dark:text-gray-400">
          <tr>
            <th class="px-4 py-2.5 font-medium">
              用户
            </th>
            <th class="px-4 py-2.5 font-medium">
              套餐
            </th>
            <th class="px-4 py-2.5 font-medium">
              账号
            </th>
            <th class="px-4 py-2.5 font-medium">
              到期
            </th>
            <th class="px-4 py-2.5 font-medium">
              状态
            </th>
            <th class="px-4 py-2.5 text-right font-medium">
              操作
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in tenants"
            :key="row.id"
            class="border-b border-gray-100 last:border-0 dark:border-gray-700/60 hover:bg-gray-50/70 dark:hover:bg-gray-700/30"
          >
            <td class="px-4 py-3">
              <div class="text-gray-900 font-medium dark:text-gray-100">
                {{ row.name }}
              </div>
              <div class="mt-0.5 text-xs text-gray-500 font-mono dark:text-gray-400">
                {{ row.username }}
              </div>
            </td>
            <td class="px-4 py-3">
              <!--
                有套餐 → 显示套餐标签（套餐被删时补一个「已失效」）；
                没有套餐 → 显示「未订阅」。
                这里的 v-else 必须挂在「有套餐」的 template 上：挂到内层
                「已失效」的 v-if 上会让每个正常订阅的用户都多出一个「未订阅」。
              -->
              <template v-if="row.plan">
                <TenantPlanBadge :plan="row.plan" :label="planLabelMap[row.plan]" size="md" />
                <span v-if="row.planMissing" class="ml-1 text-[10px] text-red-500">已失效</span>
              </template>
              <span
                v-else
                class="inline-flex items-center rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-500 font-bold ring-1 ring-gray-200 dark:bg-gray-700/60 dark:text-gray-300 dark:ring-gray-600"
              >
                未订阅
              </span>
            </td>
            <td class="px-4 py-3">
              <span :class="row.overQuota ? 'text-red-600 dark:text-red-400 font-medium' : 'text-gray-700 dark:text-gray-300'">
                {{ quotaText(row) }}
              </span>
              <span v-if="row.overQuota" class="ml-1 text-xs text-red-500">超限</span>
            </td>
            <td class="px-4 py-3 text-xs" :class="expiryClass(row)">
              {{ expiryText(row) }}
            </td>
            <td class="px-4 py-3">
              <span class="inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium ring-1" :class="statusClass(row)">
                {{ statusText(row) }}
              </span>
            </td>
            <td class="px-4 py-3">
              <div class="flex flex-wrap items-center justify-end gap-1">
                <button
                  type="button"
                  class="rounded px-2 py-1 text-xs font-medium hover:bg-gray-100 dark:hover:bg-gray-700"
                  title="查看该用户的套餐、到期与名下游戏账号"
                  @click="openDetail(row)"
                >
                  用户详情
                </button>
                <button type="button" class="rounded px-2 py-1 text-xs hover:bg-gray-100 dark:hover:bg-gray-700" @click="openEdit(row)">
                  编辑
                </button>
                <button
                  type="button"
                  class="rounded px-2 py-1 text-xs text-emerald-600 hover:bg-gray-100 dark:text-emerald-400 dark:hover:bg-gray-700"
                  title="不经过支付，直接给该用户开通套餐"
                  @click="openActivate(row)"
                >
                  开通
                </button>
                <button type="button" class="rounded px-2 py-1 text-xs hover:bg-gray-100 dark:hover:bg-gray-700" @click="openPassword(row)">
                  重置密码
                </button>
                <button
                  type="button"
                  class="rounded px-2 py-1 text-xs hover:bg-gray-100 dark:hover:bg-gray-700"
                  :class="row.status === 'disabled' ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'"
                  @click="toggleStatus(row)"
                >
                  {{ row.status === 'disabled' ? '恢复' : '停用' }}
                </button>
              </div>
            </td>
          </tr>
          <tr v-if="!tenants.length">
            <td colspan="6" class="px-4 py-10 text-center text-sm text-gray-500 dark:text-gray-400">
              {{ loading ? '加载中…' : '暂无用户，点击右上角「新建用户」开始' }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <TenantDrawer
      :show="drawerOpen"
      :tenant="drawerTenant"
      :plans="plans"
      :saving="drawerSaving"
      :error="drawerError"
      @close="drawerOpen = false"
      @submit="handleSubmit"
    />

    <!-- 重置密码 -->
    <Teleport to="body">
      <div v-if="passwordModal" class="fixed inset-0 z-[9999] flex items-center justify-center p-4">
        <div class="absolute inset-0 bg-gray-950/45 backdrop-blur-sm" @click="passwordModal = false" />
        <div class="relative max-w-sm w-full border border-gray-200 rounded-xl bg-white p-5 shadow-2xl dark:border-gray-700 dark:bg-gray-900">
          <h3 class="text-base text-gray-900 font-bold dark:text-gray-100">
            重置登录密码
          </h3>
          <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
            将「{{ passwordTarget?.name }}」的密码重置为
            <code class="rounded bg-gray-200/70 px-1 py-0.5 text-gray-800 font-mono dark:bg-gray-700 dark:text-gray-200">{{ defaultPassword }}</code>，
            该用户的所有登录状态会立即失效，且下次登录必须修改密码。
          </p>
          <div class="mt-4 flex justify-end gap-2">
            <BaseButton variant="ghost" size="sm" @click="passwordModal = false">
              取消
            </BaseButton>
            <BaseButton variant="primary" size="sm" :loading="passwordSaving" @click="submitPassword">
              确认重置
            </BaseButton>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 一键开通 / 手工补单 -->
    <Teleport to="body">
      <div v-if="activateModal" class="fixed inset-0 z-[9999] flex items-center justify-center p-4">
        <div class="absolute inset-0 bg-gray-950/45 backdrop-blur-sm" @click="activateModal = false" />
        <div class="relative max-w-sm w-full border border-gray-200 rounded-xl bg-white p-5 shadow-2xl dark:border-gray-700 dark:bg-gray-900">
          <h3 class="text-base text-gray-900 font-bold dark:text-gray-100">
            开通套餐
          </h3>
          <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
            给「{{ activateTarget?.name }}」直接开通，不经过在线支付。用户线下转账后可以这样补单。
          </p>
          <div class="mt-3 space-y-3">
            <BaseSelect v-model="activatePlan" label="套餐" :options="activateOptions" placeholder="请选择套餐" />
            <label class="flex cursor-pointer items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
              <input v-model="activateExtend" type="checkbox" class="h-4 w-4 accent-[var(--theme-primary)]">
              在当前到期时间上顺延（续费）
            </label>
            <p class="text-xs text-gray-500 dark:text-gray-400">
              不勾选则从现在开始重新计算有效期，用于纠正到期时间。
            </p>
          </div>
          <div class="mt-4 flex justify-end gap-2">
            <BaseButton variant="ghost" size="sm" @click="activateModal = false">
              取消
            </BaseButton>
            <BaseButton variant="primary" size="sm" :loading="activateSaving" :disabled="!activatePlan" @click="submitActivate">
              确认开通
            </BaseButton>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
