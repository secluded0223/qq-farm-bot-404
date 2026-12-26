import { defineStore } from 'pinia'
import { ref } from 'vue'
import api from '@/api'
import { useAccountStore } from './account'

/**
 * 牧场动物黑名单（animal id 列表），与农场作物黑名单同模式：
 * 按账号存在后端 account-config，自动补栏购买、背包放养和实验室自动培育都跳过名单内的动物，
 * 手动操作不受影响。
 */
export const useRanchBlacklistStore = defineStore('ranch-blacklist', () => {
  const blacklist = ref<number[]>([])
  const loading = ref(false)
  const saving = ref(false)
  let fetchRequestId = 0

  function normalizeIds(input: unknown): number[] {
    return Array.isArray(input)
      ? input.map(Number).filter(n => Number.isFinite(n) && n > 0)
      : []
  }

  function currentAccountId(): string {
    const accountStore = useAccountStore()
    return String(accountStore.currentAccountId || '')
  }

  function clearBlacklistData() {
    blacklist.value = []
    loading.value = false
    saving.value = false
  }

  async function fetchBlacklist() {
    const accountId = currentAccountId()
    if (!accountId)
      return
    const requestId = ++fetchRequestId
    loading.value = true
    try {
      const { data } = await api.get('/api/ranch-animal-blacklist', {
        headers: { 'x-account-id': accountId },
        skipErrorToast: true,
      } as any)
      if (!data?.ok)
        throw new Error(data?.error || '牧场动物黑名单读取失败')
      if (requestId === fetchRequestId && currentAccountId() === accountId)
        blacklist.value = normalizeIds(data.data)
    }
    finally {
      if (requestId === fetchRequestId)
        loading.value = false
    }
  }

  /** 写操作统一走这里：带账号头、只采纳当前账号的回包，返回服务端最终名单。 */
  async function mutate(
    accountId: string,
    send: (headers: Record<string, string>) => Promise<any>,
    fallbackError: string,
  ): Promise<number[]> {
    saving.value = true
    try {
      const { data } = await send({ 'x-account-id': accountId })
      if (!data?.ok)
        throw new Error(data?.error || fallbackError)
      const list = normalizeIds(data.data)
      if (currentAccountId() === accountId)
        blacklist.value = list
      return list
    }
    finally {
      saving.value = false
    }
  }

  async function addToBlacklist(animalId: number): Promise<number[]> {
    const accountId = currentAccountId()
    if (!accountId)
      throw new Error('请先选择账号')
    return mutate(accountId, headers => api.post('/api/ranch-animal-blacklist', { animalId }, { headers, skipErrorToast: true } as any), '加入黑名单失败')
  }

  async function removeFromBlacklist(animalId: number): Promise<number[]> {
    const accountId = currentAccountId()
    if (!accountId)
      throw new Error('请先选择账号')
    return mutate(accountId, headers => api.delete(`/api/ranch-animal-blacklist/${animalId}`, { headers, skipErrorToast: true } as any), '移出黑名单失败')
  }

  async function toggleBlacklist(animalId: number): Promise<number[]> {
    return blacklist.value.includes(animalId) ? removeFromBlacklist(animalId) : addToBlacklist(animalId)
  }

  function isBlacklisted(animalId: number): boolean {
    return blacklist.value.includes(animalId)
  }

  async function addAllToBlacklist(animalIds: number[]): Promise<number[]> {
    const accountId = currentAccountId()
    if (!accountId)
      throw new Error('请先选择账号')
    return mutate(accountId, headers => api.post('/api/ranch-animal-blacklist/batch', { animalIds }, { headers, skipErrorToast: true } as any), '批量加入黑名单失败')
  }

  async function clearBlacklist(): Promise<number[]> {
    const accountId = currentAccountId()
    if (!accountId)
      throw new Error('请先选择账号')
    return mutate(accountId, headers => api.delete('/api/ranch-animal-blacklist', { headers, skipErrorToast: true } as any), '清空黑名单失败')
  }

  return {
    blacklist,
    loading,
    saving,
    clearBlacklistData,
    fetchBlacklist,
    addToBlacklist,
    removeFromBlacklist,
    toggleBlacklist,
    isBlacklisted,
    addAllToBlacklist,
    clearBlacklist,
  }
})
