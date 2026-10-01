import * as Y from 'yjs'

export type SpreadsheetDimensionAxis = 'row' | 'column'

interface Fraction { numerator: bigint; denominator: bigint }
const caches = new WeakMap<Y.Map<unknown>, Partial<Record<SpreadsheetDimensionAxis, string[]>>>()

function parsePosition(position: string): Fraction {
  const match = /^(-?\d+)\/([1-9]\d*)$/.exec(position)
  if (!match) {
    throw new TypeError('Invalid collaborative dimension position.')
  }
  return { numerator: BigInt(match[1]!), denominator: BigInt(match[2]!) }
}

function serializePosition({ numerator, denominator }: Fraction): string {
  let a = numerator < 0n ? -numerator : numerator
  let b = denominator
  while (b !== 0n) [a, b] = [b, a % b]
  const divisor = a || 1n
  return `${numerator / divisor}/${denominator / divisor}`
}

/** Dense exact positions. UUID supplies a unique tie-breaker, never a timestamp. */
export function createDimensionPositionsBetween(lower: string | undefined, upper: string | undefined, ids: readonly string[]): string[] {
  const left = lower ? parsePosition(lower) : upper
    ? { ...parsePosition(upper), numerator: parsePosition(upper).numerator - parsePosition(upper).denominator }
    : { numerator: 0n, denominator: 1n }
  const right = upper ? parsePosition(upper)
    : { ...left, numerator: left.numerator + left.denominator }
  const scale = (1n << 128n) + 1n
  const gap = right.numerator * left.denominator - left.numerator * right.denominator
  if (gap <= 0n) throw new RangeError('Dimension positions must be strictly increasing.')
  const total = scale * BigInt(ids.length)
  // Allocate a batch in one interval: rank size does not grow once per inserted row.
  return ids.map((id, index) => {
    const hex = id.replace(/[^0-9a-f]/gi, '').slice(-32)
    if (!hex) throw new TypeError('A stable dimension ID is required.')
    const weight = scale * BigInt(index) + BigInt(`0x${hex}`) + 1n
    return serializePosition({
      numerator: left.numerator * right.denominator * total + gap * weight,
      denominator: left.denominator * right.denominator * total,
    })
  })
}

export function invalidateSpreadsheetDimensionOrder(root: Y.Map<unknown>, axis: SpreadsheetDimensionAxis): void {
  const cache = caches.get(root)
  if (cache) delete cache[axis]
}

/** Base Y.Array is membership; per-ID positions provide conflict-safe moves. */
export function readSpreadsheetDimensionOrder(root: Y.Map<unknown>, axis: SpreadsheetDimensionAxis): string[] {
  let cache = caches.get(root)
  if (!cache) {
    cache = {}
    caches.set(root, cache)
    const cachedOrders = cache
    root.doc?.on('beforeObserverCalls', () => { delete cachedOrders.row; delete cachedOrders.column })
  }
  if (cache[axis]) return cache[axis]
  const order = root.get(`${axis}Order`)
  if (!(order instanceof Y.Array)) throw new TypeError(`Missing ${axis}Order.`)
  const positions = root.get(`${axis}Positions`)
  const ids = order.toArray() as string[]
  const values = new Map(ids.map((id, index) => [id,
    parsePosition(positions instanceof Y.Map && typeof positions.get(id) === 'string'
      ? positions.get(id) as string : `${index}/1`)]))
  ids.sort((left, right) => {
    const a = values.get(left)!
    const b = values.get(right)!
    const difference = a.numerator * b.denominator - b.numerator * a.denominator
    return difference < 0n ? -1 : difference > 0n ? 1 : left < right ? -1 : left > right ? 1 : 0
  })
  cache[axis] = ids
  return ids
}

/** Seed once when adding the position map; never overwrite an existing move. */
export function initializeSpreadsheetDimensionPositions(root: Y.Map<unknown>, axis: SpreadsheetDimensionAxis): void {
  const current = root.get(`${axis}Positions`)
  const positions = current instanceof Y.Map ? current as Y.Map<string> : new Y.Map<string>()
  const order = root.get(`${axis}Order`)
  const ids = order instanceof Y.Array ? order.toArray() as string[] : []
  let changed = positions !== current
  ids.forEach((id, index) => {
    if (!positions.has(id)) { positions.set(id, `${index}/1`); changed = true }
  })
  if (positions !== current) root.set(`${axis}Positions`, positions)
  if (changed) invalidateSpreadsheetDimensionOrder(root, axis)
}
