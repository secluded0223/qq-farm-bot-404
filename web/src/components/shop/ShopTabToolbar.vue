<script setup lang="ts">
import BaseButton from '@/components/ui/BaseButton.vue'

type ToolbarTab = { value: string, label: string }

const props = withDefaults(defineProps<{
  tab: string
  ascending?: boolean
  loading: boolean
  disabled: boolean
  tabs?: readonly ToolbarTab[]
  showSort?: boolean
  sortEnabled?: boolean
}>(), {
  ascending: true,
  tabs: undefined,
  showSort: true,
  sortEnabled: undefined,
})

const emit = defineEmits<{
  (e: 'update:tab', value: string): void
  (e: 'toggleAscending'): void
  (e: 'refresh'): void
}>()

const defaultTabs: readonly ToolbarTab[] = [
  { value: 'seed', label: '种子商店' },
  { value: 'decoration', label: '道具商店' },
  { value: 'rare', label: '稀有商店' },
  { value: 'mystery', label: '神秘商人' },
]

function tabClasses(active: boolean) {
  return active
    ? 'text-white shadow-sm'
    : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700'
}
</script>

<template>
  <div class="min-w-0 w-full flex flex-wrap items-center gap-2 xl:w-auto xl:justify-end">
    <div class="max-w-full min-w-0 w-full flex-none overflow-x-auto pb-1 xl:w-auto">
      <div class="h-9 min-w-max inline-flex overflow-hidden border border-gray-200 rounded-lg bg-white p-0.5 dark:border-gray-700 dark:bg-gray-800">
        <button
          v-for="item in (props.tabs || defaultTabs)"
          :key="item.value"
          class="min-w-20 shrink-0 rounded-md px-3 text-sm font-medium transition"
          :class="tabClasses(tab === item.value)"
          :style="tab === item.value ? { backgroundColor: 'var(--theme-primary)' } : {}"
          @click="emit('update:tab', item.value)"
        >
          {{ item.label }}
        </button>
      </div>
    </div>

    <BaseButton
      v-if="showSort"
      variant="outline"
      :disabled="!(props.sortEnabled ?? (tab === 'seed'))"
      class="w-28"
      @click="(props.sortEnabled ?? (tab === 'seed')) && emit('toggleAscending')"
    >
      {{ (props.sortEnabled ?? (tab === 'seed')) ? (ascending ? '等级升序' : '等级降序') : '排序' }}
    </BaseButton>
    <BaseButton class="w-24" variant="primary" :loading="loading" :disabled="disabled" @click="emit('refresh')">
      刷新
    </BaseButton>
  </div>
</template>
