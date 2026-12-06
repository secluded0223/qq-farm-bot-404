<script setup lang="ts">
import { computed } from 'vue'
import { useUserStore } from '@/stores/user'

/**
 * 顶部状态条，按严重程度只显示一条：
 * 1. 未订阅 —— 配额为 0，什么都干不了，必须先选套餐；
 * 2. 已到期 —— 只读，能看不能改；
 * 3. 7 天内到期 —— 提醒续费。
 *
 * 三种情况互斥，所以合并成一个组件，避免在顶部堆出好几条。
 */
const userStore = useUserStore()

const unsubscribed = computed(() => userStore.isTenant && !userStore.isSubscribed)

const visible = computed(() => {
  if (!userStore.isTenant)
    return false
  if (unsubscribed.value)
    return true
  return userStore.isReadOnly || (userStore.remainingDays ?? 99) <= 7
})

const tone = computed(() => {
  if (unsubscribed.value || userStore.isReadOnly) {
    return {
      wrap: 'bg-red-50 text-red-700 ring-1 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900/60',
      icon: 'i-carbon-warning-alt',
      title: unsubscribed.value ? '未购买套餐' : '已到期',
      action: unsubscribed.value ? '去购买' : '续费',
      actionClass: 'ring-red-300 dark:ring-red-800',
    }
  }
  return {
    wrap: 'bg-amber-50 text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900/60',
    icon: 'i-carbon-time',
    title: '即将到期',
    action: '续费',
    actionClass: 'ring-amber-300 dark:ring-amber-800',
  }
})

const message = computed(() => {
  if (unsubscribed.value)
    return '还没有购买套餐，购买后才能添加并运行游戏账号。'
  if (userStore.isReadOnly)
    return '用户已到期，当前为只读状态：可以查看数据，但无法启动、添加或修改游戏账号。'
  const days = userStore.remainingDays
  if (days === null)
    return ''
  if (days <= 0)
    return '用户今天到期，请尽快续费。'
  return `用户将在 ${days} 天后到期，到期后转为只读状态。`
})
</script>

<template>
  <div
    v-if="visible"
    class="mx-2 mt-2 flex items-center gap-2 rounded-lg px-3 py-2 text-xs md:mx-4"
    :class="tone.wrap"
    role="status"
  >
    <div :class="tone.icon" class="shrink-0 text-sm" />
    <div class="min-w-0 flex-1">
      <span class="font-semibold">{{ tone.title }}</span>
      <span class="ml-1">{{ message }}</span>
    </div>
    <router-link
      to="/subscribe"
      class="shrink-0 rounded px-2 py-1 font-medium ring-1 transition hover:opacity-80"
      :class="tone.actionClass"
    >
      {{ tone.action }}
    </router-link>
  </div>
</template>
