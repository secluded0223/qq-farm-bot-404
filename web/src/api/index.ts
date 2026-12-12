import { useStorage } from '@vueuse/core'
import axios from 'axios'
import { useToastStore } from '@/stores/toast'

const tokenRef = useStorage('admin_token', '')
const accountIdRef = useStorage('current_account_id', '')

const api = axios.create({
  baseURL: '/',
  timeout: 20000,
})

let lastNetworkToastAt = 0
function showNetworkToast(message: string) {
  const now = Date.now()
  if (now - lastNetworkToastAt < 5000)
    return
  lastNetworkToastAt = now
  useToastStore().error(message)
}

api.interceptors.request.use((config) => {
  const token = tokenRef.value
  if (token) {
    config.headers['x-admin-token'] = token
  }
  const accountId = accountIdRef.value
  if (accountId) {
    config.headers['x-account-id'] = accountId
  }
  return config
}, error => Promise.reject(error))

api.interceptors.response.use((response) => {
  return response
}, (error) => {
  if (axios.isCancel(error) || error?.code === 'ERR_CANCELED') {
    return Promise.reject(error)
  }
  if (error?.config?.skipErrorToast === true)
    return Promise.reject(error)

  const toast = useToastStore()

  if (error.response) {
    const payload = error.response.data || {}
    const errorType = String(payload.errorType || '')
    if (error.response.status === 401) {
      // 登录页和注册页本来就是「没有 token」的状态：页面初始化会去拉 /api/settings
      // 这类公开配置，401 是预期内的，不能据此把人踢走，否则注册页永远打不开。
      const publicPath = ['/login', '/register'].some(path => window.location.pathname.startsWith(path))
      if (!publicPath) {
        tokenRef.value = ''
        window.location.href = '/login'
        // 租户被停用也是 401，但原因是停用而不是会话过期，提示要说清楚。
        toast.warning(errorType === 'TENANT_DISABLED'
          ? String(payload.error || '该用户已停用，请联系平台管理员')
          : '登录已过期，请重新登录')
      }
    }
    else if (error.response.status === 403) {
      // 多租户下的 403 都有明确语义，直接把后端文案透出来，别再盖成「请求失败」。
      const message = String(payload.error || '')
      if (errorType === 'SUBSCRIPTION_REQUIRED')
        toast.warning(message || '请先订阅套餐后再操作')
      else if (errorType === 'TENANT_READ_ONLY')
        toast.warning(message || '用户已到期，当前为只读状态，请续费后操作')
      else if (errorType === 'QUOTA_EXCEEDED')
        toast.warning(message || '已达账号上限，请升级套餐')
      else if (errorType === 'TENANT_DISABLED')
        toast.error(message || '该用户已停用')
      else
        toast.error(message || '没有权限执行该操作')
    }
    else if (error.response.status === 404 && errorType === 'ACCOUNT_NOT_FOUND') {
      toast.error(String(payload.error || '账号不存在'))
    }
    else if (error.response.status === 503 && errorType === 'PAYMENT_NOT_CONFIGURED') {
      toast.warning(String(payload.error || '支付通道尚未接入，请联系管理员开通'))
    }
    else if (error.response.status >= 500) {
      const backendError = String(error.response.data?.error || error.response.data?.message || '')
      if (backendError === '账号未运行' || backendError === 'API Timeout' || backendError === 'Request Timeout') {
        return Promise.reject(error)
      }
      toast.error(`服务器错误 ${error.response.status} ${error.response.statusText}`)
    }
    else {
      toast.error('请求失败，请联系管理员')
    }
  }
  else if (error.request) {
    if (error.code === 'ECONNABORTED') {
      showNetworkToast('请求超时，请稍后重试')
    }
    else {
      showNetworkToast('网络错误，无法连接到服务器')
    }
  }
  else {
    toast.error(`错误: ${error.message}`)
  }

  return Promise.reject(error)
})

export default api
