import * as Y from 'yjs'

export type SpreadsheetDimensionAxis = 'row' | 'column'

interface Fraction { numerator: bigint; denominator: bigint }
const caches = new WeakMap<Y.Map<unknown>, Partial<Record<SpreadsheetDimensionAxis, string[]>>>()

function createOrderCache(root: Y.Map<unknown>): Partial<Record<SpreadsheetDimensionAxis, string[]>> {
  const cache: Partial<Record<SpreadsheetDimensionAxis, string[]>> = {}
  const doc = root.doc
  if (!doc) return cache
  caches.set(root, cache)
  // Cache ownership follows the integrated sheet root, including remote deletes,
  // same-ID replacements and undo. Do not depend on Yjs's private _item/_observers.
  const parent = root.parent
  const owner = parent instanceof Y.Map ? parent as Y.Map<unknown> : undefined
  let ownerKey: string | undefined
  if (owner) {
    for (const [key, value] of owner) {
      if (value === root) { ownerKey = key; break }
    }
  }
  const dispose = () => {
    doc.off('beforeObserverCalls', beforeObservers)
    doc.off('destroy', dispose)
    caches.delete(root)
  }
  const beforeObservers = (transaction: Y.Transaction) => {
    const changed: ReadonlyMap<object, ReadonlySet<string | null>> = transaction.changed
    if (owner && ownerKey !== undefined && changed.get(owner)?.has(ownerKey) && owner.get(ownerKey) !== root) {
      dispose()
      return
    }
    const rootKeys = changed.get(root)
    for (const axis of ['row', 'column'] as const) {
      const orderKey = `${axis}Order`
      const positionsKey = `${axis}Positions`
      const order = root.get(orderKey)
      const positions = root.get(positionsKey)
      if (rootKeys?.has(orderKey) || rootKeys?.has(positionsKey) ||
        (order instanceof Y.Array && changed.has(order)) ||
        (positions instanceof Y.Map && changed.has(positions))) {
        delete cache[axis]
      }
    }
  }
  // Invalidate before any adapter observer can resolve stable cell coordinates.
  // A value, style, drawing, height or metadata transaction does not change order.
  doc.on('beforeObserverCalls', beforeObservers)
  doc.on('destroy', dispose)
  return cache
}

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
    cache = createOrderCache(root)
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
