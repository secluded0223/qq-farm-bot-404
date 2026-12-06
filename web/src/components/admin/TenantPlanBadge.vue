<script setup lang="ts">
import { computed } from 'vue'

/** 套餐徽标：内置三档用固定色，自定义套餐回落灰色并显示它的名称。 */
const props = defineProps<{
  plan?: string | null
  /** 套餐展示名。自定义套餐的 key 是英文标识，直接显示对用户不友好。 */
  label?: string | null
  size?: 'sm' | 'md'
}>()

const PLAN_STYLE: Record<string, { label: string, class: string }> = {
  plus: { label: 'PLUS', class: 'bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:ring-sky-900/60' },
  pro: { label: 'PRO', class: 'bg-violet-50 text-violet-700 ring-violet-200 dark:bg-violet-950/50 dark:text-violet-300 dark:ring-violet-900/60' },
  team: { label: 'TEAM', class: 'bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900/60' },
}

const key = computed(() => String(props.plan || '').toLowerCase())
const style = computed(() => {
  const preset = PLAN_STYLE[key.value]
  if (preset)
    return preset
  const text = String(props.label || key.value || '—')
  return {
    label: text,
    class: 'bg-gray-100 text-gray-600 ring-gray-200 dark:bg-gray-700/60 dark:text-gray-300 dark:ring-gray-600',
  }
})
</script>

<template>
  <span
    class="inline-flex items-center rounded font-bold uppercase ring-1"
    :class="[style.class, size === 'md' ? 'px-2 py-0.5 text-xs' : 'px-1.5 py-0.5 text-[10px]']"
  >
    {{ style.label }}
  </span>
</template>
