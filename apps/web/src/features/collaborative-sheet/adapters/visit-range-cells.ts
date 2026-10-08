import type { IRange } from '@univerjs/core'

/** Sweep rectangular ranges as row bands; never allocate one entry per cell. */
export function visitUniqueRangeCells(ranges: readonly IRange[], visit: (row: number, column: number) => void): void {
  const events = new Map<number, { add: number[]; remove: number[] }>()
  const at = (row: number): { add: number[]; remove: number[] } => {
    let event = events.get(row)
    if (!event) { event = { add: [], remove: [] }; events.set(row, event) }
    return event
  }
  let index = 0
  for (const range of ranges) {
    if (![range.startRow, range.endRow, range.startColumn, range.endColumn].every(Number.isSafeInteger) ||
      range.startRow < 0 || range.startColumn < 0 || range.endRow >= Number.MAX_SAFE_INTEGER || range.endColumn >= Number.MAX_SAFE_INTEGER || range.endRow < range.startRow || range.endColumn < range.startColumn) {
      throw new TypeError('Invalid collaborative cell range.')
    }
    at(range.startRow).add.push(index)
    at(range.endRow + 1).remove.push(index++)
  }
  const boundaries = [...events.keys()].sort((a, b) => a - b)
  const active = new Map<number, IRange>()
  for (let band = 0; band + 1 < boundaries.length; band++) {
    const start = boundaries[band]!
    const end = boundaries[band + 1]!
    const event = events.get(start)!
    for (const id of event.remove) active.delete(id)
    for (const id of event.add) active.set(id, ranges[id]!)
    // Only inspect ranges active in this band. Thousands of disjoint ranges
    // must not scan the entire range list once per row boundary.
    const intervals = [...active.values()]
      .map(range => [range.startColumn, range.endColumn] as [number, number]).sort((a, b) => a[0] - b[0])
    const columns: Array<[number, number]> = []
    for (const interval of intervals) {
      const last = columns.at(-1)
      if (last && interval[0] <= last[1] + 1) last[1] = Math.max(last[1], interval[1])
      else columns.push(interval)
    }
    if (columns.length === 0) continue
    for (let row = start; row < end; row++) {
      for (const [first, last] of columns) for (let column = first; column <= last; column++) visit(row, column)
    }
  }
}
