<script setup lang="ts">
import { useStorage } from '@vueuse/core'
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { useAppStore } from '@/stores/app'
import { resetSessionState } from '@/stores/session'

const router = useRouter()
const appStore = useAppStore()
const tokenRef = useStorage('admin_token', '')

const username = ref('')
const password = ref('')
const confirmPassword = ref('')
const submitting = ref(false)
const errorMessage = ref('')

const brandTitle = computed(() => appStore.loginPageConfig.title || 'QQ农场智能助手')
const usernameError = computed(() => (username.value && username.value.trim().length < 3 ? '用户名至少 3 位' : ''))
const passwordError = computed(() => (password.value && password.value.length < 6 ? '密码至少 6 位' : ''))
const passwordMismatch = computed(() => !!confirmPassword.value && password.value !== confirmPassword.value)
const canSubmit = computed(() =>
  !submitting.value
  && username.value.trim().length >= 3
  && password.value.length >= 6
  && password.value === confirmPassword.value,
)

function failureMessage(error: any) {
  const payload = error?.response?.data
  const remainingMs = Number(payload?.remainingMs) || 0
  if (payload?.errorType === 'rate_limit')
    return `注册请求过于频繁，请在 ${Math.max(1, Math.ceil(remainingMs / 1000))} 秒后重试`
  return String(payload?.error || error?.message || '注册失败，请稍后重试')
}

async function submit() {
  if (!canSubmit.value)
    return
  submitting.value = true
  errorMessage.value = ''
  try {
    const { data } = await api.post('/api/register', {
      username: username.value.trim(),
      password: password.value,
    }, { skipErrorToast: true } as any)
    if (!data?.ok || !data?.data?.token)
      throw Object.assign(new Error(String(data?.error || '注册失败')), { response: { data } })

    tokenRef.value = data.data.token
    // 换号登录时上一个会话的内存状态必须丢掉，否则会短暂显示别人的数据。
    resetSessionState()
    // 新注册的账号是未订阅状态，直接送去套餐页，省得进去发现什么都点不了。
    await router.replace(data.data.mustSubscribe ? '/subscribe' : '/')
  }
  catch (error: any) {
    errorMessage.value = failureMessage(error)
  }
  finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="login-root h-full w-full overflow-auto" :style="{ color: 'var(--theme-text)' }">
    <div class="mx-auto max-w-md min-h-full flex flex-col justify-center gap-6 px-5 py-10">
      <header class="flex flex-col items-center gap-3 text-center">
        <div class="h-14 w-14 flex items-center justify-center overflow-hidden rounded-2xl shadow-sm ring-1 ring-white/40">
          <img src="/icon.png" :alt="`${brandTitle}图标`" class="h-full w-full object-cover">
        </div>
        <h1 class="text-xl font-bold sm:text-2xl">
          注册 {{ brandTitle }}
        </h1>
        <p class="text-sm" :style="{ color: 'var(--muted-text)' }">
          注册后需订阅套餐才能添加游戏账号
        </p>
      </header>

      <section class="ui-card-elevated rounded-2xl p-5 sm:p-6">
        <form class="flex flex-col gap-4" @submit.prevent="submit">
          <BaseInput
            v-model="username"
            label="用户名"
            autocomplete="username"
            placeholder="3–32 位字母、数字、下划线或短横线"
            :error="usernameError"
            :disabled="submitting"
          />
          <BaseInput
            v-model="password"
            type="password"
            label="密码"
            autocomplete="new-password"
            placeholder="请输入密码"
            hint="至少 6 位，需包含大写字母、小写字母、数字、符号中的至少两种"
            :error="passwordError"
            :disabled="submitting"
          />
          <BaseInput
            v-model="confirmPassword"
            type="password"
            label="确认密码"
            autocomplete="new-password"
            placeholder="请再次输入密码"
            :error="passwordMismatch ? '两次输入的密码不一致' : ''"
            :disabled="submitting"
          />

          <p v-if="errorMessage" role="alert" class="text-sm text-red-600 dark:text-red-400">
            {{ errorMessage }}
          </p>

          <BaseButton type="submit" :loading="submitting" :disabled="!canSubmit" block>
            注册并登录
          </BaseButton>
          <button
            type="button"
            class="text-sm"
            :style="{ color: 'var(--theme-primary)' }"
            @click="router.replace('/login')"
          >
            已有账号？去登录
          </button>
        </form>
      </section>
    </div>
  </div>
</template>

<style scoped>
.login-root {
  background: var(--app-bg);
}
</style>
