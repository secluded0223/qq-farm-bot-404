<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import api from '@/api'
import { getPlatformClass, getPlatformLabel } from '@/stores/account'

/**
 * 用户详情页。
 *
 * 只做一件事：把这个用户名下的游戏账号摊开，看等级、金币这些基础状态。
 * 套餐、到期、账号配额、操作入口都在「用户」列表里，这里不重复。
 */
interface DetailAccount {
  id: string
  name: string
  platform?: string
  nick?: string
  avatar?: string
  running?: boolean
  connected?: boolean
  level?: number
  /** 农场等级：登录回包 basic.level，来自 worker 内存快照 */
  farmLevel?: number
  /** 牧场等级：要问游戏服，离线或超时为 null */
  ranchLevel?: number | null
  gold?: number
  exp?: number
  expCurrent?: number
  expNeeded?: number
  createdAt?: number
  credentialDecryptError?: boolean
}

const route = useRoute()
const router = useRouter()

const tenant = ref<any | null>(null)
const loading = ref(false)
const error = ref('')

const accounts = computed<DetailAccount[]>(() => {
  const list = tenant.value?.accounts
  return Array.isArray(list) ? list : []
})

function accountTitle(account: DetailAccount) {
  return String(account.nick || '').trim() || String(account.name || '').trim() || '未命名账号'
}

function avatarText(account: DetailAccount) {
  return accountTitle(account).replace(/[()（）\s]/g, '').slice(0, 1) || '号'
}

/** 金币动辄几十万，超过一万折成「万」省地方。 */
function formatNumber(value?: number) {
  const number = Number(value) || 0
  if (number >= 10_000)
    return `${(number / 10_000).toFixed(1)} 万`
  return number.toLocaleString('zh-CN')
}

/** 当前等级内的经验进度，拿不到上限就按 0 处理。 */
function expPercent(account: DetailAccount) {
  const needed = Number(account.expNeeded) || 0
  if (!needed)
    return '0%'
  const current = Number(account.expCurrent) || 0
  return `${Math.min(100, Math.max(0, (current / needed) * 100))}%`
}

function statusText(account: DetailAccount) {
  if (account.connected)
    return '在线'
  if (account.running)
    return '连接中'
  return '已停止'
}

function statusClass(account: DetailAccount) {
  if (account.connected)
    return 'text-emerald-600 dark:text-emerald-400'
  if (account.running)
    return 'text-amber-600 dark:text-amber-400'
  return 'text-gray-400 dark:text-gray-500'
}

function dotClass(account: DetailAccount) {
  if (account.connected)
    return 'bg-emerald-500'
  if (account.running)
    return 'bg-amber-500'
  return 'bg-gray-300 dark:bg-gray-600'
}

async function load() {
  const id = String(route.params.id || '')
  if (!id) {
    error.value = '缺少用户 ID'
    return
  }
  loading.value = true
  error.value = ''
  try {
    const { data } = await api.get(`/api/tenants/${id}`)
    if (data?.ok)
      tenant.value = data.data
    else
      error.value = data?.error || '加载失败'
  }
  catch (e: any) {
    const status = e?.response?.status
    error.value = status === 404
      ? '用户不存在，可能已被删除'
      : String(e?.response?.data?.error || e?.message || '加载失败')
  }
  finally {
    loading.value = false
  }
}

function goBack() {
  router.push({ name: 'tenants' })
}

onMounted(load)
// 从列表点另一个用户时组件实例会复用，不监听参数就会一直显示上一个人
watch(() => route.params.id, (next, prev) => {
  if (next && next !== prev)
    load()
})
</script>

<template>
  <!-- w-full 不能少：父级是 flex 列容器，mx-auto 的自动外边距会让元素收缩成内容宽度 -->
  <div class="mx-auto max-w-6xl w-full">
    <!-- 返回 + 标题 -->
    <div class="mb-5 flex items-start gap-3">
      <button
        type="button"
        class="mt-0.5 h-8 w-8 flex shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800"
        aria-label="返回用户列表"
        @click="goBack"
      >
        <div class="i-carbon-arrow-left" />
      </button>
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-xl text-gray-900 font-bold dark:text-gray-100">
          {{ tenant?.name || '用户详情' }}
        </h1>
        <p class="mt-0.5 truncate text-sm text-gray-500 dark:text-gray-400">
          <template v-if="tenant">
            ID {{ tenant.id }} · {{ tenant.username }}
          </template>
          <template v-else>
            —
          </template>
        </p>
      </div>
    </div>

    <!-- 加载 / 失败 -->
    <div v-if="loading" class="border border-gray-200 rounded-xl bg-white py-16 text-center text-sm text-gray-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-400">
      加载中…
    </div>
    <div v-else-if="error" class="border border-red-200 rounded-xl bg-red-50 px-5 py-10 text-center dark:border-red-900/60 dark:bg-red-950/30">
      <p class="text-sm text-red-700 dark:text-red-300">
        {{ error }}
      </p>
      <button
        type="button"
        class="mt-3 rounded-lg bg-white px-3 py-1.5 text-sm text-gray-700 ring-1 ring-gray-200 dark:bg-gray-800 hover:bg-gray-50 dark:text-gray-200 dark:ring-gray-700"
        @click="goBack"
      >
        返回用户列表
      </button>
    </div>

    <template v-else-if="tenant">
      <div v-if="accounts.length === 0" class="border border-gray-200 rounded-xl bg-white px-5 py-16 text-center text-sm text-gray-400 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-500">
        该用户还没有绑定游戏账号
      </div>

      <div v-else>
        <div class="mb-3 flex items-center gap-2">
          <div class="i-carbon-user-multiple text-base text-gray-400 dark:text-gray-500" />
          <h2 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
            游戏账号
          </h2>
          <span class="text-xs text-gray-400 dark:text-gray-500">共 {{ accounts.length }} 个</span>
        </div>

        <!-- 一个账号一张卡片，一行 3 个 -->
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <article
            v-for="acc in accounts"
            :key="acc.id"
            class="overflow-hidden border border-gray-200 rounded-xl bg-white dark:border-gray-700 dark:bg-gray-900"
          >
            <!-- 账号头：头像 / 昵称 / 平台 / 在线状态 -->
            <div class="flex items-center gap-3 px-4 py-3">
              <div class="h-10 w-10 flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-100 dark:bg-gray-700">
                <img v-if="acc.avatar" :src="acc.avatar" :alt="accountTitle(acc)" class="h-full w-full object-cover">
                <span v-else class="text-sm text-gray-500 font-semibold dark:text-gray-300">{{ avatarText(acc) }}</span>
              </div>
              <div class="min-w-0 flex-1">
                <div class="truncate text-sm text-gray-900 font-semibold dark:text-gray-100">
                  {{ accountTitle(acc) }}
                </div>
                <div class="mt-1 flex items-center gap-1.5">
                  <span
                    v-if="getPlatformLabel(acc.platform)"
                    class="rounded px-1.5 py-0.5 text-xs font-medium leading-tight"
                    :class="getPlatformClass(acc.platform)"
                  >
                    {{ getPlatformLabel(acc.platform) }}
                  </span>
                  <span class="inline-flex items-center gap-1 text-xs" :class="statusClass(acc)">
                    <i class="h-1.5 w-1.5 rounded-full" :class="dotClass(acc)" />
                    {{ statusText(acc) }}
                  </span>
                </div>
              </div>
            </div>

            <!-- 农场等级 / 牧场等级 / 金币 -->
            <div class="grid grid-cols-3 border-t border-gray-100 dark:border-gray-800">
              <div class="px-3 py-2.5">
                <div class="text-xs text-gray-400 dark:text-gray-500">
                  农场等级
                </div>
                <div class="mt-0.5 text-lg text-gray-900 font-bold leading-tight tabular-nums dark:text-gray-100">
                  {{ acc.farmLevel || '—' }}
                </div>
              </div>
              <div class="border-l border-gray-100 px-3 py-2.5 dark:border-gray-800">
                <div class="text-xs text-gray-400 dark:text-gray-500">
                  牧场等级
                </div>
                <div class="mt-0.5 text-lg text-gray-900 font-bold leading-tight tabular-nums dark:text-gray-100">
                  {{ acc.ranchLevel || '—' }}
                </div>
              </div>
              <div class="border-l border-gray-100 px-3 py-2.5 dark:border-gray-800">
                <div class="text-xs text-gray-400 dark:text-gray-500">
                  金币
                </div>
                <div class="mt-0.5 text-lg text-amber-600 font-bold leading-tight tabular-nums dark:text-amber-400">
                  {{ formatNumber(acc.gold) }}
                </div>
              </div>
            </div>

            <!-- 经验 -->
            <div class="border-t border-gray-100 px-4 py-2.5 dark:border-gray-800">
              <div class="flex items-center justify-between text-xs">
                <span class="text-gray-400 dark:text-gray-500">经验</span>
                <span class="text-gray-600 tabular-nums dark:text-gray-300">
                  <template v-if="acc.expNeeded">
                    {{ formatNumber(acc.expCurrent) }} / {{ formatNumber(acc.expNeeded) }}
                  </template>
                  <template v-else>
                    —
                  </template>
                </span>
              </div>
              <div v-if="acc.expNeeded" class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                <div
                  class="h-full rounded-full transition-all"
                  :style="{ width: expPercent(acc), backgroundColor: 'var(--theme-primary)' }"
                />
              </div>
            </div>

            <div v-if="acc.credentialDecryptError" class="border-t border-red-100 bg-red-50 px-4 py-1.5 text-xs text-red-600 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400">
              凭据无法解密
            </div>
          </article>
        </div>
      </div>
    </template>
  </div>
</template>
