<script setup lang="ts">
import type { Account } from '@/stores/account'
import { storeToRefs } from 'pinia'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import api from '@/api'
import AccountCareerModal from '@/components/AccountCareerModal.vue'
import AccountModal from '@/components/AccountModal.vue'
import RemarkModal from '@/components/RemarkModal.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { getPlatformClass, getPlatformLabel, useAccountStore } from '@/stores/account'
import { logoutSession, resetSessionState } from '@/stores/session'
import { useStatusStore } from '@/stores/status'
import { useUserStore } from '@/stores/user'

/**
 * 右上角唯一的账号入口：用户身份 + 名下游戏账号 + 账户操作。
 *
 * 以前这里是两个按钮（游戏账号切换 / 用户菜单），两个下拉并排又挤又丑。
 * 现在合并成一个：上半部分是用户身份与游戏账号切换，下半部分是购买、改密、退出。
 */
const router = useRouter()
const accountStore = useAccountStore()
const statusStore = useStatusStore()
const userStore = useUserStore()
const { accounts, currentAccount } = storeToRefs(accountStore)
const { currentStatusReady, status } = storeToRefs(statusStore)

const showMenu = ref(false)
const showAccountModal = ref(false)
const showRemarkModal = ref(false)
const showCareerModal = ref(false)
const careerLoading = ref(false)
const careerError = ref('')
const careerProfile = ref<Record<string, any>>({})
const accountToEdit = ref<any>(null)
const failedAvatars = ref(new Set<string>())

const dropdownId = useId()
const menuSurface = ref<HTMLElement | null>(null)
const triggerRef = useTemplateRef<HTMLElement>('trigger')
const dropdownPos = ref({ top: 0, left: 0, width: 320, maxHeight: 480 })

function onScroll() {
  if (showMenu.value)
    updateDropdownPos()
}

function onResize() {
  if (showMenu.value)
    updateDropdownPos()
}

onMounted(() => {
  window.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', onResize)
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', onScroll, true)
  window.removeEventListener('resize', onResize)
})

// ---- 用户身份 ----
const userName = computed(() => userStore.tenantName || userStore.username || '未登录')
const userInitial = computed(() => userName.value.replace(/[()（）\s]/g, '').slice(0, 1) || '用')
const roleText = computed(() => {
  if (userStore.isPlatformAdmin)
    return '平台管理员'
  if (!userStore.isSubscribed)
    return '未购买套餐'
  return userStore.planLabel || '已订阅'
})

// ---- 游戏账号 ----
/** 租户配额：平台管理员或 maxAccounts=-1 时不限。 */
const quotaLimit = computed(() => userStore.accountLimit)
const quotaText = computed(() => {
  if (userStore.isPlatformAdmin || quotaLimit.value === -1)
    return ''
  return `${accounts.value.length}/${quotaLimit.value}`
})
const needsSubscription = computed(() => !userStore.isPlatformAdmin && !userStore.isSubscribed)
const atQuota = computed(() => {
  if (userStore.isPlatformAdmin || needsSubscription.value || quotaLimit.value === -1)
    return false
  return accounts.value.length >= quotaLimit.value
})
const addAccountTitle = computed(() => {
  if (needsSubscription.value)
    return '请先购买套餐'
  if (atQuota.value)
    return `已达账号上限（${quotaLimit.value} 个），请升级套餐`
  return '添加账号'
})

function cleanText(value: unknown) {
  return String(value || '').trim()
}

function liveAccountName() {
  if (!currentStatusReady.value)
    return ''
  const name = cleanText(status.value?.status?.name)
  return name && name !== '未登录' ? name : ''
}

function liveAccountAvatar() {
  if (!currentStatusReady.value)
    return ''
  return cleanText(
    status.value?.status?.avatar
    || status.value?.status?.avatarUrl
    || status.value?.status?.avatar_url,
  )
}

function accountDisplayName(acc?: Account | null) {
  if (!acc)
    return '未选择账号'

  const liveName = currentAccount.value?.id === acc.id ? liveAccountName() : ''
  const nick = cleanText(liveName || acc.nick)
  const remark = cleanText(acc.name)
  if (nick && remark && nick !== remark)
    return `${nick} (${remark})`
  if (nick)
    return nick
  if (remark)
    return remark
  return cleanText(acc.uin || acc.qq || acc.id) || '未选择账号'
}

function avatarSource(acc?: Account | null) {
  if (!acc)
    return ''
  const explicit = currentAccount.value?.id === acc.id
    ? cleanText(liveAccountAvatar() || acc.avatar)
    : cleanText(acc.avatar)
  if (explicit)
    return explicit
  const qq = cleanText(acc.uin || acc.qq)
  if (qq && /^\d+$/.test(qq))
    return `https://q1.qlogo.cn/g?b=qq&nk=${qq}&s=100`
  return ''
}

function avatarKey(acc?: Account | null) {
  return cleanText(acc?.id || acc?.uin || acc?.qq || acc?.wxid || '')
}

function shouldShowAvatar(acc?: Account | null) {
  const key = avatarKey(acc)
  return !!avatarSource(acc) && !!key && !failedAvatars.value.has(key)
}

function markAvatarFailed(acc?: Account | null) {
  const key = avatarKey(acc)
  if (!key)
    return
  const next = new Set(failedAvatars.value)
  next.add(key)
  failedAvatars.value = next
}

function avatarInitial(acc?: Account | null) {
  return accountDisplayName(acc).replace(/[()（）\s]/g, '').slice(0, 1) || '账'
}

async function loadCareer() {
  const accountId = cleanText(currentAccount.value?.id)
  if (!accountId)
    return
  careerLoading.value = true
  careerError.value = ''
  try {
    // 上游后端不再提供 /api/career，生涯汇总随 /api/lands 的 career 字段下发
    const { data } = await api.get('/api/lands', {
      headers: { 'x-account-id': accountId },
    })
    if (!data?.ok)
      throw new Error(data?.error || '生涯记录读取失败')
    const career = data?.data?.career
    if (!career || !Number(career.gid))
      throw new Error('当前账号暂无生涯记录')
    careerProfile.value = {
      gid: career.gid,
      name: career.name,
      level: career.level,
      totalHarvestCount: career.harvest,
      totalStealCount: career.steal,
    }
  }
  catch (error: any) {
    careerError.value = error?.response?.data?.error || error?.message || '生涯记录读取失败'
  }
  finally {
    careerLoading.value = false
  }
}

function openCareer() {
  if (!currentAccount.value)
    return
  closeMenu()
  showCareerModal.value = true
  loadCareer()
}

const displayName = computed(() => accountDisplayName(currentAccount.value))
const currentAvatarSrc = computed(() => avatarSource(currentAccount.value))

async function openMenu() {
  updateDropdownPos()
  showMenu.value = true
  await nextTick()
  updateDropdownPos()
  menuSurface.value?.querySelector<HTMLElement>('button')?.focus()
}

function closeMenu() {
  showMenu.value = false
  triggerRef.value?.focus()
}

function toggleMenu() {
  if (showMenu.value) {
    closeMenu()
    return
  }
  openMenu()
}

function updateDropdownPos() {
  const el = triggerRef.value
  if (!el)
    return

  const rect = el.getBoundingClientRect()
  const viewportGap = 8
  const width = Math.min(320, window.innerWidth - viewportGap * 2)
  const left = Math.min(
    Math.max(viewportGap, rect.right - width),
    window.innerWidth - width - viewportGap,
  )

  const top = Math.min(rect.bottom + viewportGap, Math.max(viewportGap, window.innerHeight - 200))
  dropdownPos.value = {
    top,
    maxHeight: Math.max(0, window.innerHeight - top - viewportGap),
    left,
    width,
  }
}

function onMenuFocusout(event: FocusEvent) {
  const next = event.relatedTarget as Node | null
  if (!menuSurface.value?.contains(next) && !triggerRef.value?.contains(next))
    showMenu.value = false
}

function selectAccount(acc: any) {
  accountStore.setCurrentAccount(acc)
  closeMenu()
}

function openAddAccount() {
  accountToEdit.value = null
  showAccountModal.value = true
  closeMenu()
}

function openRemarkModal(acc: any) {
  accountToEdit.value = acc
  showRemarkModal.value = true
  closeMenu()
}

async function handleAccountSaved() {
  await accountStore.fetchAccounts()
  showAccountModal.value = false
  showRemarkModal.value = false
  accountToEdit.value = null
}

// ---- 修改密码 ----
const passwordOpen = ref(false)
const oldPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const passwordSaving = ref(false)
const passwordError = ref('')

const passwordMismatch = computed(() => !!confirmPassword.value && newPassword.value !== confirmPassword.value)
const canSubmitPassword = computed(() =>
  !!oldPassword.value && !!newPassword.value && newPassword.value === confirmPassword.value && !passwordSaving.value)

function openPassword() {
  closeMenu()
  oldPassword.value = ''
  newPassword.value = ''
  confirmPassword.value = ''
  passwordError.value = ''
  passwordOpen.value = true
}

async function submitPassword() {
  if (!canSubmitPassword.value)
    return
  passwordSaving.value = true
  passwordError.value = ''
  try {
    const { data } = await api.post(
      '/api/user/change-password',
      { oldPassword: oldPassword.value, newPassword: newPassword.value },
      { skipErrorToast: true } as any,
    )
    if (!data?.ok)
      throw new Error(String(data?.error || '密码修改失败'))
    passwordOpen.value = false
    // 后端已吊销全部令牌，本地凭证与页面状态必须一起清掉。
    userStore.clearSession()
    resetSessionState()
    await nextTick()
    await router.replace({ name: 'login' })
  }
  catch (error: any) {
    passwordError.value = String(error?.response?.data?.error || error?.message || '密码修改失败')
  }
  finally {
    passwordSaving.value = false
  }
}

async function logout() {
  closeMenu()
  await logoutSession()
  await router.replace({ name: 'login' })
}
</script>

<template>
  <div class="relative shrink-0">
    <button
      ref="trigger"
      type="button"
      :aria-expanded="showMenu"
      :aria-controls="dropdownId"
      aria-label="用户与游戏账号菜单"
      class="max-w-[min(46vw,260px)] min-h-11 flex items-center gap-2 rounded-xl px-1.5 py-1 text-left transition sm:gap-2.5 hover:bg-gray-100/70 sm:px-2.5 sm:py-1.5 dark:hover:bg-gray-700/50"
      @keydown.escape="closeMenu"
      @click="toggleMenu"
    >
      <!-- 有当前游戏账号就显示它的头像，没有就显示用户首字母 -->
      <div class="h-9 w-9 flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-100 ring-1 ring-gray-200 dark:bg-gray-700 dark:ring-gray-600">
        <img
          v-if="currentAccount && shouldShowAvatar(currentAccount)"
          :src="currentAvatarSrc"
          :alt="displayName"
          class="h-full w-full object-cover"
          @error="markAvatarFailed(currentAccount)"
        >
        <span
          v-else-if="currentAccount"
          class="text-sm text-gray-500 font-semibold dark:text-gray-300"
        >
          {{ avatarInitial(currentAccount) }}
        </span>
        <span
          v-else
          class="h-full w-full flex items-center justify-center text-sm text-white font-semibold"
          :style="{ background: 'var(--theme-primary)' }"
        >
          {{ userInitial }}
        </span>
      </div>

      <div class="min-w-0 flex flex-col">
        <span class="w-full truncate text-sm text-gray-900 font-semibold dark:text-gray-100">
          {{ userName }}
        </span>
        <span class="w-full truncate text-xs text-gray-500 dark:text-gray-400">
          {{ currentAccount ? displayName : '未选择账号' }}
        </span>
      </div>

      <div
        class="i-carbon-chevron-down shrink-0 text-gray-400 transition-transform duration-200"
        :class="{ 'rotate-180': showMenu }"
      />
    </button>

    <Teleport to="body">
      <div
        v-if="showMenu"
        class="fixed inset-0 z-[9998] bg-transparent"
        @click="closeMenu"
      />

      <div
        v-if="showMenu"
        :id="dropdownId"
        ref="menuSurface"
        role="menu"
        aria-label="用户与游戏账号"
        class="account-menu-surface fixed z-[9999] overflow-y-auto border border-gray-200/70 rounded-xl bg-white/95 py-1 shadow-xl backdrop-blur-sm dark:border-gray-700/70 dark:bg-gray-900/95"
        :style="{ top: `${dropdownPos.top}px`, left: `${dropdownPos.left}px`, width: `${dropdownPos.width}px`, maxHeight: `${dropdownPos.maxHeight}px` }"
        @keydown.escape.stop.prevent="closeMenu"
        @focusout="onMenuFocusout"
      >
        <!-- 身份区 -->
        <div class="border-b border-gray-100 px-4 pb-2 pt-1.5 dark:border-gray-700/60">
          <div class="truncate text-sm text-gray-900 font-semibold dark:text-gray-100">
            {{ userName }}
          </div>
          <div class="mt-0.5 flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
            <span class="font-mono">{{ userStore.username }}</span>
            <span class="opacity-40">·</span>
            <span :class="userStore.isTenant && !userStore.isSubscribed ? 'text-amber-600 dark:text-amber-400' : ''">{{ roleText }}</span>
          </div>
        </div>

        <!-- 游戏账号 -->
        <div class="flex items-center justify-between px-4 pb-1 pt-2 text-xs text-gray-400 dark:text-gray-500">
          <span>游戏账号</span>
          <span v-if="quotaText" class="font-mono">{{ quotaText }}</span>
        </div>
        <div class="custom-scrollbar max-h-64 overflow-y-auto">
          <template v-if="accounts.length > 0">
            <div
              v-for="acc in accounts"
              :key="acc.id || acc.uin"
              class="w-full flex items-center gap-3 px-4 py-2 transition-colors hover:bg-gray-100/60 dark:hover:bg-gray-700/50"
              :style="{ backgroundColor: currentAccount?.id === acc.id ? 'color-mix(in srgb, var(--theme-primary) 10%, transparent)' : undefined }"
            >
              <button type="button" class="min-w-0 flex flex-1 items-center gap-3 text-left" :aria-label="`选择账号 ${accountDisplayName(acc)}`" :aria-pressed="currentAccount?.id === acc.id" @click="selectAccount(acc)">
                <div class="h-7 w-7 flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-200 dark:bg-gray-600">
                  <img
                    v-if="shouldShowAvatar(acc)"
                    :src="avatarSource(acc)"
                    :alt="accountDisplayName(acc)"
                    class="h-full w-full object-cover"
                    @error="markAvatarFailed(acc)"
                  >
                  <span v-else class="text-xs text-gray-500 font-semibold dark:text-gray-300">
                    {{ avatarInitial(acc) }}
                  </span>
                </div>
                <div class="min-w-0 flex flex-1 flex-col items-start">
                  <span class="w-full truncate text-left text-sm font-medium">
                    {{ accountDisplayName(acc) }}
                  </span>
                  <div class="flex items-center gap-1.5">
                    <span
                      v-if="getPlatformLabel(acc.platform)"
                      class="rounded px-1 py-0.2 text-xs font-medium leading-tight"
                      :class="getPlatformClass(acc.platform)"
                    >
                      {{ getPlatformLabel(acc.platform) }}
                    </span>
                  </div>
                </div>
              </button>
              <button
                type="button"
                :aria-label="`修改 ${accountDisplayName(acc)} 的备注`"
                class="rounded-full p-1 text-gray-400 transition-colors hover:bg-blue-50/50 hover:text-blue-500 dark:hover:bg-blue-900/20"
                title="修改备注"
                @click.stop="openRemarkModal(acc)"
              >
                <div class="i-carbon-edit" />
              </button>
              <div v-if="currentAccount?.id === acc.id" class="i-carbon-checkmark shrink-0" :style="{ color: 'var(--theme-primary)' }" />
            </div>
          </template>
          <div v-else class="px-4 py-3 text-center text-sm text-gray-400">
            {{ needsSubscription ? '购买套餐后可添加游戏账号' : '暂无账号' }}
          </div>
        </div>

        <button v-if="currentAccount" type="button" class="min-h-11 w-full flex items-center gap-2 px-4 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700" @click="openCareer">
          <span class="i-carbon-user-profile text-gray-500 dark:text-gray-400" aria-hidden="true" />
          查看角色生涯
        </button>
        <button
          class="min-h-11 w-full flex items-center gap-2 px-4 py-2 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-45 enabled:hover:bg-gray-100/50 dark:enabled:hover:bg-gray-700/50"
          :style="{ color: atQuota || needsSubscription ? undefined : 'var(--theme-primary)' }"
          :disabled="atQuota || needsSubscription"
          :title="addAccountTitle"
          @click="openAddAccount"
        >
          <div class="i-carbon-add" />
          <span>添加账号</span>
          <span v-if="quotaText" class="ml-auto text-xs font-mono opacity-60">{{ quotaText }}</span>
        </button>
        <router-link
          to="/settings"
          class="w-full flex items-center gap-2 px-4 py-2 text-sm transition-colors hover:bg-gray-100/50 dark:hover:bg-gray-700/50"
          @click="closeMenu"
        >
          <div class="i-carbon-add-alt text-gray-500 dark:text-gray-400" />
          <span>管理账号</span>
        </router-link>

        <!-- 账户操作 -->
        <div class="mt-1 border-t border-gray-100 pt-1 dark:border-gray-700">
          <router-link
            v-if="userStore.isTenant"
            to="/subscribe"
            class="w-full flex items-center gap-2 px-4 py-2 text-sm transition-colors hover:bg-gray-100/60 dark:hover:bg-gray-700/50"
            @click="closeMenu"
          >
            <div class="i-carbon-purchase text-gray-500 dark:text-gray-400" />
            套餐
          </router-link>
          <button
            type="button"
            class="w-full flex items-center gap-2 px-4 py-2 text-sm transition-colors hover:bg-gray-100/60 dark:hover:bg-gray-700/50"
            @click="openPassword"
          >
            <div class="i-carbon-password text-gray-500 dark:text-gray-400" />
            修改密码
          </button>
          <button
            type="button"
            class="w-full flex items-center gap-2 px-4 py-2 text-sm text-red-600 transition-colors hover:bg-red-50/60 dark:text-red-400 dark:hover:bg-red-950/30"
            @click="logout"
          >
            <div class="i-carbon-logout" />
            退出登录
          </button>
        </div>
      </div>
    </Teleport>

    <Teleport to="body">
      <AccountModal
        :show="showAccountModal"
        :edit-data="accountToEdit"
        @close="showAccountModal = false; accountToEdit = null"
        @saved="handleAccountSaved"
      />

      <RemarkModal
        :show="showRemarkModal"
        :account="accountToEdit"
        @close="showRemarkModal = false"
        @saved="handleAccountSaved"
      />

      <AccountCareerModal
        :show="showCareerModal"
        :account="currentAccount"
        :profile="careerProfile"
        :loading="careerLoading"
        :error="careerError"
        @close="showCareerModal = false"
        @refresh="loadCareer"
      />

      <!-- 修改密码 -->
      <div v-if="passwordOpen" class="fixed inset-0 z-[9999] flex items-center justify-center p-4">
        <div class="absolute inset-0 bg-gray-950/45 backdrop-blur-sm" @click="passwordOpen = false" />
        <div class="relative max-w-sm w-full border border-gray-200 rounded-xl bg-white p-5 shadow-2xl dark:border-gray-700 dark:bg-gray-900">
          <h3 class="text-base text-gray-900 font-bold dark:text-gray-100">
            修改密码
          </h3>
          <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
            修改后所有设备的登录状态都会失效，需要用新密码重新登录。
          </p>
          <div class="mt-3 space-y-3">
            <BaseInput v-model="oldPassword" type="password" label="当前密码" autocomplete="current-password" :disabled="passwordSaving" />
            <BaseInput
              v-model="newPassword"
              type="password"
              label="新密码"
              autocomplete="new-password"
              hint="至少 6 位，且包含大小写字母、数字、符号中的至少两种"
              :disabled="passwordSaving"
            />
            <BaseInput
              v-model="confirmPassword"
              type="password"
              label="确认新密码"
              autocomplete="new-password"
              :error="passwordMismatch ? '两次输入的新密码不一致' : ''"
              :disabled="passwordSaving"
            />
          </div>
          <p v-if="passwordError" role="alert" class="mt-3 text-sm text-red-600 dark:text-red-400">
            {{ passwordError }}
          </p>
          <div class="mt-4 flex justify-end gap-2">
            <BaseButton variant="ghost" size="sm" :disabled="passwordSaving" @click="passwordOpen = false">
              取消
            </BaseButton>
            <BaseButton variant="primary" size="sm" :loading="passwordSaving" :disabled="!canSubmitPassword" @click="submitPassword">
              确认修改
            </BaseButton>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.custom-scrollbar::-webkit-scrollbar {
  width: 4px;
}
.custom-scrollbar::-webkit-scrollbar-track {
  background: transparent;
}
.custom-scrollbar::-webkit-scrollbar-thumb {
  background-color: rgba(156, 163, 175, 0.3);
  border-radius: 2px;
}
.custom-scrollbar:hover::-webkit-scrollbar-thumb {
  background-color: rgba(156, 163, 175, 0.5);
}
</style>
