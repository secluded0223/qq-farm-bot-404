<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import api from '@/api'
import { useAccountStore } from '@/stores/account'
import { useFriendStore } from '@/stores/friend'

/**
 * 近期消失的好友：对比好友列表历史快照，列出"上次在、这次不在"的人。
 * 仅供参考——可能是删了你、也可能是退游或好友列表偶发不全（连续多次不在才判定）。
 */
interface RemovedRow { gid: number, name: string, missCount: number, firstMissingAt: number, lastSeenAt: number }

const accountStore = useAccountStore()
const friendStore = useFriendStore()
const { currentAccountId } = storeToRefs(accountStore)
const { friends } = storeToRefs(friendStore)

const removed = ref<RemovedRow[]>([])
const pending = ref<RemovedRow[]>([])
const threshold = ref(2)
const loading = ref(false)
const expanded = ref(true)
let generation = 0

async function load() {
  const id = currentAccountId.value
  const current = ++generation
  if (!id) {
    removed.value = []
    pending.value = []
    return
  }
  loading.value = true
  try {
    const { data } = await api.get('/api/friend-removed', { headers: { 'x-account-id': id }, skipErrorToast: true } as any)
    if (current !== generation)
      return
    if (data?.ok) {
      removed.value = data.data?.removed || []
      pending.value = data.data?.pending || []
      threshold.value = data.data?.threshold || 2
    }
  }
  catch {
    if (current === generation) {
      removed.value = []
      pending.value = []
    }
  }
  finally {
    if (current === generation)
      loading.value = false
  }
}

onMounted(load)
watch(currentAccountId, load)
// 好友列表每次刷新后（服务端已更新快照）重新拉取一次，避免显示旧数据。
watch(friends, () => { void load() })

function fmt(ts: number) {
  if (!ts)
    return '—'
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
</script>

<template>
  <div class="rounded-lg bg-white p-3 shadow dark:bg-gray-800">
    <div class="flex items-center justify-between gap-2">
      <div class="flex min-w-0 items-center gap-2 text-sm font-medium">
        <div class="i-carbon-user-multiple shrink-0 text-base text-pink-500" />
        <span>近期消失的好友</span>
        <span v-if="removed.length" class="rounded-full bg-pink-50 px-2 py-0.5 text-xs text-pink-600 dark:bg-pink-900/30 dark:text-pink-300">{{ removed.length }}</span>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <button class="h-6 w-6 flex items-center justify-center rounded text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-700" title="刷新" @click="load">
          <div class="i-carbon-renew text-sm" :class="loading ? 'animate-spin' : ''" />
        </button>
        <button class="h-6 w-6 flex items-center justify-center rounded text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-700" :title="expanded ? '收起' : '展开'" @click="expanded = !expanded">
          <div :class="expanded ? 'i-carbon-chevron-up' : 'i-carbon-chevron-down'" class="text-sm" />
        </button>
      </div>
    </div>
    <p class="mt-1 text-[11px] text-gray-400">
      好友连续 {{ threshold }} 次不在列表才判定；可能是删了你或退游，仅供参考。
    </p>

    <div v-if="expanded" class="mt-2">
      <div v-if="!removed.length && !pending.length" class="py-3 text-center text-xs text-gray-400">
        暂无可疑删除
      </div>
      <div v-else class="space-y-1">
        <div
          v-for="f in removed"
          :key="f.gid"
          class="flex items-center justify-between gap-2 rounded-md bg-gray-50 px-2 py-1.5 text-xs dark:bg-gray-900/40"
        >
          <div class="min-w-0 flex items-center gap-1.5">
            <div class="i-carbon-warning-alt shrink-0 text-pink-500" />
            <span class="truncate text-gray-700 dark:text-gray-200" :title="f.name">{{ f.name }}</span>
            <span class="shrink-0 text-[10px] text-gray-400">GID:{{ f.gid }}</span>
          </div>
          <span class="shrink-0 text-gray-400">最后见到 {{ fmt(f.lastSeenAt) }}</span>
        </div>
        <div
          v-for="f in pending"
          :key="`p-${f.gid}`"
          class="flex items-center justify-between gap-2 px-2 py-1 text-[11px] text-gray-400"
        >
          <div class="min-w-0 flex items-center gap-1.5">
            <div class="i-carbon-time shrink-0" />
            <span class="truncate" :title="f.name">{{ f.name }}</span>
          </div>
          <span class="shrink-0">疑似确认中 {{ f.missCount }}/{{ threshold }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
