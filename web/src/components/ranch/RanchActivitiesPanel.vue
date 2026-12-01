<script setup lang="ts">
import type { RanchState } from '@/utils/ranch'
import type { ActivityCardModel } from '@/components/activity/ActivityCard.vue'
import { computed, ref } from 'vue'
import ActivityCard from '@/components/activity/ActivityCard.vue'
import { activityStatus } from '@/utils/ranch'

const props = defineProps<{ state: RanchState | null }>()

const activities = computed(() => props.state?.activities || [])

/**
 * 部分活动（如牧歌初启）农场与牧场是同一个活动，但牧场活动列表接口只下发 id/名称/起止时间，
 * 不下发封面、图标、描述。这里按活动名补一份与农场卡片一致的静态展示信息，让同名活动两边卡片
 * 内容一致。纯展示映射，不改动服务端数据或任何活动逻辑；未在表中的牧场活动仍走渐变占位。
 */
const SHARED_ACTIVITY_CARDS: Record<string, { image: string, icon: string, description: string }> = {
  牧歌初启: { image: '/activity-assets/muge/icon.png', icon: 'i-carbon-music', description: '全服庆贺、好友同游、成长手册与牧歌人格' },
}

function sharedCardOf(activity: any) {
  return SHARED_ACTIVITY_CARDS[String(activity?.name || '').trim()] || null
}

/** 状态筛选，与农场活动页一致：进行中 / 未开始 / 已结束，默认进行中。 */
const STATUS_FILTERS = [
  { key: 'active', label: '进行中' },
  { key: 'upcoming', label: '未开始' },
  { key: 'ended', label: '已结束' },
] as const
type StatusFilter = typeof STATUS_FILTERS[number]['key']
const statusFilter = ref<StatusFilter>('active')

/** 活动状态由服务端随快照下发，这里只按状态分类，不自行按时间推断。 */
function stateOf(activity: any) {
  return activityStatus(activity, props.state?.serverTime).state
}

const filtered = computed(() => activities.value.filter(activity => stateOf(activity) === statusFilter.value))

/** 排序：进行中优先，其次按开始时间倒序，结束时间缺失排在最后。 */
const sorted = computed(() => filtered.value.slice().sort((a, b) => {
  const rank = { active: 0, upcoming: 1, ended: 2, unknown: 3 } as Record<string, number>
  const delta = (rank[a.status.state] ?? 3) - (rank[b.status.state] ?? 3)
  return delta !== 0 ? delta : b.startTime - a.startTime
}))

/** 牧场活动 → 农场/牧场共用卡片模型；缺失的封面/图标/描述由共享映射补齐。 */
function toCard(activity: any): ActivityCardModel {
  const shared = sharedCardOf(activity)
  const hue = Math.abs(Number(activity.id) * 37) % 360
  return {
    key: String(activity.id),
    title: activity.name,
    description: shared?.description || '查看活动详情',
    icon: shared?.icon || 'i-carbon-calendar',
    image: shared?.image || '',
    imagePosition: 'center',
    backgroundStyle: {
      background: `radial-gradient(circle at 84% 18%, hsl(${(hue + 42) % 360} 82% 68% / 0.38), transparent 34%), radial-gradient(circle at 12% 92%, hsl(${(hue + 310) % 360} 75% 58% / 0.26), transparent 38%), linear-gradient(135deg, hsl(${hue} 52% 38%), hsl(${(hue + 32) % 360} 58% 18%))`,
    },
    window: { startMs: activity.startTime || 0, endMs: activity.endTime || 0 },
    status: activity.status.state,
  }
}

/** 点击活动卡片：牧场没有独立详情页，统一跳到活动中心。 */
function openActivity() {
  window.location.href = '/activity'
}
</script>

<template>
  <div class="space-y-3">
    <div v-if="!state?.activities" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
      活动列表未下发，请点击刷新重新读取。
    </div>

    <template v-else>
      <!-- 标题 + 状态筛选，与农场活动页一致 -->
      <header class="flex flex-wrap items-center gap-3">
        <div class="flex items-baseline gap-2">
          <h1 class="text-lg text-gray-900 font-semibold dark:text-white">
            活动中心
          </h1>
          <span class="text-xs text-gray-400">{{ activities.length }} 个活动</span>
        </div>
        <div class="inline-flex rounded-lg bg-gray-100 p-0.5 dark:bg-gray-800" role="group" aria-label="活动状态筛选">
          <button
            v-for="filter in STATUS_FILTERS"
            :key="filter.key"
            class="rounded-md px-2.5 py-1 text-xs transition"
            :class="statusFilter === filter.key
              ? 'bg-white text-gray-900 shadow-sm dark:bg-gray-700 dark:text-white'
              : 'text-gray-500 hover:text-gray-900 dark:hover:text-white'"
            :aria-pressed="statusFilter === filter.key"
            @click="statusFilter = filter.key"
          >
            {{ filter.label }}
          </button>
        </div>
      </header>

      <div v-if="!activities.length" class="min-h-52 flex items-center justify-center border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
        当前牧场没有活动。
      </div>
      <div v-else-if="!sorted.length" class="min-h-52 flex items-center justify-center border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
        当前筛选条件下暂无活动
      </div>

      <div v-if="sorted.length" class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <ActivityCard
          v-for="activity in sorted"
          :key="activity.id"
          :card="toCard(activity)"
          :disable-ended="false"
          @select="openActivity"
        >
          <template #footer>
            <span class="mt-4 inline-flex items-center gap-1 text-xs text-cyan-100/80">
              前往活动页
              <span class="i-carbon-arrow-up-right" />
            </span>
          </template>
        </ActivityCard>
      </div>
    </template>
  </div>
</template>
