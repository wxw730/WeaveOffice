import assert from 'node:assert/strict'

import { resolveSpreadsheetReadOnlyPolicy } from '../src/features/collaborative-sheet/services/spreadsheet-read-only-policy.js'

assert.deepEqual(resolveSpreadsheetReadOnlyPolicy({ readOnly: true }), {
  allowCopy: false,
  disableSelection: true,
})

assert.deepEqual(
  resolveSpreadsheetReadOnlyPolicy({
    allowCopyInReadOnly: true,
    readOnly: true,
  }),
  {
    allowCopy: true,
    disableSelection: false,
  },
)

assert.deepEqual(
  resolveSpreadsheetReadOnlyPolicy({
    allowCopyInReadOnly: true,
    readOnly: false,
  }),
  {
    allowCopy: false,
    disableSelection: false,
  },
)

console.log('Spreadsheet copyable read-only permission verification passed.')
