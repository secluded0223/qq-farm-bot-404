<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { useToastStore } from '@/stores/toast'

/**
 * 套餐与价格管理（仅平台管理员）。
 *
 * 整张套餐表存在 data/plans.json，这个页面就是它的编辑器。
 * 开源项目给别人用时不用改代码：加一档、改价、下架都在这里点几下。
 *
 * 两条规则来自后端，页面只负责提示：
 * - key 是 tenants.plan 的关联键，创建后不能改；
 * - 有用户在用的套餐不能删，只能下架。
 */
interface PlanRow {
  key: string
  label: string
  maxAccounts: number
  price: number | null
  durationDays: number
  description: string
  enabled: boolean
  sort: number
  tenantCount: number
}

const toast = useToastStore()

const plans = ref<PlanRow[]>([])
const loading = ref(false)

const drawerOpen = ref(false)
const editing = ref<PlanRow | null>(null)
const saving = ref(false)
const formError = ref('')

const isEdit = computed(() => !!editing.value)

// 表单状态：价格在界面上用「元」，落库仍是「分」。
const form = ref({
  key: '',
  label: '',
  maxAccounts: 3,
  priceYuan: '',
  durationDays: 30,
  description: '',
  enabled: true,
  sort: 10,
})

const pricedCount = computed(() => plans.value.filter(item => item.enabled && Number(item.price) > 0).length)

async function loadPlans() {
  loading.value = true
  try {
    const { data } = await api.get('/api/plans')
    if (data?.ok)
      plans.value = data.data || []
  }
  catch {
    plans.value = []
  }
  finally {
    loading.value = false
  }
}

function formatPrice(price: number | null) {
  if (price === null || price === undefined)
    return '未定价'
  return `¥${(price / 100).toFixed(2)}`
}

function openCreate() {
  editing.value = null
  formError.value = ''
  const nextSort = plans.value.length ? Math.max(...plans.value.map(item => item.sort || 0)) + 10 : 10
  form.value = {
    key: '',
    label: '',
    maxAccounts: 3,
    priceYuan: '',
    durationDays: 30,
    description: '',
    enabled: true,
    sort: nextSort,
  }
  drawerOpen.value = true
}

function openEdit(row: PlanRow) {
  editing.value = row
  formError.value = ''
  form.value = {
    key: row.key,
    label: row.label,
    maxAccounts: row.maxAccounts,
    priceYuan: row.price === null || row.price === undefined ? '' : (row.price / 100).toFixed(2),
    durationDays: row.durationDays,
    description: row.description || '',
    enabled: row.enabled,
    sort: row.sort,
  }
  drawerOpen.value = true
}

async function submit() {
  formError.value = ''
  const key = form.value.key.trim().toLowerCase()
  const label = form.value.label.trim()

  if (!isEdit.value && !/^[a-z][a-z0-9_-]{1,23}$/.test(key)) {
    formError.value = '套餐标识需为 2–24 位，小写字母开头，可含数字、下划线、短横线'
    return
  }
  if (!label) {
    formError.value = '请填写套餐名称'
    return
  }
  const maxAccounts = Number(form.value.maxAccounts)
  if (!Number.isInteger(maxAccounts) || maxAccounts < 1) {
    formError.value = '账号数需为大于 0 的整数'
    return
  }
  const durationDays = Number(form.value.durationDays)
  if (!Number.isInteger(durationDays) || durationDays < 1) {
    formError.value = '有效期需为大于 0 的整数天'
    return
  }
  // 空字符串 = 未定价（null），0 元也要能填，所以不能直接用 Number('')。
  const priceText = String(form.value.priceYuan).trim()
  let price: number | null = null
  if (priceText !== '') {
    const yuan = Number(priceText)
    if (!Number.isFinite(yuan) || yuan < 0) {
      formError.value = '价格需为不小于 0 的数字，留空表示未定价'
      return
    }
    price = Math.round(yuan * 100)
  }

  const payload: any = {
    label,
    maxAccounts,
    price,
    durationDays,
    description: form.value.description.trim(),
    enabled: form.value.enabled,
    sort: Number(form.value.sort) || 0,
  }

  saving.value = true
  try {
    const { data } = isEdit.value
      ? await api.patch(`/api/plans/${encodeURIComponent(editing.value!.key)}`, payload)
      : await api.post('/api/plans', { ...payload, key })
    if (!data?.ok)
      throw new Error(data?.error || '保存失败')
    toast.success(isEdit.value ? '套餐已更新' : '套餐已创建')
    drawerOpen.value = false
    await loadPlans()
  }
  catch (error: any) {
    formError.value = String(error?.response?.data?.error || error?.message || '保存失败')
  }
  finally {
    saving.value = false
  }
}

async function toggleEnabled(row: PlanRow) {
  try {
    const { data } = await api.patch(`/api/plans/${encodeURIComponent(row.key)}`, { enabled: !row.enabled })
    if (!data?.ok)
      throw new Error(data?.error || '操作失败')
    toast.success(row.enabled ? '已下架，购买页不再展示' : '已上架')
    await loadPlans()
  }
  catch (error: any) {
    toast.error(String(error?.response?.data?.error || error?.message || '操作失败'))
  }
}

async function removePlan(row: PlanRow) {
  if (!window.confirm(`确定删除套餐「${row.label}」？此操作不可撤销。`))
    return
  try {
    const { data } = await api.delete(`/api/plans/${encodeURIComponent(row.key)}`)
    if (!data?.ok)
      throw new Error(data?.error || '删除失败')
    toast.success('套餐已删除')
    await loadPlans()
  }
  catch (error: any) {
    toast.error(String(error?.response?.data?.error || error?.message || '删除失败'))
  }
}

onMounted(loadPlans)
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-col gap-3 border border-gray-200 rounded-lg bg-white p-4 shadow sm:flex-row sm:items-center sm:justify-between dark:border-gray-700 dark:bg-gray-800">
      <div>
        <h2 class="text-lg text-gray-900 font-bold dark:text-gray-100">
          套餐与价格
        </h2>
        <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
          套餐表存在 data/plans.json，这里改完立即生效。等级按价格从低到高自动判定：用户可以补差价升级，不能降级。
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <BaseButton variant="primary" size="sm" @click="openCreate">
          <div class="i-carbon-add mr-1.5" />
          新建套餐
        </BaseButton>
        <BaseButton variant="secondary" size="sm" :loading="loading" @click="loadPlans">
          <div class="i-carbon-renew mr-1.5" />
          刷新
        </BaseButton>
      </div>
    </div>

    <p
      v-if="!loading && !pricedCount"
      class="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900/60"
    >
      还没有套餐配了价格，用户点订阅只会看到「支付通道尚未接入」。填上价格并配好支付渠道后即可收款。
    </p>

    <div class="overflow-x-auto border border-gray-200 rounded-lg bg-white shadow dark:border-gray-700 dark:bg-gray-800">
      <table class="min-w-[860px] w-full text-sm">
        <thead class="border-b border-gray-200 text-left text-xs text-gray-500 dark:border-gray-700 dark:text-gray-400">
          <tr>
            <th class="px-4 py-2.5 font-medium">
              套餐
            </th>
            <th class="px-4 py-2.5 font-medium">
              账号数
            </th>
            <th class="px-4 py-2.5 font-medium">
              价格
            </th>
            <th class="px-4 py-2.5 font-medium">
              有效期
            </th>
            <th class="px-4 py-2.5 font-medium">
              在用用户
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
            v-for="row in plans"
            :key="row.key"
            class="border-b border-gray-100 last:border-0 dark:border-gray-700/60 hover:bg-gray-50/70 dark:hover:bg-gray-700/30"
          >
            <td class="px-4 py-3">
              <div class="text-gray-900 font-medium dark:text-gray-100">
                {{ row.label }}
              </div>
              <div class="mt-0.5 text-xs text-gray-500 font-mono dark:text-gray-400">
                {{ row.key }}
              </div>
              <div v-if="row.description" class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                {{ row.description }}
              </div>
            </td>
            <td class="px-4 py-3 text-gray-700 dark:text-gray-300">
              {{ row.maxAccounts }} 个
            </td>
            <td class="px-4 py-3">
              <span :class="row.price === null ? 'text-gray-400 dark:text-gray-500' : 'text-gray-900 font-medium dark:text-gray-100'">
                {{ formatPrice(row.price) }}
              </span>
            </td>
            <td class="px-4 py-3 text-gray-700 dark:text-gray-300">
              {{ row.durationDays }} 天
            </td>
            <td class="px-4 py-3 text-gray-700 dark:text-gray-300">
              {{ row.tenantCount }}
            </td>
            <td class="px-4 py-3">
              <span
                class="inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium ring-1"
                :class="row.enabled
                  ? 'bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900/60'
                  : 'bg-gray-100 text-gray-600 ring-gray-200 dark:bg-gray-700/60 dark:text-gray-300 dark:ring-gray-600'"
              >
                {{ row.enabled ? '已上架' : '已下架' }}
              </span>
            </td>
            <td class="px-4 py-3">
              <div class="flex flex-wrap items-center justify-end gap-1">
                <button type="button" class="rounded px-2 py-1 text-xs hover:bg-gray-100 dark:hover:bg-gray-700" @click="openEdit(row)">
                  编辑
                </button>
                <button
                  type="button"
                  class="rounded px-2 py-1 text-xs hover:bg-gray-100 dark:hover:bg-gray-700"
                  :class="row.enabled ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'"
                  @click="toggleEnabled(row)"
                >
                  {{ row.enabled ? '下架' : '上架' }}
                </button>
                <button
                  type="button"
                  class="rounded px-2 py-1 text-xs text-red-600 disabled:cursor-not-allowed hover:bg-gray-100 dark:text-red-400 disabled:opacity-40 dark:hover:bg-gray-700"
                  :disabled="row.tenantCount > 0"
                  :title="row.tenantCount > 0 ? `还有 ${row.tenantCount} 个用户在用，只能下架` : '删除套餐'"
                  @click="removePlan(row)"
                >
                  删除
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="!loading && !plans.length" class="px-4 py-8 text-center text-sm text-gray-500 dark:text-gray-400">
        还没有套餐，点「新建套餐」加一档
      </p>
    </div>

    <!-- 编辑抽屉 -->
    <Teleport to="body">
      <div v-if="drawerOpen" class="fixed inset-0 z-[9999] flex justify-end">
        <div class="absolute inset-0 bg-gray-950/45 backdrop-blur-sm" @click="drawerOpen = false" />
        <aside
          class="relative h-full max-w-md w-full flex flex-col border-l border-gray-200 bg-white shadow-2xl dark:border-gray-700 dark:bg-gray-900"
          role="dialog"
          aria-modal="true"
          :aria-label="isEdit ? '编辑套餐' : '新建套餐'"
        >
          <header class="flex shrink-0 items-center justify-between border-b border-gray-200 px-5 py-3 dark:border-gray-700">
            <div>
              <h2 class="text-base text-gray-900 font-bold dark:text-gray-100">
                {{ isEdit ? '编辑套餐' : '新建套餐' }}
              </h2>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                {{ isEdit ? '标识创建后不可修改，改了会让老用户失去套餐' : '标识是关联键，创建后不能改' }}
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
            <BaseInput
              v-model="form.key"
              label="套餐标识"
              placeholder="例如 plus、pro、yearly"
              :disabled="saving || isEdit"
              hint="小写字母开头，2–24 位，可含数字、下划线、短横线"
            />
            <BaseInput v-model="form.label" label="套餐名称" placeholder="例如 Plus、年卡" :disabled="saving" />
            <div class="grid grid-cols-2 gap-3">
              <BaseInput v-model="form.maxAccounts" type="number" min="1" label="可挂账号数" :disabled="saving" />
              <BaseInput v-model="form.durationDays" type="number" min="1" label="有效期（天）" :disabled="saving" />
            </div>
            <BaseInput
              v-model="form.priceYuan"
              label="价格（元）"
              placeholder="留空表示未定价"
              hint="留空时购买页显示「待定价」，用户点购买会提示联系管理员开通"
              :disabled="saving"
            />
            <BaseInput v-model="form.description" label="一句话卖点" placeholder="例如：适合只挂一两个号自己玩" :disabled="saving" />
            <div class="grid grid-cols-2 gap-3">
              <BaseInput v-model="form.sort" type="number" label="排序" hint="数字小的排前面" :disabled="saving" />
              <div class="flex flex-col gap-1.5">
                <span class="text-sm text-gray-700 font-medium dark:text-gray-300">上架状态</span>
                <label class="flex cursor-pointer items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
                  <input v-model="form.enabled" type="checkbox" class="h-4 w-4 accent-[var(--theme-primary)]" :disabled="saving">
                  在购买页展示
                </label>
                <span class="text-xs text-gray-500 dark:text-gray-400">下架不影响已订阅的用户</span>
              </div>
            </div>

            <p v-if="formError" role="alert" class="text-sm text-red-600 dark:text-red-400">
              {{ formError }}
            </p>
          </div>

          <footer class="flex shrink-0 items-center justify-end gap-2 border-t border-gray-200 px-5 py-3 dark:border-gray-700">
            <BaseButton variant="ghost" :disabled="saving" @click="drawerOpen = false">
              取消
            </BaseButton>
            <BaseButton variant="primary" :loading="saving" @click="submit">
              {{ isEdit ? '保存' : '创建' }}
            </BaseButton>
          </footer>
        </aside>
      </div>
    </Teleport>
  </div>
</template>
