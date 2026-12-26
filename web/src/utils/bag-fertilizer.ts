/**
 * 农场背包里化肥道具的使用规则（纯函数，供 BagPanel 与测试共用）。
 *
 * 普通化肥(80001~80004)/有机化肥(80011~80014) 使用后不是直接生效在作物上，
 * 而是按单个道具的小时数往对应化肥容器（1011 普通 / 1012 有机）里充时间；
 * 容器有 990 小时上限（与后端 warehouse.ts FERTILIZER_CONTAINER_LIMIT_HOURS 一致）。
 */

export interface FertilizerItemMeta {
  hours: number
  containerId: number
  containerName: string
}

export const FERTILIZER_ITEMS: Record<number, FertilizerItemMeta> = {
  80001: { hours: 1, containerId: 1011, containerName: '普通化肥容器' },
  80002: { hours: 4, containerId: 1011, containerName: '普通化肥容器' },
  80003: { hours: 8, containerId: 1011, containerName: '普通化肥容器' },
  80004: { hours: 12, containerId: 1011, containerName: '普通化肥容器' },
  80011: { hours: 1, containerId: 1012, containerName: '有机化肥容器' },
  80012: { hours: 4, containerId: 1012, containerName: '有机化肥容器' },
  80013: { hours: 8, containerId: 1012, containerName: '有机化肥容器' },
  80014: { hours: 12, containerId: 1012, containerName: '有机化肥容器' },
}

export const FERTILIZER_CONTAINER_LIMIT_HOURS = 990

export function isFertilizerItem(item: any): boolean {
  const interactionType = String(item?.interactionType || '').trim().toLowerCase()
  if (interactionType === 'fertilizer' || interactionType === 'fertilizerpro')
    return true
  return Object.prototype.hasOwnProperty.call(FERTILIZER_ITEMS, Number(item?.id || 0))
}

/** 按化肥容器剩余可装小时数，算出这叠化肥本次最多能用多少个。 */
export function fertilizerMaxUseCount(item: any, containers: any[]): number {
  const total = Math.max(0, Math.floor(Number(item?.count || 0)))
  const meta = FERTILIZER_ITEMS[Number(item?.id || 0)]
  if (!meta)
    return total
  const container = (Array.isArray(containers) ? containers : []).find((it: any) => Number(it?.id) === meta.containerId)
  if (!container)
    return total
  // 容器 count 的单位是秒（见后端 getBagDetail 的 hoursText 换算）。
  const currentHours = Math.max(0, Number(container.count || 0)) / 3600
  const remainHours = Math.max(0, FERTILIZER_CONTAINER_LIMIT_HOURS - currentHours)
  return Math.min(total, Math.floor(remainHours / meta.hours))
}
