<script setup lang="ts">
import BaseButton from '@/components/ui/BaseButton.vue'

interface ToolbarTab { value: string, label: string }

const props = withDefaults(defineProps<{
  tab: string
  ascending?: boolean
  loading?: boolean
  disabled?: boolean
  tabs?: readonly ToolbarTab[]
  showSort?: boolean
  showRefresh?: boolean
  sortEnabled?: boolean
}>(), {
  ascending: true,
  loading: false,
  disabled: false,
  tabs: undefined,
  showSort: true,
  showRefresh: true,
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
  { value: 'skin', label: '场景装扮' },
  { value: 'petDecor', label: '宠物装扮' },
  { value: 'rare', label: '稀有商店' },
  { value: 'limited', label: '限时商店' },
  { value: 'mystery', label: '神秘商人' },
]
</script>

<template>
  <div class="min-w-0 w-full flex flex-wrap items-center gap-2 xl:w-auto xl:justify-end">
    <div class="max-w-full min-w-0 w-full flex-none overflow-x-auto pb-1 xl:w-auto">
      <div class="segmented">
        <button
          v-for="item in (props.tabs || defaultTabs)"
          :key="item.value"
          class="segmented-item"
          :class="{ 'is-active': tab === item.value }"
          :aria-pressed="tab === item.value"
          @click="emit('update:tab', item.value)"
        >
          {{ item.label }}
        </button>
      </div>
    </div>

    <BaseButton
      v-if="showSort"
      variant="outline"
      size="sm"
      :disabled="!(props.sortEnabled ?? (tab === 'seed'))"
      class="shrink-0 whitespace-nowrap"
      @click="(props.sortEnabled ?? (tab === 'seed')) && emit('toggleAscending')"
    >
      {{ (props.sortEnabled ?? (tab === 'seed')) ? (ascending ? '等级升序' : '等级降序') : '排序' }}
    </BaseButton>
    <BaseButton v-if="showRefresh" size="sm" class="shrink-0 whitespace-nowrap" variant="primary" :loading="loading" :disabled="disabled" @click="emit('refresh')">
      刷新
    </BaseButton>
  </div>
</template>
