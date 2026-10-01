import * as Y from 'yjs'

import { SHARED_SPREADSHEET_FILTER_SCOPE } from './spreadsheet-filter.js'
import { initializeSpreadsheetDimensionPositions } from './spreadsheet-dimension-order.js'

const SHEET_CONFIG_KEY = 'config'
const SHEET_FREEZE_KEY = 'freeze'
const SHEET_DRAWINGS_KEY = 'drawings'
const SHEET_SHARED_FILTER_KEY = 'sharedFilter'
const SHEET_NOTES_KEY = 'notes'
const SHEET_PERMISSION_RULES_KEY = 'permissionRules'
const SHEET_DATA_VALIDATIONS_KEY = 'dataValidations'
const SHEET_CONDITIONAL_FORMATS_KEY = 'conditionalFormats'
const SHARED_FILTER_CRITERIA_KEY = 'criteria'
const SHARED_FILTER_SCOPE_KEY = 'scope'

function ensureMap(root: Y.Map<unknown>, key: string): Y.Map<unknown> {
  const current = root.get(key)

  if (current instanceof Y.Map) {
    return current
  }

  const map = new Y.Map<unknown>()
  root.set(key, map)
  return map
}

function createSharedFilter(): {
  criteria: Y.Map<unknown>
  sharedFilter: Y.Map<unknown>
} {
  const sharedFilter = new Y.Map<unknown>()
  const criteria = new Y.Map<unknown>()
  sharedFilter.set(
    SHARED_FILTER_SCOPE_KEY,
    SHARED_SPREADSHEET_FILTER_SCOPE,
  )
  sharedFilter.set(SHARED_FILTER_CRITERIA_KEY, criteria)
  return { criteria, sharedFilter }
}

export interface InitializedSpreadsheetSheetAdditiveStructures {
  conditionalFormats: Y.Map<unknown>
  dataValidations: Y.Map<unknown>
  drawings: Y.Map<unknown>
  notes: Y.Map<unknown>
  permissionRules: Y.Map<unknown>
  sharedFilter: Y.Map<unknown>
  sharedFilterCriteria: Y.Map<unknown>
}

/** Initializes additive structures on a brand-new, not-yet-integrated sheet. */
export function initializeCurrentSpreadsheetSheetAdditiveStructures(
  root: Y.Map<unknown>,
): InitializedSpreadsheetSheetAdditiveStructures {
  const notes = new Y.Map<unknown>()
  const permissionRules = new Y.Map<unknown>()
  const dataValidations = new Y.Map<unknown>()
  const conditionalFormats = new Y.Map<unknown>()
  const drawings = new Y.Map<unknown>()
  const { criteria, sharedFilter } = createSharedFilter()
  root.set(SHEET_DRAWINGS_KEY, drawings)
  root.set(SHEET_NOTES_KEY, notes)
  root.set(SHEET_PERMISSION_RULES_KEY, permissionRules)
  root.set(SHEET_DATA_VALIDATIONS_KEY, dataValidations)
  root.set(SHEET_CONDITIONAL_FORMATS_KEY, conditionalFormats)
  root.set(SHEET_SHARED_FILTER_KEY, sharedFilter)
  root.set('rowPositions', new Y.Map<string>())
  root.set('columnPositions', new Y.Map<string>())
  return {
    conditionalFormats,
    dataValidations,
    drawings,
    notes,
    permissionRules,
    sharedFilter,
    sharedFilterCriteria: criteria,
  }
}

/**
 * Repairs additive worksheet structures that are safe to recreate as empty.
 *
 * This intentionally does not fabricate core structures such as cells,
 * rowOrder, or columnOrder: losing one of those can mean real document data is
 * missing and must remain a hard error. The helper is idempotent so loaders may
 * run it even when the stored schema version already equals the current one.
 */
export function ensureCurrentSpreadsheetSheetAdditiveStructures(
  root: Y.Map<unknown>,
): void {
  ensureMap(root, SHEET_CONFIG_KEY)
  ensureMap(root, SHEET_FREEZE_KEY)
  ensureMap(root, SHEET_DRAWINGS_KEY)
  ensureMap(root, SHEET_NOTES_KEY)
  ensureMap(root, SHEET_PERMISSION_RULES_KEY)
  ensureMap(root, SHEET_DATA_VALIDATIONS_KEY)
  ensureMap(root, SHEET_CONDITIONAL_FORMATS_KEY)
  initializeSpreadsheetDimensionPositions(root, 'row')
  initializeSpreadsheetDimensionPositions(root, 'column')

  const currentSharedFilter = root.get(SHEET_SHARED_FILTER_KEY)
  const sharedFilter: Y.Map<unknown> =
    currentSharedFilter instanceof Y.Map
      ? (currentSharedFilter as Y.Map<unknown>)
      : createSharedFilter().sharedFilter
  if (sharedFilter !== currentSharedFilter) {
    root.set(SHEET_SHARED_FILTER_KEY, sharedFilter)
  }
  ensureMap(sharedFilter, SHARED_FILTER_CRITERIA_KEY)

  if (
    sharedFilter.get(SHARED_FILTER_SCOPE_KEY) !==
    SHARED_SPREADSHEET_FILTER_SCOPE
  ) {
    sharedFilter.set(
      SHARED_FILTER_SCOPE_KEY,
      SHARED_SPREADSHEET_FILTER_SCOPE,
    )
  }
}
