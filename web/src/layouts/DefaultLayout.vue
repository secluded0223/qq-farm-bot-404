<script setup lang="ts">
import { useStorage } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, onUnmounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import ExpiryBanner from '@/components/ExpiryBanner.vue'
import MysteryMerchantBanner from '@/components/shop/MysteryMerchantBanner.vue'
import Sidebar from '@/components/Sidebar.vue'
import TopAccountMenu from '@/components/TopAccountMenu.vue'
import { menuRoutes } from '@/router/menu'
import { useAccountStore } from '@/stores/account'
import { useAppStore } from '@/stores/app'
import { SCENE_BRAND, useSceneStore } from '@/stores/scene'
import { resetSessionState } from '@/stores/session'
import { useUserStore } from '@/stores/user'

const appStore = useAppStore()
const sceneStore = useSceneStore()
const userStore = useUserStore()
const router = useRouter()
const { loginPageConfig, sidebarOpen } = storeToRefs(appStore)
const { scene } = storeToRefs(sceneStore)

const brandTitle = computed(() => (scene.value === 'ranch'
  ? SCENE_BRAND.ranch.title
  : loginPageConfig.value.title || SCENE_BRAND.farm.title))

// 宠物和分析只有农场有，切到牧场场景后停在原路由会看到与场景对不上的页面，
// 所以跟着菜单一起回到两个场景都有的个人页。
//
// 按路由名判断而不是路径字符串：路径要精确比对，`/activity` 与 `/activity/`
// 会被当成两个页面，带斜杠的地址（旧链接、浏览器历史）一进来就被踢回个人页。
// 路由名由 vue-router 归一化，斜杠、大小写都不会误伤。
const availableNames = computed(() => new Set(
  menuRoutes
    .filter(item => !item.platformOnly || userStore.isPlatformAdmin)
    .filter(item => !item.tenantOnly || userStore.isTenant)
    .filter(item => !item.scenes || item.scenes.includes(scene.value))
    .map(item => item.name),
))

// 不在菜单里、但确实属于本布局的页面（用户详情等）。
// 不登记的话会被下面的兜底跳转踢回个人页。
const EXTRA_NAMES = new Set(['tenantDetail'])

watch([() => router.currentRoute.value.path, scene] as const, () => {
  const name = router.currentRoute.value.name
  // 没有名字的是还没落定的过渡态（catch-all 自己会 redirect 到 '/'），不插手。
  if (typeof name !== 'string')
    return
  if (availableNames.value.has(name) || EXTRA_NAMES.has(name))
    return
  router.replace('/personal')
}, { immediate: true })

/**
 * 令牌被换掉时立刻重建会话状态。
 *
 * 典型场景：同一浏览器开了两个标签页，A 标签是管理员、B 标签登录成普通用户。
 * useStorage 会把 token 同步到 A，A 的 Pinia 里还留着管理员的账号列表，
 * 看起来就像「用户之间没隔离」。这里清空并重新拉取，把窗口压到 0。
 */
const tokenRef = useStorage('admin_token', '')
watch(tokenRef, async (next, prev) => {
  if (next === prev)
    return
  resetSessionState()
  if (!next) {
    router.replace({ name: 'login' })
    return
  }
  await userStore.fetchUserInfo()
  await useAccountStore().fetchAccounts()
})

onUnmounted(() => {
  // 清理逻辑
})
</script>

<template>
  <div class="w-screen flex overflow-hidden bg-gray-50 dark:bg-gray-900" style="height: 100dvh;">
    <!-- Mobile Sidebar Overlay -->
    <div
      v-if="sidebarOpen"
      class="fixed inset-0 z-40 bg-gray-950/55 backdrop-blur-md transition-opacity lg:hidden"
      @click="appStore.closeSidebar"
    />

    <Sidebar />

    <main class="relative h-full min-h-0 min-w-0 flex flex-1 flex-col overflow-hidden">
      <header class="glass-panel relative z-30 mx-2 mt-2 min-h-14 flex shrink-0 items-center justify-between gap-1 rounded-lg px-2 md:mx-4 md:mt-4 sm:min-h-16 sm:gap-3 md:px-5 sm:px-4">
        <div class="min-w-0 flex flex-1 items-center gap-1.5 sm:gap-3">
          <button
            type="button"
            :aria-label="sidebarOpen ? '关闭导航' : '打开导航'"
            aria-controls="app-sidebar"
            :aria-expanded="sidebarOpen"
            class="h-11 w-11 flex shrink-0 items-center justify-center rounded-lg text-gray-500 transition lg:hidden hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-700"
            @click="appStore.toggleSidebar"
          >
            <div class="i-carbon-menu text-xl" />
          </button>
          <div class="h-8 w-8 flex flex-none items-center justify-center overflow-hidden rounded-full ring-1 ring-gray-200 dark:ring-gray-700">
            <img
              src="/icon.png"
              :alt="`${loginPageConfig.title || 'QQ农场智能助手'}图标`"
              class="h-full w-full object-cover"
            >
          </div>
          <div class="truncate text-base text-gray-900 font-semibold md:text-lg dark:text-gray-100">
            {{ brandTitle }}
          </div>
        </div>

        <div class="flex shrink-0 items-center gap-1">
          <TopAccountMenu />
        </div>
      </header>

      <!-- Main Content Area -->
      <div class="min-h-0 flex flex-1 flex-col overflow-hidden">
        <MysteryMerchantBanner />
        <ExpiryBanner />
        <div class="custom-scrollbar min-h-0 flex flex-1 flex-col overflow-y-auto p-3 pb-[calc(1rem+env(safe-area-inset-bottom))] md:p-6 sm:p-4 md:pb-6 sm:pb-[calc(1rem+env(safe-area-inset-bottom))]">
          <RouterView v-slot="{ Component, route }">
            <component :is="Component" :key="route.path" />
          </RouterView>
        </div>
      </div>
    </main>
  </div>
</template>

<style scoped>
.custom-scrollbar::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
.custom-scrollbar::-webkit-scrollbar-track {
  background: transparent;
}
.custom-scrollbar::-webkit-scrollbar-thumb {
  background-color: rgba(156, 163, 175, 0.3);
  border-radius: 3px;
}
.custom-scrollbar:hover::-webkit-scrollbar-thumb {
  background-color: rgba(156, 163, 175, 0.5);
}

.custom-scrollbar {
  -webkit-overflow-scrolling: touch;
  overscroll-behavior: contain;
}
</style>
