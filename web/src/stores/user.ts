import { useStorage } from '@vueuse/core'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import api from '@/api'

export type UserRole = 'admin' | 'tenant'

export interface UserInfo {
  role: UserRole
  username: string
  tenantId: string | null
  tenantName: string | null
  plan: string | null
  /** 套餐展示名，来自 data/plans.json；自定义套餐也能显示中文名。 */
  planLabel: string | null
  /** -1 表示不限账号数（平台管理员）。 */
  maxAccounts: number
  /** 是否已订阅套餐；未订阅时配额为 0，只能先订阅。 */
  subscribed: boolean
  accountCount: number | null
  expiresAt: number | null
  status: string
  isExpired: boolean
  isInGrace: boolean
  /** 到期后为只读：可以看数据，不能改任何东西。 */
  readOnly: boolean
  mustChangePassword: boolean
  avatar?: string
}

function normalize(raw: any): UserInfo {
  const role: UserRole = raw?.role === 'tenant' ? 'tenant' : 'admin'
  return {
    role,
    username: String(raw?.username || (role === 'admin' ? 'admin' : '')),
    tenantId: raw?.tenantId ? String(raw.tenantId) : null,
    tenantName: raw?.tenantName ? String(raw.tenantName) : null,
    plan: raw?.plan ? String(raw.plan) : null,
    planLabel: raw?.planLabel ? String(raw.planLabel) : null,
    maxAccounts: Number.isFinite(Number(raw?.maxAccounts)) ? Number(raw.maxAccounts) : (role === 'admin' ? -1 : 0),
    subscribed: raw?.subscribed !== false,
    accountCount: raw?.accountCount === null || raw?.accountCount === undefined ? null : Number(raw.accountCount),
    expiresAt: raw?.expiresAt === null || raw?.expiresAt === undefined ? null : Number(raw.expiresAt),
    status: String(raw?.status || 'active'),
    isExpired: raw?.isExpired === true,
    isInGrace: raw?.isInGrace === true,
    readOnly: raw?.readOnly === true || raw?.isExpired === true,
    mustChangePassword: raw?.mustChangePassword === true,
    avatar: raw?.avatar,
  }
}

export const useUserStore = defineStore('user', () => {
  const token = useStorage('admin_token', '')
  /**
   * 身份缓存。
   *
   * 必须显式指定序列化器：默认值是 null 时 vueuse 判定不出类型，会退回 String，
   * 于是落盘成 "[object Object]"，刷新后读回来是个非空字符串 —— profileLoaded
   * 被判为 true、跳过重新拉取，isPlatformAdmin 直接变 false，平台管理员刷新页面
   * 后点「用户 / 套餐 / 订单 / 支付」就会被路由守卫弹回首页。
   * 这里统一走 JSON，并容忍历史脏数据（解析失败按未登录处理，重新拉一次即可）。
   */
  const userInfo = useStorage<UserInfo | null>('user_info', null, localStorage, {
    serializer: {
      read: (raw: string) => {
        try {
          const parsed = raw ? JSON.parse(raw) : null
          return parsed && typeof parsed === 'object' ? normalize(parsed) : null
        }
        catch {
          return null
        }
      },
      write: (value: UserInfo | null) => JSON.stringify(value ?? null),
    },
  })
  /**
   * 是否已从后端拉到过身份；路由守卫靠它判断需不需要先补一次 /api/user/me。
   *
   * 每次页面加载都置 false：缓存只用来避免首屏空白，角色决定路由权限，
   * 必须以后端这次的结果为准。
   */
  const profileLoaded = ref(false)

  const isLoggedIn = computed(() => !!token.value)
  const isPlatformAdmin = computed(() => userInfo.value?.role === 'admin')
  const isTenant = computed(() => userInfo.value?.role === 'tenant')
  const username = computed(() => userInfo.value?.username || '')
  const avatar = computed(() => userInfo.value?.avatar || '')
  const plan = computed(() => userInfo.value?.plan || null)
  const planLabel = computed(() => userInfo.value?.planLabel || (plan.value ? plan.value.toUpperCase() : ''))
  const tenantName = computed(() => userInfo.value?.tenantName || '')
  const accountLimit = computed(() => userInfo.value?.maxAccounts ?? -1)
  /** 平台管理员天然「已订阅」；租户看后端字段。 */
  const isSubscribed = computed(() => userInfo.value?.subscribed !== false)
  const accountCount = computed(() => userInfo.value?.accountCount ?? 0)
  const expiresAt = computed(() => userInfo.value?.expiresAt ?? null)
  /** 到期（含宽限期）即为只读，账号操作入口统一按这个判断。 */
  const isExpired = computed(() => userInfo.value?.readOnly === true)
  const isReadOnly = computed(() => isExpired.value)
  const mustChangePassword = computed(() => userInfo.value?.mustChangePassword === true)

  const remainingDays = computed(() => {
    const end = expiresAt.value
    if (!end)
      return null
    return Math.ceil((end - Date.now()) / 86_400_000)
  })

  /** 配额文案：平台管理员不显示上限。 */
  const quotaText = computed(() => {
    if (isPlatformAdmin.value || accountLimit.value === -1)
      return ''
    return `${accountCount.value}/${accountLimit.value}`
  })

  async function fetchUserInfo() {
    try {
      const { data } = await api.get('/api/user/me')
      if (data?.ok) {
        userInfo.value = normalize(data.data)
        profileLoaded.value = true
      }
      return data
    }
    catch {
      return { ok: false }
    }
  }

  /** 账号数量变化后只更新计数，避免为了一个数字重拉整个身份。 */
  function syncAccountCount(count: number) {
    if (!userInfo.value || userInfo.value.role !== 'tenant')
      return
    userInfo.value = { ...userInfo.value, accountCount: count }
  }

  /** 只清本地凭证，不调后端。用于「后端已经吊销令牌」的场景（如改密成功）。 */
  function clearSession() {
    token.value = ''
    userInfo.value = null
    profileLoaded.value = false
  }

  /** 退出登录：通知后端使当前 token 失效，再清空本地凭证并回到登录页。 */
  async function logout() {
    try {
      await api.post('/api/logout')
    }
    catch {
      // 网络异常也要清掉本地凭证，否则用户会被卡在已失效会话里。
    }
    finally {
      clearSession()
    }
  }

  return {
    token,
    userInfo,
    profileLoaded,
    isLoggedIn,
    isPlatformAdmin,
    isTenant,
    /** 兼容旧调用点：历史上只有平台管理员一种角色。 */
    isAdmin: isPlatformAdmin,
    username,
    avatar,
    plan,
    planLabel,
    tenantName,
    accountLimit,
    accountCount,
    isSubscribed,
    expiresAt,
    remainingDays,
    quotaText,
    isExpired,
    isReadOnly,
    mustChangePassword,
    fetchUserInfo,
    syncAccountCount,
    clearSession,
    logout,
  }
})
