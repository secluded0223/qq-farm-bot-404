import { useStorage } from '@vueuse/core'
import NProgress from 'nprogress'
import { createRouter, createWebHistory } from 'vue-router'
import { useUserStore } from '@/stores/user'
import { menuRoutes } from './menu'
import 'nprogress/nprogress.css'

NProgress.configure({ showSpinner: false })

const adminToken = useStorage('admin_token', '')

/** 菜单里标了 platformOnly 的路由名，租户直接输网址也进不去。 */
const platformOnlyNames = new Set([
  ...menuRoutes.filter(item => item.platformOnly).map(item => item.name),
  // 用户详情不在菜单里（从用户列表点进去），但同样是平台级页面
  'tenantDetail',
])

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      // 大屏独占整个视口：挂在这一层而不是 DefaultLayout 的 children 里，
      // 否则会带上侧边栏和顶部栏，屏再大也只剩中间一块。
      path: '/screen',
      name: 'screen',
      component: () => import('@/views/SiteScreen.vue'),
    },
    {
      path: '/',
      component: () => import('@/layouts/DefaultLayout.vue'),
      children: [
        ...menuRoutes
          .filter(route => route.name !== 'screen')
          .map(route => ({
            path: route.path,
            name: route.name,
            component: route.component,
          })),
        {
          // 用户详情：从「用户」列表点进来，不在菜单里。
          // 挂在 DefaultLayout 下，保留侧边栏和顶部栏。
          path: '/tenants/:id',
          name: 'tenantDetail',
          component: () => import('@/views/TenantDetail.vue'),
        },
      ],
    },
    { path: '/login', name: 'login', component: () => import('@/views/Login.vue') },
    { path: '/register', name: 'register', component: () => import('@/views/Register.vue') },
    { path: '/admin', redirect: '/settings?tab=system' },
    { path: '/renewal', redirect: '/' },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

/** 免登录页面：登录页和自助注册页。 */
const PUBLIC_PAGE_NAMES = new Set(['login', 'register'])

router.beforeEach(async (to) => {
  NProgress.start()
  const pageName = String(to.name || '')
  // 上游后端只签发 x-admin-token，没有免密入口；未登录时统一去登录页并记住来路。
  if (!adminToken.value && !PUBLIC_PAGE_NAMES.has(pageName)) {
    return { name: 'login', query: to.fullPath === '/' ? {} : { redirect: to.fullPath } }
  }
  if (adminToken.value && PUBLIC_PAGE_NAMES.has(pageName))
    return { path: '/' }

  if (adminToken.value) {
    const userStore = useUserStore()
    // 首次进入（或换号后）先补一次身份，否则菜单和平台级路由会按过期缓存判断。
    if (!userStore.profileLoaded)
      await userStore.fetchUserInfo()

    if (!userStore.isLoggedIn) {
      return { name: 'login', query: to.fullPath === '/' ? {} : { redirect: to.fullPath } }
    }

    // 平台级页面（租户管理、系统配置）对租户不可见，也不能靠手输地址绕过。
    if (typeof to.name === 'string' && platformOnlyNames.has(to.name) && !userStore.isPlatformAdmin) {
      return { path: '/' }
    }
  }

  return true
})

router.afterEach(() => NProgress.done())

export default router
