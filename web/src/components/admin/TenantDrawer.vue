<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'

/**
 * 用户开通 / 编辑抽屉。
 *
 * 新建只收一个账号：密码由平台统一下发临时密码，用户首次登录必须改掉。
 * 用户名唯一性、套餐合法性、配额合法性全部由后端判定，这里不重复实现规则。
 */
interface TenantFormPayload {
  name?: string
  username?: string
  password?: string
  plan?: string | null
  maxAccounts?: number | null
  expiresAt?: number | null
  graceDays?: number
  status?: string
}

const props = defineProps<{
  show: boolean
  tenant: any | null
  plans: { key: string, label: string, maxAccounts: number }[]
  saving: boolean
  error: string
}>()

const emit = defineEmits<{
  close: []
  submit: [payload: TenantFormPayload]
}>()

const isEdit = computed(() => !!props.tenant?.id)

const name = ref('')
const username = ref('')
const plan = ref('plus')
const unlimited = ref(false)
const maxAccounts = ref(3)
const expiresDate = ref('')
// 与后端 DEFAULT_TENANT_GRACE_DAYS 保持一致：到期后只读 1 天，之后自动下线
const graceDays = ref(1)
const localError = ref('')
/** 平台统一临时密码，由后端下发，避免前端写死一份对不上。 */
const defaultPassword = ref('123456')

onMounted(async () => {
  try {
    const { data } = await api.get('/api/tenants/defaults')
    if (data?.ok && data.data?.defaultPassword)
      defaultPassword.value = String(data.data.defaultPassword)
  }
  catch {
    // 拉不到就用兜底文案，不影响开通流程。
  }
})

const planOptions = computed(() => [
  // 空值 = 未订阅：用户还没买套餐，配额 0，等他登录后自己选。
  { label: '未订阅（0 个账号）', value: '' },
  ...props.plans.map(item => ({
    label: `${item.label}（默认 ${item.maxAccounts} 个账号）`,
    value: item.key,
  })),
])

const unsubscribed = computed(() => !plan.value)

/** 时间戳 → date input 需要的 YYYY-MM-DD（按本地时区，避免差一天）。 */
function toDateInput(timestamp: number | null): string {
  if (!timestamp)
    return ''
  const date = new Date(timestamp)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function reset() {
  const tenant = props.tenant
  localError.value = ''
  if (tenant?.id) {
    name.value = String(tenant.name || '')
    username.value = String(tenant.username || '')
    plan.value = tenant.plan ? String(tenant.plan) : ''
    unlimited.value = Number(tenant.maxAccounts) === -1
    maxAccounts.value = Number(tenant.maxAccounts) === -1 ? 3 : Number(tenant.maxAccounts) || 0
    expiresDate.value = toDateInput(tenant.expiresAt ?? null)
    graceDays.value = Number.isFinite(Number(tenant.graceDays)) ? Number(tenant.graceDays) : 1
    return
  }
  name.value = ''
  username.value = ''
  plan.value = ''
  unlimited.value = false
  maxAccounts.value = 0
  expiresDate.value = ''
  graceDays.value = 1
}

watch(() => props.show, (visible) => {
  if (visible)
    reset()
})

// 改套餐时把配额带到该套餐默认值，除非用户勾了不限或手动改过。
watch(plan, (next) => {
  if (!next) {
    // 退回未订阅：配额必须归零，否则会出现「没套餐却还能加号」。
    unlimited.value = false
    maxAccounts.value = 0
    return
  }
  const found = props.plans.find(item => item.key === next)
  if (found && !unlimited.value)
    maxAccounts.value = found.maxAccounts
})

watch(unlimited, (value) => {
  if (value)
    return
  const found = props.plans.find(item => item.key === plan.value)
  if (found)
    maxAccounts.value = found.maxAccounts
})

function submit() {
  localError.value = ''

  // 新建只收账号：密码统一用平台临时密码，套餐等用户登录后自己买。
  // 管理员真要指定密码，可以开通后在列表里「重置密码」。
  if (!isEdit.value) {
    const trimmedUsername = username.value.trim()
    if (!/^[\w-]{3,32}$/.test(trimmedUsername)) {
      localError.value = '用户名需为 3–32 位字母、数字、下划线或短横线'
      return
    }
    emit('submit', {
      name: trimmedUsername,
      username: trimmedUsername,
    })
    return
  }

  const trimmedName = name.value.trim()
  if (!trimmedName) {
    localError.value = '请填写用户名称'
    return
  }
  emit('submit', {
    name: trimmedName,
    plan: plan.value || null,
    maxAccounts: unsubscribed.value ? 0 : (unlimited.value ? -1 : Number(maxAccounts.value) || null),
    expiresAt: expiresDate.value ? new Date(`${expiresDate.value}T23:59:59`).getTime() : null,
    graceDays: Number(graceDays.value) || 0,
  })
}
</script>

<template>
  <Teleport to="body">
    <div v-if="show" class="fixed inset-0 z-[9999] flex justify-end">
      <div class="absolute inset-0 bg-gray-950/45 backdrop-blur-sm" @click="emit('close')" />
      <aside
        class="relative h-full max-w-md w-full flex flex-col border-l border-gray-200 bg-white shadow-2xl dark:border-gray-700 dark:bg-gray-900"
        role="dialog"
        aria-modal="true"
        :aria-label="isEdit ? '编辑用户' : '新建用户'"
      >
        <header class="flex shrink-0 items-center justify-between border-b border-gray-200 px-5 py-3 dark:border-gray-700">
          <div>
            <h2 class="text-base text-gray-900 font-bold dark:text-gray-100">
              {{ isEdit ? '编辑用户' : '新建用户' }}
            </h2>
            <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
              {{ isEdit ? `ID ${tenant?.id} · ${tenant?.username}` : '只填账号即可，密码统一发放，套餐由用户自行购买' }}
            </p>
          </div>
          <button
            type="button"
            aria-label="关闭"
            class="h-9 w-9 flex items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800"
            @click="emit('close')"
          >
            <div class="i-carbon-close" />
          </button>
        </header>

        <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4 space-y-4">
          <!-- 新建：只填账号，密码由平台统一发 -->
          <template v-if="!isEdit">
            <BaseInput
              v-model="username"
              label="账号"
              placeholder="3–32 位字母、数字、下划线或短横线"
              autocomplete="off"
              :disabled="saving"
            />
            <div class="rounded-lg bg-gray-50 px-3 py-2.5 text-xs text-gray-600 space-y-1 dark:bg-gray-800/60 dark:text-gray-400">
              <p>
                初始密码 <code class="rounded bg-gray-200/70 px-1 py-0.5 text-gray-800 font-mono dark:bg-gray-700 dark:text-gray-200">{{ defaultPassword }}</code>，首次登录必须修改。
              </p>
              <p class="opacity-80">
                新用户默认「未订阅」：能登录、能看购买页，但加不了游戏号。用户在购买页选好套餐付款后自动开通。
              </p>
            </div>
          </template>

          <!-- 编辑：平台管理员手工调整 -->
          <template v-else>
            <BaseInput v-model="name" label="用户名称" placeholder="例如：老王农场" :disabled="saving" />

            <BaseSelect v-model="plan" label="套餐" :options="planOptions" :disabled="saving" />

            <div class="flex flex-col gap-1.5">
              <span class="text-sm text-gray-700 font-medium dark:text-gray-300">账号上限</span>
              <div class="flex items-center gap-3">
                <BaseInput
                  v-model="maxAccounts"
                  type="number"
                  min="1"
                  :disabled="saving || unlimited"
                />
                <label class="flex shrink-0 cursor-pointer items-center gap-1.5 text-sm text-gray-600 dark:text-gray-400">
                  <input v-model="unlimited" type="checkbox" class="h-4 w-4 accent-[var(--theme-primary)]" :disabled="saving">
                  不限
                </label>
              </div>
              <span class="text-xs text-gray-500 dark:text-gray-400">
                留空或勾选不限即不限制；降档不会自动删号，只限制同时运行的账号数。
              </span>
            </div>

            <div class="grid grid-cols-2 gap-3">
              <div class="flex flex-col gap-1.5">
                <span class="text-sm text-gray-700 font-medium dark:text-gray-300">到期日期</span>
                <input
                  v-model="expiresDate"
                  type="date"
                  :disabled="saving"
                  class="base-input w-full border border-gray-200 rounded-lg bg-white px-3 py-2 text-sm dark:border-gray-700 dark:bg-gray-800"
                >
                <span class="text-xs text-gray-500 dark:text-gray-400">留空表示长期有效</span>
              </div>
              <div class="flex flex-col gap-1.5">
                <span class="text-sm text-gray-700 font-medium dark:text-gray-300">宽限天数</span>
                <BaseInput v-model="graceDays" type="number" min="0" max="90" :disabled="saving" />
                <span class="text-xs text-gray-500 dark:text-gray-400">到期后仍可登录查看，宽限期结束后账号自动下线</span>
              </div>
            </div>
          </template>

          <p v-if="localError || error" role="alert" class="text-sm text-red-600 dark:text-red-400">
            {{ localError || error }}
          </p>
        </div>

        <footer class="flex shrink-0 items-center justify-end gap-2 border-t border-gray-200 px-5 py-3 dark:border-gray-700">
          <BaseButton variant="ghost" :disabled="saving" @click="emit('close')">
            取消
          </BaseButton>
          <BaseButton variant="primary" :loading="saving" @click="submit">
            {{ isEdit ? '保存' : '开通' }}
          </BaseButton>
        </footer>
      </aside>
    </div>
  </Teleport>
</template>
