<script setup lang="ts">
import type { FriendTabKey } from './FriendsTabs.vue'

defineProps<{
  activeTab: FriendTabKey
  friendsCount: number
  filteredFriendsCount: number
  blacklistCount: number
  interactRecordsCount: number
  filteredInteractRecordsCount: number
}>()

const searchKeyword = defineModel<string>('searchKeyword', { required: true })
</script>

<template>
  <div class="min-w-0 flex flex-1 items-center justify-end">
    <div class="min-h-10 flex items-center gap-3">
      <div
        class="relative h-10 w-full sm:w-64"
        :class="{ invisible: activeTab !== 'friends' }"
        :aria-hidden="activeTab !== 'friends'"
      >
        <div class="i-carbon-search absolute left-3 top-1/2 text-gray-400 -translate-y-1/2" />
        <input
          v-if="activeTab === 'friends'"
          v-model="searchKeyword"
          type="text"
          placeholder="搜索好友..."
          class="h-full w-full border border-gray-300 rounded-lg bg-white py-2 pl-10 pr-4 text-sm dark:border-gray-600 focus:border-blue-500 dark:bg-gray-700 dark:text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
        >
      </div>
      <div v-if="activeTab === 'friends' && friendsCount" class="text-sm text-gray-500">
        共 {{ filteredFriendsCount }}/{{ friendsCount }} 名好友
      </div>
      <div v-if="activeTab === 'blacklist'" class="text-sm text-gray-500">
        共 {{ blacklistCount }} 人
      </div>
      <div v-if="activeTab === 'visitors' && interactRecordsCount" class="text-sm text-gray-500">
        共 {{ filteredInteractRecordsCount }}/{{ interactRecordsCount }} 条记录
      </div>
    </div>
  </div>
</template>
