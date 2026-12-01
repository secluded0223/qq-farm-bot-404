<script setup lang="ts">
/**
 * 农场与牧场活动中心共用的活动卡片。
 *
 * 只负责展示：封面/渐变、状态徽标、标题、时间窗、图标与描述。
 * 点击行为交给父级（农场进详情、牧场跳活动页），卡片本身不含任何业务判断。
 */
export interface ActivityCardModel {
  key: string
  title: string
  description: string
  icon: string
  /** 有封面就铺图，没有则用渐变占位。 */
  image: string
  imagePosition: string
  backgroundStyle: Record<string, string>
  window: { startMs: number, endMs: number }
  status: 'active' | 'upcoming' | 'ended' | 'unknown'
  permanent?: boolean
  pending?: boolean
  /** 有详情页标识时显示右上角箭头（农场用）。 */
  hasDetail?: boolean
  /** 永久活动的自定义时间文案。 */
  permanentTimeText?: string
}

const props = defineProps<{
  card: ActivityCardModel
  /** 结束状态是否置灰且禁用（农场是按钮卡片，牧场保留跳转不禁用时可传 false）。 */
  disableEnded?: boolean
}>()

const emit = defineEmits<{ select: [key: string] }>()

function formatTime(timestampMs: number) {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestampMs))
}

function statusLabel(card: ActivityCardModel) {
  if (card.permanent)
    return '常驻活动'
  if (card.status === 'active')
    return '进行中'
  if (card.status === 'upcoming')
    return '未开始'
  return '已结束'
}

function statusIcon(card: ActivityCardModel) {
  if (card.status === 'active')
    return card.icon
  if (card.status === 'upcoming')
    return 'i-carbon-time'
  return 'i-carbon-checkmark'
}

function timeText(card: ActivityCardModel) {
  if (card.permanent)
    return card.permanentTimeText || '按各节令开放时间领取'
  if (!card.window.startMs && !card.window.endMs)
    return '时间未下发'
  return `${card.window.startMs ? formatTime(card.window.startMs) : '未开始'} — ${card.window.endMs ? formatTime(card.window.endMs) : '未下发'}`
}

function disabled() {
  return props.disableEnded !== false && props.card.status === 'ended'
}
</script>

<template>
  <button
    type="button"
    class="group relative min-h-52 w-full overflow-hidden rounded-lg text-left text-white shadow-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-cyan-500"
    :class="disabled()
      ? 'cursor-not-allowed grayscale saturate-0'
      : 'hover:-translate-y-0.5 hover:shadow-lg'"
    :disabled="disabled()"
    @click="emit('select', card.key)"
  >
    <img
      v-if="card.image"
      :src="card.image"
      alt=""
      class="absolute inset-0 h-full w-full object-cover transition duration-500"
      :style="{ objectPosition: card.imagePosition }"
      :class="card.status === 'active' && 'group-hover:scale-105'"
    >
    <div v-else class="absolute inset-0" :style="card.backgroundStyle">
      <div class="absolute h-40 w-40 border border-white/15 rounded-full -right-8 -top-10" />
      <div class="absolute top-12 h-24 w-24 border border-white/10 rounded-full -right-2" />
      <span class="i-carbon-calendar absolute bottom-2 right-5 text-7xl text-white/8" />
    </div>
    <div class="absolute inset-0 from-[#071621]/90 via-[#102b3c]/30 to-transparent bg-gradient-to-t" />
    <div v-if="card.status === 'ended'" class="absolute inset-0 bg-gray-600/35" />

    <div class="relative min-h-52 flex flex-col justify-between p-5">
      <div class="flex items-start justify-between gap-3">
        <span
          class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium backdrop-blur-sm"
          :class="card.status === 'active' ? 'bg-cyan-100/90 text-cyan-950' : 'bg-gray-100/85 text-gray-700'"
        >
          <span :class="statusIcon(card)" />
          {{ statusLabel(card) }}
        </span>
        <span v-if="card.pending" class="rounded-full bg-amber-100/90 px-2.5 py-1 text-xs text-amber-900 font-medium">待适配</span>
        <span
          v-else-if="card.status === 'active' && card.hasDetail"
          class="i-carbon-arrow-up-right text-xl text-white/80 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
        />
      </div>
      <div>
        <h2 class="text-2xl font-semibold">
          {{ card.title }}
        </h2>
        <p class="mt-1 text-sm text-cyan-50/80">
          {{ timeText(card) }}
        </p>
        <div class="mt-4 flex items-center gap-2 text-xs text-white/65">
          <span :class="card.icon" class="shrink-0 text-base text-cyan-200" />
          {{ card.description }}
        </div>
        <slot name="footer" />
      </div>
    </div>
  </button>
</template>
