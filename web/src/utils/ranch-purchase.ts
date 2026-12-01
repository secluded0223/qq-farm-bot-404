import type { RanchPurchase } from './ranch'

export function purchaseMaxCount(purchase: RanchPurchase): number {
  if (!purchase.isFree && (!/^\d+$/.test(purchase.unitPrice) || purchase.balance == null || !/^\d+$/.test(purchase.balance)))
    return 0
  if (!Number.isSafeInteger(purchase.maxCount) || purchase.maxCount <= 0)
    return 0
  let limit = BigInt(purchase.maxCount)
  if (purchase.remaining !== null) {
    if (!Number.isSafeInteger(purchase.remaining) || purchase.remaining < 0)
      return 0
    const remaining = BigInt(purchase.remaining)
    if (remaining < limit)
      limit = remaining
  }
  const price = purchase.isFree ? 0n : BigInt(purchase.unitPrice)
  if (price > 0n) {
    const affordable = BigInt(purchase.balance!) / price
    if (affordable < limit)
      limit = affordable
  }
  return Number(limit)
}

export function purchaseQuantity(value: string | number, max: number): number | null {
  const text = String(value)
  if (!/^\d+$/.test(text))
    return null
  const count = Number(text)
  return Number.isSafeInteger(count) && count >= 1 && count <= max ? count : null
}

export function purchaseTotal(unitPrice: string, count: number | null): string | null {
  if (!/^\d+$/.test(unitPrice) || count === null)
    return null
  return (BigInt(unitPrice) * BigInt(count)).toString()
}
