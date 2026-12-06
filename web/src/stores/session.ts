import { useAccountStore } from '@/stores/account'
import { useStatusStore } from '@/stores/status'
import { useUserStore } from '@/stores/user'

/**
 * 会话边界。
 *
 * 多租户下「账号列表」就是权限边界：Pinia 是进程内单例，登录/登出/换号时
 * 如果只清 token 不清账号，上一个用户的数据会留在页面上，看起来像没隔离。
 * 这个模块把「一次会话该丢掉什么」集中成两个动作，避免每个调用点各写一遍漏掉一处。
 */

/** 清掉所有与会话绑定的进程内状态（不含 token，由调用方决定）。 */
export function resetSessionState() {
  const accountStore = useAccountStore()
  const statusStore = useStatusStore()
  accountStore.reset()
  statusStore.reset()
}

/** 退出登录：先让后端吊销令牌，再清本地凭证与页面状态。 */
export async function logoutSession() {
  const userStore = useUserStore()
  await userStore.logout()
  resetSessionState()
}
