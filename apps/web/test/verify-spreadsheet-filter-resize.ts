import assert from 'node:assert/strict'

import { recalculateFilterVisibility } from '../src/features/collaborative-sheet/adapters/recalculate-filter-visibility.js'

let checks = 0
for (const [before, after, changed] of [
  [[], [], false],
  [[1, 3], [3, 1], false],
  [[1], [2], true],
  [[1], [1, 2], true],
  [[1, 2], [], true],
] as const) {
  let rows: ReadonlySet<number> = new Set(before)
  let suppressed = false
  let recalculations = 0
  let notifications = 0
  const refresh = (): void => recalculateFilterVisibility({
    getFilteredOutRows: () => rows,
    withoutFormulaTrigger: operation => {
      suppressed = true
      try { operation() } finally { suppressed = false }
    },
    recalculate: () => {
      assert.equal(suppressed, true, 'Derived refresh must not recursively dirty formulas.')
      rows = new Set(after)
      recalculations += 1
    },
    onVisibilityChanged: () => {
      assert.equal(suppressed, false, 'Real visibility changes must still invalidate formulas.')
      notifications += 1
    },
  })
  refresh()
  assert.equal(notifications, changed ? 1 : 0)
  for (let index = 0; index < 100; index += 1) refresh()
  assert.equal(notifications, changed ? 1 : 0, 'Stable formula results never sustain a recalculation loop.')
  assert.equal(recalculations, 101, 'Filter caches continue to refresh even with stable visibility.')
  checks += 1
}
{
  const rows = new Set([1])
  let notifications = 0
  recalculateFilterVisibility({
    getFilteredOutRows: () => rows,
    withoutFormulaTrigger: operation => operation(),
    recalculate: () => { rows.clear(); rows.add(2) },
    onVisibilityChanged: () => { notifications += 1 },
  })
  assert.equal(notifications, 1, 'Snapshot comparison also supports an in-place filter result update.')
  checks += 1
}
{
  let notifications = 0
  assert.throws(() => recalculateFilterVisibility({
    getFilteredOutRows: () => new Set(),
    withoutFormulaTrigger: operation => operation(),
    recalculate: () => { throw new Error('filter failure') },
    onVisibilityChanged: () => { notifications += 1 },
  }), /filter failure/u)
  assert.equal(notifications, 0)
  checks += 1
}

console.log(`Spreadsheet filter verification passed: ${checks} scenarios, stable visibility, formula invalidation, in-place result updates and error propagation.`)
