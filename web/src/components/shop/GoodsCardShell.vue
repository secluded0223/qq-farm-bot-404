<script setup lang="ts">
defineProps<{
  /** 左上角 #编号，图鉴这类没有商品编号的卡片可以不传。 */
  itemId?: string | number
  name: string
  image?: string
  level?: string | number | null
  /** 价格/主信息行，不传则整行省略。 */
  priceLabel?: string
}>()
</script>

<template>
  <article class="min-h-[216px] min-w-0 flex flex-col overflow-hidden border border-gray-200 rounded-lg bg-white shadow-sm dark:border-gray-700 dark:bg-gray-800">
    <div class="relative grid h-24 place-items-center bg-gray-50 dark:bg-gray-900/40">
      <span v-if="itemId !== undefined && itemId !== null && itemId !== ''" class="absolute left-0 top-0 rounded-br-lg bg-gray-100 px-2 py-0.5 text-[10px] text-gray-600 font-semibold dark:bg-gray-700 dark:text-gray-300">
        #{{ itemId }}
      </span>
      <span v-if="level !== null && level !== undefined" class="absolute right-0 top-0 rounded-bl-lg bg-emerald-50 px-2 py-0.5 text-[10px] text-emerald-700 font-semibold dark:bg-emerald-900/20 dark:text-emerald-300">
        Lv.{{ level }}
      </span>
      <img v-if="image" :src="image" :alt="name" class="max-h-14 max-w-14 object-contain">
      <div v-else class="grid h-14 w-14 place-items-center rounded-lg bg-white text-sm text-gray-500 font-semibold dark:bg-gray-800">
        {{ String(name || '?').slice(0, 1) }}
      </div>
    </div>

    <div class="min-h-[120px] flex flex-1 flex-col p-3">
      <div class="line-clamp-2 text-center text-sm text-gray-900 font-semibold dark:text-gray-100">
        {{ name }}
      </div>
      <div v-if="priceLabel" class="mt-1 text-center text-xs text-amber-600 font-semibold dark:text-amber-400">
        {{ priceLabel }}
      </div>
      <slot />
      <slot name="actions" />
    </div>
  </article>
</template>
