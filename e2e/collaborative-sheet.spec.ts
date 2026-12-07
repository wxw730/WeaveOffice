import { randomUUID } from 'node:crypto'

import { expect, test, type Page } from '@playwright/test'
import type { IStyleData } from '@univerjs/core'

import type { CollaborativeSpreadsheetTestDriver } from '../apps/web/src/features/collaborative-sheet/services/create-collaborative-spreadsheet-lifecycle'
import type { SpreadsheetInitializationPerformanceSnapshot } from '../apps/web/src/features/collaborative-sheet/services/spreadsheet-initialization-performance'
import type {
  SpreadsheetCollaborationStorageMetrics,
  SpreadsheetConditionalFormattingSnapshot,
  SpreadsheetDataValidationSnapshot,
  SpreadsheetNoteSnapshot,
} from '../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet'
import type { CollaborativeSpreadsheetNote } from '../packages/shared/src/spreadsheet-note'

declare global {
  interface Window {
    __COLLABORATIVE_SHEET_E2E__?: CollaborativeSpreadsheetTestDriver
    __WEAVEOFFICE_DIAGNOSTICS__?: {
      spreadsheetInitializations: SpreadsheetInitializationPerformanceSnapshot[]
    }
  }
}

const INITIAL_SHEET_ID = 'budget-sheet'
const DEMO_GRID_LEFT = 62
const DEMO_GRID_TOP = 183
const DEMO_COLUMN_WIDTHS = [180, 110, 110, 150] as const
const DEMO_ROW_HEIGHTS = [34, 30, 30, 30, 32] as const

async function waitForSpreadsheet(page: Page): Promise<void> {
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute(
    'data-status',
    'connected',
  )
  await page.waitForFunction(() => Boolean(window.__COLLABORATIVE_SHEET_E2E__))
}

async function getLatestInitializationPerformance(
  page: Page,
): Promise<SpreadsheetInitializationPerformanceSnapshot> {
  await page.waitForFunction(
    () =>
      (window.__WEAVEOFFICE_DIAGNOSTICS__?.spreadsheetInitializations.length ??
        0) > 0,
  )

  return page.evaluate(() => {
    const snapshot =
      window.__WEAVEOFFICE_DIAGNOSTICS__?.spreadsheetInitializations.at(-1)

    if (!snapshot) {
      throw new Error('Spreadsheet initialization performance is unavailable.')
    }

    return snapshot
  })
}

function expectInitializationPerformance(
  snapshot: SpreadsheetInitializationPerformanceSnapshot,
  documentId: string,
): void {
  expect(snapshot.documentId).toBe(documentId)
  expect(snapshot.version).toBe(2)
  expect(snapshot.phases.totalMs).toBeGreaterThan(0)
  for (const duration of Object.values(snapshot.phases)) {
    expect(duration).toBeGreaterThanOrEqual(0)
  }
  expect(snapshot.editorResource?.name).toContain('StandaloneSpreadsheet')
  expect(snapshot.editorResource?.durationMs).toBeGreaterThanOrEqual(0)
}

async function setCellValue(
  page: Page,
  sheetId: string,
  row: number,
  column: number,
  value: string | number | boolean,
): Promise<void> {
  await page.evaluate(
    ({ sheetId, row, column, value }) => {
      window.__COLLABORATIVE_SHEET_E2E__?.setCellValue(
        sheetId,
        row,
        column,
        value,
      )
    },
    { sheetId, row, column, value },
  )
}

async function setCellValues(
  page: Page,
  sheetId: string,
  row: number,
  column: number,
  values: Array<Array<string | number | boolean>>,
): Promise<void> {
  await page.evaluate(
    ({ sheetId, row, column, values }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) {
        throw new Error('Spreadsheet E2E driver is not ready.')
      }

      driver.setCellValues(sheetId, row, column, values)
    },
    { sheetId, row, column, values },
  )
}

async function setListDataValidation(
  page: Page,
  row: number,
  column: number,
  values: string[],
  multiple = false,
): Promise<void> {
  await page.evaluate(
    ({ sheetId, row, column, values, multiple }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) throw new Error('Spreadsheet E2E driver is not ready.')
      driver.setListDataValidation(sheetId, row, column, values, multiple)
    },
    { sheetId: INITIAL_SHEET_ID, row, column, values, multiple },
  )
}

async function setCheckboxDataValidation(
  page: Page,
  row: number,
  column: number,
): Promise<void> {
  await page.evaluate(
    ({ sheetId, row, column }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) throw new Error('Spreadsheet E2E driver is not ready.')
      driver.setCheckboxDataValidation(sheetId, row, column)
    },
    { sheetId: INITIAL_SHEET_ID, row, column },
  )
}

async function getDataValidation(
  page: Page,
  row: number,
  column: number,
): Promise<SpreadsheetDataValidationSnapshot | null> {
  return page.evaluate(
    ({ sheetId, row, column }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) throw new Error('Spreadsheet E2E driver is not ready.')
      return driver.getDataValidation(sheetId, row, column)
    },
    { sheetId: INITIAL_SHEET_ID, row, column },
  )
}

async function clearDataValidation(
  page: Page,
  row: number,
  column: number,
): Promise<void> {
  await page.evaluate(
    ({ sheetId, row, column }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) throw new Error('Spreadsheet E2E driver is not ready.')
      driver.clearDataValidation(sheetId, row, column)
    },
    { sheetId: INITIAL_SHEET_ID, row, column },
  )
}

async function setNumberConditionalFormatting(
  page: Page,
  row: number,
  column: number,
  rowCount: number,
  columnCount: number,
  threshold: number,
): Promise<string> {
  return page.evaluate(
    ({ sheetId, row, column, rowCount, columnCount, threshold }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) throw new Error('Spreadsheet E2E driver is not ready.')
      return driver.setNumberConditionalFormatting(
        sheetId,
        row,
        column,
        rowCount,
        columnCount,
        threshold,
      )
    },
    {
      sheetId: INITIAL_SHEET_ID,
      row,
      column,
      rowCount,
      columnCount,
      threshold,
    },
  )
}

async function getConditionalFormattingRules(
  page: Page,
): Promise<SpreadsheetConditionalFormattingSnapshot[]> {
  return page.evaluate((sheetId) => {
    const driver = window.__COLLABORATIVE_SHEET_E2E__
    if (!driver) throw new Error('Spreadsheet E2E driver is not ready.')
    return driver.getConditionalFormattingRules(sheetId)
  }, INITIAL_SHEET_ID)
}

async function deleteConditionalFormatting(
  page: Page,
  cfId: string,
): Promise<void> {
  await page.evaluate(
    ({ sheetId, cfId }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) throw new Error('Spreadsheet E2E driver is not ready.')
      driver.deleteConditionalFormatting(sheetId, cfId)
    },
    { sheetId: INITIAL_SHEET_ID, cfId },
  )
}

async function moveConditionalFormattingToTop(
  page: Page,
  cfId: string,
): Promise<void> {
  await page.evaluate(
    ({ sheetId, cfId }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) throw new Error('Spreadsheet E2E driver is not ready.')
      driver.moveConditionalFormattingToTop(sheetId, cfId)
    },
    { sheetId: INITIAL_SHEET_ID, cfId },
  )
}

async function sortRange(
  page: Page,
  row: number,
  column: number,
  rowCount: number,
  columnCount: number,
  sortColumn: number,
  ascending: boolean,
  hasTitle = false,
): Promise<void> {
  await page.evaluate(
    ({
      sheetId,
      row,
      column,
      rowCount,
      columnCount,
      sortColumn,
      ascending,
      hasTitle,
    }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) {
        throw new Error('Spreadsheet E2E driver is not ready.')
      }

      driver.sortRange(
        sheetId,
        row,
        column,
        rowCount,
        columnCount,
        sortColumn,
        ascending,
        hasTitle,
      )
    },
    {
      sheetId: INITIAL_SHEET_ID,
      row,
      column,
      rowCount,
      columnCount,
      sortColumn,
      ascending,
      hasTitle,
    },
  )
}

async function createSharedFilter(
  page: Page,
  row: number,
  column: number,
  rowCount: number,
  columnCount: number,
): Promise<void> {
  await page.evaluate(
    ({ sheetId, row, column, rowCount, columnCount }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) {
        throw new Error('Spreadsheet E2E driver is not ready.')
      }

      driver.createSharedFilter(
        sheetId,
        row,
        column,
        rowCount,
        columnCount,
      )
    },
    { sheetId: INITIAL_SHEET_ID, row, column, rowCount, columnCount },
  )
}

async function setSharedFilterValues(
  page: Page,
  column: number,
  values: string[],
): Promise<void> {
  await page.evaluate(
    ({ sheetId, column, values }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) {
        throw new Error('Spreadsheet E2E driver is not ready.')
      }

      driver.setSharedFilterValues(sheetId, column, values)
    },
    { sheetId: INITIAL_SHEET_ID, column, values },
  )
}

async function removeSharedFilter(page: Page): Promise<void> {
  await page.evaluate((sheetId) => {
    const driver = window.__COLLABORATIVE_SHEET_E2E__
    if (!driver) {
      throw new Error('Spreadsheet E2E driver is not ready.')
    }

    driver.removeSharedFilter(sheetId)
  }, INITIAL_SHEET_ID)
}

async function getSharedFilterRange(
  page: Page,
): Promise<{ startRow: number; endRow: number; startColumn: number; endColumn: number } | null> {
  return page.evaluate((sheetId) => {
    const driver = window.__COLLABORATIVE_SHEET_E2E__
    if (!driver) {
      throw new Error('Spreadsheet E2E driver is not ready.')
    }

    return driver.getSharedFilterRange(sheetId)
  }, INITIAL_SHEET_ID)
}

async function getFilteredOutRows(page: Page): Promise<number[]> {
  return page.evaluate((sheetId) => {
    const driver = window.__COLLABORATIVE_SHEET_E2E__
    if (!driver) {
      throw new Error('Spreadsheet E2E driver is not ready.')
    }

    return driver.getFilteredOutRows(sheetId)
  }, INITIAL_SHEET_ID)
}

async function getSharedFilterMode(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const driver = window.__COLLABORATIVE_SHEET_E2E__
    if (!driver) {
      throw new Error('Spreadsheet E2E driver is not ready.')
    }

    return driver.getSharedFilterMode()
  })
}

async function getSharedFilterModeSwitchVisible(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const driver = window.__COLLABORATIVE_SHEET_E2E__
    if (!driver) {
      throw new Error('Spreadsheet E2E driver is not ready.')
    }

    return driver.getSharedFilterModeSwitchVisible()
  })
}

async function setSharedFilterMode(
  page: Page,
  enabled: boolean,
): Promise<void> {
  await page.evaluate((nextEnabled) => {
    const driver = window.__COLLABORATIVE_SHEET_E2E__
    if (!driver) {
      throw new Error('Spreadsheet E2E driver is not ready.')
    }

    driver.setSharedFilterMode(nextEnabled)
  }, enabled)
}

async function applyRangeStyle(
  page: Page,
  sheetId: string,
  row: number,
  column: number,
  rowCount: number,
  columnCount: number,
): Promise<void> {
  await page.evaluate(
    ({ sheetId, row, column, rowCount, columnCount }) => {
      window.__COLLABORATIVE_SHEET_E2E__?.applyRangeStyle(
        sheetId,
        row,
        column,
        rowCount,
        columnCount,
      )
    },
    { sheetId, row, column, rowCount, columnCount },
  )
}

async function getCellStyleData(
  page: Page,
  sheetId: string,
  row: number,
  column: number,
): Promise<IStyleData | null | undefined> {
  return page.evaluate(
    ({ sheetId, row, column }) =>
      window.__COLLABORATIVE_SHEET_E2E__?.getCellStyleData(
        sheetId,
        row,
        column,
      ),
    { sheetId, row, column },
  )
}

async function getCellNumberFormat(
  page: Page,
  sheetId: string,
  row: number,
  column: number,
): Promise<string | undefined> {
  const style = await getCellStyleData(page, sheetId, row, column)
  return style?.n?.pattern
}

async function getCollaborationStorageMetrics(
  page: Page,
  sheetId: string,
): Promise<SpreadsheetCollaborationStorageMetrics | undefined> {
  return page.evaluate(
    (currentSheetId) =>
      window.__COLLABORATIVE_SHEET_E2E__?.getCollaborationStorageMetrics(
        currentSheetId,
      ),
    sheetId,
  )
}

async function editDemoCellWithMouse(
  page: Page,
  row: number,
  column: number,
  value: string,
): Promise<void> {
  const cellLeft =
    DEMO_GRID_LEFT +
    DEMO_COLUMN_WIDTHS.slice(0, column).reduce(
      (total, width) => total + width,
      0,
    )
  const cellTop =
    DEMO_GRID_TOP +
    DEMO_ROW_HEIGHTS.slice(0, row).reduce(
      (total, height) => total + height,
      0,
    )
  const cellWidth = DEMO_COLUMN_WIDTHS[column]
  const cellHeight = DEMO_ROW_HEIGHTS[row]

  if (cellWidth === undefined || cellHeight === undefined) {
    throw new RangeError(
      `Demo mouse edit coordinates are unavailable for ${row},${column}.`,
    )
  }

  await page.mouse.click(
    cellLeft + cellWidth / 2,
    cellTop + cellHeight / 2,
  )
  await page.keyboard.type(value)
  await page.keyboard.press('Enter')
}

async function resizeFirstDemoColumnWithMouse(
  page: Page,
  width: number,
): Promise<void> {
  const columnBoundary = DEMO_GRID_LEFT + DEMO_COLUMN_WIDTHS[0]
  const targetBoundary = DEMO_GRID_LEFT + width
  const columnHeaderMiddle = DEMO_GRID_TOP - 16

  await page.mouse.move(columnBoundary, columnHeaderMiddle)
  await page.mouse.down()
  await page.mouse.move(targetBoundary, columnHeaderMiddle, { steps: 8 })
  await page.mouse.up()
}

async function getCellValue(
  page: Page,
  sheetId: string,
  row: number,
  column: number,
): Promise<string | number | boolean | null | undefined> {
  return page.evaluate(
    ({ sheetId, row, column }) =>
      window.__COLLABORATIVE_SHEET_E2E__?.getCellValue(
        sheetId,
        row,
        column,
      ),
    { sheetId, row, column },
  )
}

async function getCellDisplayValue(
  page: Page,
  sheetId: string,
  row: number,
  column: number,
): Promise<string | undefined> {
  return page.evaluate(
    ({ sheetId, row, column }) =>
      window.__COLLABORATIVE_SHEET_E2E__?.getCellDisplayValue(
        sheetId,
        row,
        column,
      ),
    { sheetId, row, column },
  )
}

async function getActiveSheetId(page: Page): Promise<string | undefined> {
  return page.evaluate(() =>
    window.__COLLABORATIVE_SHEET_E2E__?.getActiveSheetId(),
  )
}

async function getSheetIds(page: Page): Promise<string[]> {
  return page.evaluate(
    () => window.__COLLABORATIVE_SHEET_E2E__?.getSheetIds() ?? [],
  )
}

async function getSheetNames(page: Page): Promise<string[]> {
  return page.evaluate(
    () => window.__COLLABORATIVE_SHEET_E2E__?.getSheetNames() ?? [],
  )
}

async function insertSheet(page: Page, name: string): Promise<string> {
  return page.evaluate((sheetName) => {
    const driver = window.__COLLABORATIVE_SHEET_E2E__
    if (!driver) {
      throw new Error('Spreadsheet E2E driver is not ready.')
    }

    return driver.insertSheet(sheetName)
  }, name)
}

async function deleteSheet(page: Page, sheetId: string): Promise<boolean> {
  return page.evaluate((id) => {
    const driver = window.__COLLABORATIVE_SHEET_E2E__
    if (!driver) {
      throw new Error('Spreadsheet E2E driver is not ready.')
    }

    return driver.deleteSheet(id)
  }, sheetId)
}

async function moveSheet(
  page: Page,
  sheetId: string,
  index: number,
): Promise<void> {
  await page.evaluate(({ id, targetIndex }) => {
    window.__COLLABORATIVE_SHEET_E2E__?.moveSheet(id, targetIndex)
  }, { id: sheetId, targetIndex: index })
}

async function renameSheet(
  page: Page,
  sheetId: string,
  name: string,
): Promise<void> {
  await page.evaluate(({ id, nextName }) => {
    window.__COLLABORATIVE_SHEET_E2E__?.renameSheet(id, nextName)
  }, { id: sheetId, nextName: name })
}

async function setActiveSheet(page: Page, sheetId: string): Promise<void> {
  await page.evaluate((id) => {
    window.__COLLABORATIVE_SHEET_E2E__?.setActiveSheet(id)
  }, sheetId)
}

async function disconnect(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__COLLABORATIVE_SHEET_E2E__?.disconnect()
  })
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute(
    'data-status',
    'disconnected',
  )
}

async function reconnect(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const driver = window.__COLLABORATIVE_SHEET_E2E__
    if (!driver) {
      throw new Error('Spreadsheet E2E driver is not ready.')
    }

    driver.reconnect()
    await driver.waitForSync()
  })
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute(
    'data-status',
    'connected',
  )
}

async function getCellFormula(
  page: Page,
  row: number,
  column: number,
): Promise<string | undefined> {
  return page.evaluate(
    ({ sheetId, row, column }) =>
      window.__COLLABORATIVE_SHEET_E2E__?.getCellFormula(
        sheetId,
        row,
        column,
      ),
    { sheetId: INITIAL_SHEET_ID, row, column },
  )
}

async function getCollaborativeCellFormula(
  page: Page,
  row: number,
  column: number,
): Promise<string | undefined> {
  return page.evaluate(
    ({ sheetId, row, column }) =>
      window.__COLLABORATIVE_SHEET_E2E__?.getCollaborativeCellFormula(
        sheetId,
        row,
        column,
      ),
    { sheetId: INITIAL_SHEET_ID, row, column },
  )
}

async function getDimensionCount(
  page: Page,
): Promise<{ columns: number; rows: number } | undefined> {
  return page.evaluate((sheetId) => {
    const driver = window.__COLLABORATIVE_SHEET_E2E__

    if (!driver) {
      return undefined
    }

    return {
      columns: driver.getColumnCount(sheetId),
      rows: driver.getRowCount(sheetId),
    }
  }, INITIAL_SHEET_ID)
}

async function getRowValues(
  page: Page,
  row: number,
  startColumn: number,
  count: number,
): Promise<Array<string | number | boolean | null>> {
  return page.evaluate(
    ({ sheetId, row, startColumn, count }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) {
        throw new Error('Spreadsheet E2E driver is not ready.')
      }

      return Array.from({ length: count }, (_, offset) =>
        driver.getCellValue(
          sheetId,
          row,
          startColumn + offset,
        ),
      )
    },
    { sheetId: INITIAL_SHEET_ID, row, startColumn, count },
  )
}

async function getColumnValues(
  page: Page,
  column: number,
  startRow: number,
  count: number,
): Promise<Array<string | number | boolean | null>> {
  return page.evaluate(
    ({ sheetId, column, startRow, count }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) {
        throw new Error('Spreadsheet E2E driver is not ready.')
      }

      return Array.from({ length: count }, (_, offset) =>
        driver.getCellValue(
          sheetId,
          startRow + offset,
          column,
        ),
      )
    },
    { sheetId: INITIAL_SHEET_ID, column, startRow, count },
  )
}

async function setColumnValues(
  page: Page,
  column: number,
  startRow: number,
  values: Array<string | number | boolean>,
): Promise<void> {
  await page.evaluate(
    ({ sheetId, column, startRow, values }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) {
        throw new Error('Spreadsheet E2E driver is not ready.')
      }

      values.forEach((value, offset) => {
        driver.setCellValue(sheetId, startRow + offset, column, value)
      })
    },
    { sheetId: INITIAL_SHEET_ID, column, startRow, values },
  )
}

async function getCollaborationStateVector(page: Page): Promise<string> {
  return page.evaluate(() => {
    const driver = window.__COLLABORATIVE_SHEET_E2E__
    if (!driver) {
      throw new Error('Spreadsheet E2E driver is not ready.')
    }

    return driver.getCollaborationStateVector()
  })
}

async function createOrUpdateNote(
  page: Page,
  row: number,
  column: number,
  content: string,
  width?: number,
  height?: number,
): Promise<void> {
  await page.evaluate(
    ({ sheetId, row, column, content, width, height }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) {
        throw new Error('Spreadsheet E2E driver is not ready.')
      }

      driver.createOrUpdateNote(
        sheetId,
        row,
        column,
        content,
        width,
        height,
      )
    },
    { sheetId: INITIAL_SHEET_ID, row, column, content, width, height },
  )
}

async function getNote(
  page: Page,
  row: number,
  column: number,
): Promise<SpreadsheetNoteSnapshot | null> {
  return page.evaluate(
    ({ sheetId, row, column }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) {
        throw new Error('Spreadsheet E2E driver is not ready.')
      }

      return driver.getNote(sheetId, row, column)
    },
    { sheetId: INITIAL_SHEET_ID, row, column },
  )
}

async function getCollaborativeNote(
  page: Page,
  row: number,
  column: number,
): Promise<CollaborativeSpreadsheetNote | null> {
  return page.evaluate(
    ({ sheetId, row, column }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) {
        throw new Error('Spreadsheet E2E driver is not ready.')
      }

      return driver.getCollaborativeNote(sheetId, row, column)
    },
    { sheetId: INITIAL_SHEET_ID, row, column },
  )
}

async function deleteNote(
  page: Page,
  row: number,
  column: number,
): Promise<void> {
  await page.evaluate(
    ({ sheetId, row, column }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) {
        throw new Error('Spreadsheet E2E driver is not ready.')
      }

      driver.deleteNote(sheetId, row, column)
    },
    { sheetId: INITIAL_SHEET_ID, row, column },
  )
}

async function insertOfflineRow(
  page: Page,
  row: number,
  label: string,
): Promise<void> {
  await page.evaluate(
    ({ sheetId, row, label }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) {
        throw new Error('Spreadsheet E2E driver is not ready.')
      }

      driver.insertRows(sheetId, row, 1)
      driver.setCellValue(sheetId, row, 0, label)
    },
    { sheetId: INITIAL_SHEET_ID, row, label },
  )
}

async function insertOfflineColumn(
  page: Page,
  column: number,
  label: string,
): Promise<void> {
  await page.evaluate(
    ({ sheetId, column, label }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) {
        throw new Error('Spreadsheet E2E driver is not ready.')
      }

      driver.insertColumns(sheetId, column, 1)
      driver.setCellValue(sheetId, 0, column, label)
    },
    { sheetId: INITIAL_SHEET_ID, column, label },
  )
}

async function deleteOfflineRow(page: Page, row: number): Promise<void> {
  await page.evaluate(({ sheetId, targetRow }) => {
    window.__COLLABORATIVE_SHEET_E2E__?.deleteRows(
      sheetId,
      targetRow,
      1,
    )
  }, { sheetId: INITIAL_SHEET_ID, targetRow: row })
}

async function deleteOfflineColumn(
  page: Page,
  column: number,
): Promise<void> {
  await page.evaluate(({ sheetId, targetColumn }) => {
    window.__COLLABORATIVE_SHEET_E2E__?.deleteColumns(
      sheetId,
      targetColumn,
      1,
    )
  }, { sheetId: INITIAL_SHEET_ID, targetColumn: column })
}

function columnName(column: number): string {
  let remaining = column + 1
  let name = ''

  while (remaining > 0) {
    const remainder = (remaining - 1) % 26
    name = String.fromCharCode(65 + remainder) + name
    remaining = Math.floor((remaining - 1) / 26)
  }

  return name
}

interface LayoutSnapshot {
  columnVisible: boolean
  columnWidth: number
  freeze: {
    startColumn: number
    startRow: number
    xSplit: number
    ySplit: number
  }
  mergedRanges: Array<{
    startRow: number
    endRow: number
    startColumn: number
    endColumn: number
  }>
  rowHeight: number
  rowVisible: boolean
}

async function getLayoutSnapshot(
  page: Page,
  row: number,
  column: number,
): Promise<LayoutSnapshot | undefined> {
  return page.evaluate(
    ({ sheetId, row, column }) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__

      if (!driver) {
        return undefined
      }

      const { startColumn, startRow, xSplit, ySplit } =
        driver.getFreeze(sheetId)
      return {
        columnVisible: driver.getColumnVisible(sheetId, column),
        columnWidth: driver.getColumnWidth(sheetId, column),
        freeze: { startColumn, startRow, xSplit, ySplit },
        mergedRanges: driver.getMergedRanges(sheetId),
        rowHeight: driver.getRowHeight(sheetId, row),
        rowVisible: driver.getRowVisible(sheetId, row),
      }
    },
    { sheetId: INITIAL_SHEET_ID, row, column },
  )
}

test('two clients synchronize mouse and keyboard edits, formula errors, and local sheet focus', async ({
  browser,
}) => {
  const roomId = `browser-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    expectInitializationPerformance(
      await getLatestInitializationPerformance(firstPage),
      roomId,
    )
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    await expect(firstPage.getByTestId('collaboration-user-count')).toHaveText(
      '2 人在线',
    )
    await expect(secondPage.getByTestId('collaboration-user-count')).toHaveText(
      '2 人在线',
    )

    await setCellValue(firstPage, INITIAL_SHEET_ID, 1, 2, 7)
    await expect
      .poll(() => getCellValue(secondPage, INITIAL_SHEET_ID, 1, 2))
      .toBe(7)

    await setCellValue(secondPage, INITIAL_SHEET_ID, 1, 1, 25)
    await expect
      .poll(() => getCellDisplayValue(firstPage, INITIAL_SHEET_ID, 1, 1))
      .toContain('25')
    await expect
      .poll(() => getCellDisplayValue(firstPage, INITIAL_SHEET_ID, 1, 3))
      .toContain('175')
    await expect
      .poll(() => getCellDisplayValue(secondPage, INITIAL_SHEET_ID, 1, 3))
      .toContain('175')

    await editDemoCellWithMouse(firstPage, 1, 2, 'not-a-number')
    await expect
      .poll(() => getCellValue(secondPage, INITIAL_SHEET_ID, 1, 2))
      .toBe('not-a-number')
    await expect
      .poll(() => getCellDisplayValue(firstPage, INITIAL_SHEET_ID, 1, 3))
      .toBe('#VALUE!')
    await expect
      .poll(() => getCellDisplayValue(secondPage, INITIAL_SHEET_ID, 1, 3))
      .toBe('#VALUE!')

    for (let sample = 0; sample < 6; sample += 1) {
      expect(
        await getCellDisplayValue(firstPage, INITIAL_SHEET_ID, 1, 3),
      ).toBe('#VALUE!')
      expect(
        await getCellDisplayValue(secondPage, INITIAL_SHEET_ID, 1, 3),
      ).toBe('#VALUE!')
      await firstPage.waitForTimeout(100)
    }

    await editDemoCellWithMouse(secondPage, 1, 2, '8')
    await expect
      .poll(() => getCellValue(firstPage, INITIAL_SHEET_ID, 1, 2))
      .toBe(8)
    await expect
      .poll(() => getCellDisplayValue(firstPage, INITIAL_SHEET_ID, 1, 3))
      .toContain('200')
    await expect
      .poll(() => getCellDisplayValue(secondPage, INITIAL_SHEET_ID, 1, 3))
      .toContain('200')

    await editDemoCellWithMouse(firstPage, 4, 1, '=SUM(B2:B4)')
    await expect
      .poll(() => getCellFormula(firstPage, 4, 1))
      .toBe('=SUM(B2:B4)')
    await expect
      .poll(() => getCellFormula(secondPage, 4, 1))
      .toBe('=SUM(B2:B4)')
    await expect
      .poll(() => getCollaborativeCellFormula(secondPage, 4, 1))
      .toBe('=SUM(B2:B4)')
    await expect
      .poll(() => getCellDisplayValue(firstPage, INITIAL_SHEET_ID, 4, 1))
      .toContain('3,025.00')
    await expect
      .poll(() => getCellDisplayValue(secondPage, INITIAL_SHEET_ID, 4, 1))
      .toContain('3,025.00')

    expect(await getActiveSheetId(firstPage)).toBe(INITIAL_SHEET_ID)
    expect(await getActiveSheetId(secondPage)).toBe(INITIAL_SHEET_ID)
    const insertedSheetId = await insertSheet(firstPage, '浏览器协同回归')

    expect(await getActiveSheetId(firstPage)).toBe(insertedSheetId)
    await expect.poll(() => getSheetIds(secondPage)).toContain(insertedSheetId)
    expect(await getActiveSheetId(secondPage)).toBe(INITIAL_SHEET_ID)

    await setActiveSheet(firstPage, INITIAL_SHEET_ID)
    await secondPage.reload()
    await waitForSpreadsheet(secondPage)
    await expect
      .poll(() => getCellValue(secondPage, INITIAL_SHEET_ID, 1, 2))
      .toBe(8)
    await expect
      .poll(() => getCellDisplayValue(secondPage, INITIAL_SHEET_ID, 1, 1))
      .toContain('25')
    await expect
      .poll(() => getCellFormula(secondPage, 4, 1))
      .toBe('=SUM(B2:B4)')
    await expect
      .poll(() => getCollaborativeCellFormula(secondPage, 4, 1))
      .toBe('=SUM(B2:B4)')
    await expect
      .poll(() => getCellDisplayValue(secondPage, INITIAL_SHEET_ID, 4, 1))
      .toContain('3,025.00')
    await expect.poll(() => getSheetIds(secondPage)).toContain(insertedSheetId)
    expect(await getActiveSheetId(secondPage)).toBe(INITIAL_SHEET_ID)
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('native number-format toolbar actions synchronize and survive refresh', async ({
  browser,
}) => {
  const roomId = `number-format-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    await setCellValue(firstPage, INITIAL_SHEET_ID, 1, 1, 0.125)
    await expect
      .poll(() => getCellDisplayValue(secondPage, INITIAL_SHEET_ID, 1, 1))
      .toContain('0.13')

    await firstPage.mouse.click(
      DEMO_GRID_LEFT + DEMO_COLUMN_WIDTHS[0] + DEMO_COLUMN_WIDTHS[1] / 2,
      DEMO_GRID_TOP + DEMO_ROW_HEIGHTS[0] + DEMO_ROW_HEIGHTS[1] / 2,
    )

    await firstPage.getByRole('button', { name: '百分比' }).click()
    await expect
      .poll(() => getCellNumberFormat(secondPage, INITIAL_SHEET_ID, 1, 1))
      .toBe('0%')

    await firstPage.getByRole('button', { name: '增加小数位' }).click()
    await expect
      .poll(() => getCellNumberFormat(secondPage, INITIAL_SHEET_ID, 1, 1))
      .toBe('0.0%')

    await firstPage.getByRole('button', { name: '减少小数位' }).click()
    await expect
      .poll(() => getCellNumberFormat(secondPage, INITIAL_SHEET_ID, 1, 1))
      .toBe('0%')

    await firstPage.getByRole('button', { name: '货币' }).click()
    await expect
      .poll(() => getCellNumberFormat(secondPage, INITIAL_SHEET_ID, 1, 1))
      .toContain('¥')

    await firstPage
      .locator('[data-u-command="sheet.operation.open.numfmt.panel"]')
      .first()
      .click()
    await firstPage.getByText('数值', { exact: true }).click()
    await expect
      .poll(() => getCellNumberFormat(secondPage, INITIAL_SHEET_ID, 1, 1))
      .toBe('0')

    await firstPage.keyboard.press('ControlOrMeta+z')
    await expect
      .poll(() => getCellNumberFormat(secondPage, INITIAL_SHEET_ID, 1, 1))
      .toContain('¥')

    await firstPage.keyboard.press('ControlOrMeta+y')
    await expect
      .poll(() => getCellNumberFormat(secondPage, INITIAL_SHEET_ID, 1, 1))
      .toBe('0')

    await firstPage
      .locator('[data-u-command="sheet.operation.open.numfmt.panel"]')
      .first()
      .click()
    await firstPage.getByText('常规', { exact: true }).click()
    await expect
      .poll(() => getCellNumberFormat(firstPage, INITIAL_SHEET_ID, 1, 1))
      .toBeUndefined()
    await expect
      .poll(() => getCellNumberFormat(secondPage, INITIAL_SHEET_ID, 1, 1))
      .toBeUndefined()

    await firstPage.keyboard.press('ControlOrMeta+z')
    await expect
      .poll(() => getCellNumberFormat(secondPage, INITIAL_SHEET_ID, 1, 1))
      .toBe('0')

    await firstPage.keyboard.press('ControlOrMeta+y')
    await expect
      .poll(() => getCellNumberFormat(secondPage, INITIAL_SHEET_ID, 1, 1))
      .toBeUndefined()

    await secondPage.reload()
    await waitForSpreadsheet(secondPage)
    await expect
      .poll(() => getCellNumberFormat(secondPage, INITIAL_SHEET_ID, 1, 1))
      .toBeUndefined()
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('native find stays local and native replace synchronizes its cell changes', async ({
  browser,
}) => {
  const roomId = `find-replace-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()

  try {
    await Promise.all([
      firstPage.goto(documentPath),
      secondPage.goto(documentPath),
    ])
    await Promise.all([
      waitForSpreadsheet(firstPage),
      waitForSpreadsheet(secondPage),
    ])

    await setCellValues(firstPage, INITIAL_SHEET_ID, 5, 4, [
      ['待替换-项目'],
      ['待替换-预算'],
    ])
    await expect
      .poll(() => getCellValue(secondPage, INITIAL_SHEET_ID, 6, 4))
      .toBe('待替换-预算')

    const settledStateVector = await getCollaborationStateVector(firstPage)
    await firstPage.locator('[data-u-comp="render-canvas"]').last().click({
      position: { x: 120, y: 80 },
    })
    await firstPage.keyboard.press('Control+h')

    const findReplaceDialog = firstPage.locator(
      '[data-u-comp="find-replace-dialog"]',
    )
    await expect(findReplaceDialog).toBeVisible()
    await findReplaceDialog
      .getByPlaceholder('输入查找内容')
      .fill('待替换')
    await findReplaceDialog
      .getByPlaceholder('输入替换内容')
      .fill('已替换')
    await findReplaceDialog.getByRole('button', { name: '查找', exact: true }).click()

    await expect
      .poll(() => getCollaborationStateVector(firstPage))
      .toBe(settledStateVector)
    expect(await getCollaborationStateVector(secondPage)).toBe(
      settledStateVector,
    )

    const replaceAllButton = findReplaceDialog.getByRole('button', {
      name: '替换全部',
    })
    await expect(replaceAllButton).toBeEnabled()
    await replaceAllButton.click()
    await firstPage.getByRole('button', { name: '确定' }).last().click()

    await expect
      .poll(() => getCellValue(secondPage, INITIAL_SHEET_ID, 5, 4))
      .toBe('已替换-项目')
    await expect
      .poll(() => getCellValue(secondPage, INITIAL_SHEET_ID, 6, 4))
      .toBe('已替换-预算')

    await secondPage.reload()
    await waitForSpreadsheet(secondPage)
    expect(await getCellValue(secondPage, INITIAL_SHEET_ID, 5, 4)).toBe(
      '已替换-项目',
    )
    expect(await getCellValue(secondPage, INITIAL_SHEET_ID, 6, 4)).toBe(
      '已替换-预算',
    )
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('an idle client leaves the room and can reenter or exit without returning home', async ({
  browser,
}) => {
  const roomId = `idle-room-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()

  try {
    await Promise.all([
      firstPage.goto(documentPath),
      secondPage.goto(documentPath),
    ])
    await Promise.all([
      waitForSpreadsheet(firstPage),
      waitForSpreadsheet(secondPage),
    ])
    await expect(secondPage.getByTestId('collaboration-user-count')).toHaveText(
      '2 人在线',
    )

    await firstPage.evaluate(() => {
      window.dispatchEvent(
        new Event('weaveoffice:test-room-idle-timeout'),
      )
    })
    const idleDialog = firstPage.getByRole('dialog', {
      name: '已自动退出协作',
    })
    await expect(idleDialog).toContainText(
      '您已长时间未操作，已自动退出。',
    )
    await expect(firstPage).toHaveURL(new RegExp(`${documentPath}$`))
    await expect
      .poll(() =>
        firstPage.evaluate(
          () => window.__COLLABORATIVE_SHEET_E2E__ !== undefined,
        ),
      )
      .toBe(false)
    await expect(secondPage.getByTestId('collaboration-user-count')).toHaveText(
      '1 人在线',
    )

    await idleDialog
      .getByRole('button', { name: '重新进入', exact: true })
      .click()
    await expect(idleDialog).toBeHidden()
    await waitForSpreadsheet(firstPage)
    await expect(secondPage.getByTestId('collaboration-user-count')).toHaveText(
      '2 人在线',
    )

    await firstPage.evaluate(() => {
      window.dispatchEvent(
        new Event('weaveoffice:test-room-idle-timeout'),
      )
    })
    await firstPage.evaluate(() => { window.close = () => {} })
    await firstPage
      .getByRole('dialog', { name: '已自动退出协作' })
      .getByRole('button', { name: '退出', exact: true })
      .click()
    await expect(firstPage.getByTestId('document-exited-state')).toBeVisible()
    await expect(firstPage).toHaveURL(new RegExp(`${documentPath}$`))
    await expect(secondPage.getByTestId('collaboration-user-count')).toHaveText(
      '1 人在线',
    )
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('native protection panel uses the custom grouped member selector', async ({
  browser,
  page,
}) => {
  const roomId = `permission-ui-${Date.now()}-${randomUUID()}`
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))

  await page.goto(`/collaborative-sheet/${roomId}`)
  await waitForSpreadsheet(page)
  await page.waitForTimeout(500)
  await page.evaluate(async () => {
    const driver = window.__COLLABORATIVE_SHEET_E2E__
    if (!driver) throw new Error('Spreadsheet E2E driver is not ready.')
    await driver.openPermissionPanel()
  })

  await expect(page.getByText('权限描述', { exact: true })).toBeVisible()
  await expect(page.getByText('编辑权限', { exact: true })).toBeVisible()
  await page.getByText('指定成员可以编辑', { exact: true }).click()
  await page.getByRole('button', { name: '添加人员' }).click()

  const picker = page.getByRole('dialog', { name: '添加编辑成员' })
  await expect(picker).toBeVisible()
  await expect(
    picker.getByPlaceholder('搜索人员、部门、分组或机构'),
  ).toBeVisible()
  await picker.getByRole('button', { name: '取消' }).click()
  await page.getByPlaceholder('请输入权限描述').fill('原生保护范围')
  await page.getByRole('button', { name: '确认', exact: true }).click()
  await expect
    .poll(
      () =>
        page.evaluate(
          () => window.__COLLABORATIVE_SHEET_E2E__?.getPermissionRules().length,
        ),
      { timeout: 15_000 },
    )
    .toBe(1)

  const peerContext = await browser.newContext()
  const peerPage = await peerContext.newPage()
  try {
    await peerPage.goto(`/collaborative-sheet/${roomId}`)
    await waitForSpreadsheet(peerPage)
    await expect
      .poll(() =>
        peerPage.evaluate(
          () => window.__COLLABORATIVE_SHEET_E2E__?.getPermissionRules(),
        ),
      )
      .toMatchObject([
        {
          description: '原生保护范围',
          ranges: [
            {
              endColumn: 0,
              endRow: 0,
              startColumn: 0,
              startRow: 0,
            },
          ],
          sheetId: INITIAL_SHEET_ID,
          unitType: 'range',
        },
      ])
  } finally {
    await peerContext.close()
  }
  expect(pageErrors).toEqual([])
})

test('cell context-menu protection submenu opens reliably on hover', async ({
  page,
}) => {
  const roomId = `permission-context-menu-${Date.now()}-${randomUUID()}`

  await page.goto(`/collaborative-sheet/${roomId}`)
  await waitForSpreadsheet(page)
  await page.waitForTimeout(500)

  await page.mouse.click(DEMO_GRID_LEFT + 36, DEMO_GRID_TOP + 18, {
    button: 'right',
  })
  const protectionMenuItem = page.getByText('保护行列', { exact: true })
  const addProtectionMenuItem = page.getByText('新增保护范围', {
    exact: true,
  })
  const insertMenuItem = page.getByRole('button', {
    name: '插入',
    exact: true,
  })
  const moveRightMenuItem = page.getByText('右移', { exact: true })
  await expect(protectionMenuItem).toBeVisible()
  await protectionMenuItem.hover()
  await expect(addProtectionMenuItem).toBeVisible({ timeout: 250 })
  await addProtectionMenuItem.hover()
  await expect(addProtectionMenuItem).toBeVisible()

  await insertMenuItem.hover()
  await expect(addProtectionMenuItem).toBeHidden({ timeout: 250 })
  await expect(moveRightMenuItem).toBeVisible({ timeout: 250 })

  await page.getByText('复制', { exact: true }).last().hover()
  await expect(moveRightMenuItem).toBeHidden({ timeout: 250 })
  await protectionMenuItem.hover()
  await expect(addProtectionMenuItem).toBeVisible({ timeout: 250 })

  await page.keyboard.press('Escape')
  await expect(protectionMenuItem).toBeHidden()
})

test('range sorting synchronizes values and formulas and survives refresh', async ({
  browser,
}) => {
  const roomId = `sort-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    await sortRange(firstPage, 1, 0, 3, 4, 1, true)

    await expect
      .poll(() => getColumnValues(secondPage, 0, 1, 3))
      .toEqual(['测试', '设计', '开发'])
    await expect
      .poll(() => getColumnValues(secondPage, 1, 1, 3))
      .toEqual(['¥800.00', '¥1,200.00', '¥2,200.00'])
    await expect.poll(() => getCellFormula(secondPage, 1, 3)).toBe('=B2*C2')
    await expect.poll(() => getCellFormula(secondPage, 2, 3)).toBe('=B3*C3')
    await expect.poll(() => getCellFormula(secondPage, 3, 3)).toBe('=B4*C4')
    await expect
      .poll(() => getCellDisplayValue(secondPage, INITIAL_SHEET_ID, 1, 3))
      .toContain('20,800')

    await setCellValue(secondPage, INITIAL_SHEET_ID, 6, 5, '远端修改应保留')
    await expect
      .poll(() => getCellValue(firstPage, INITIAL_SHEET_ID, 6, 5))
      .toBe('远端修改应保留')

    await firstPage.keyboard.press('ControlOrMeta+z')
    await expect
      .poll(() => getColumnValues(secondPage, 0, 1, 3))
      .toEqual(['设计', '开发', '测试'])
    expect(await getCellValue(firstPage, INITIAL_SHEET_ID, 6, 5)).toBe(
      '远端修改应保留',
    )

    await firstPage.keyboard.press('ControlOrMeta+y')
    await expect
      .poll(() => getColumnValues(secondPage, 0, 1, 3))
      .toEqual(['测试', '设计', '开发'])

    await sortRange(firstPage, 0, 0, 4, 4, 1, false, true)
    await expect
      .poll(() => getColumnValues(secondPage, 0, 0, 4))
      .toEqual(['项目', '开发', '设计', '测试'])
    await expect.poll(() => getCellFormula(secondPage, 1, 3)).toBe('=B2*C2')
    await expect.poll(() => getCellFormula(secondPage, 2, 3)).toBe('=B3*C3')
    await expect.poll(() => getCellFormula(secondPage, 3, 3)).toBe('=B4*C4')

    await secondPage.reload()
    await waitForSpreadsheet(secondPage)
    await expect
      .poll(() => getColumnValues(secondPage, 0, 1, 3))
      .toEqual(['开发', '设计', '测试'])
    expect(await getColumnValues(firstPage, 0, 1, 3)).toEqual([
      '开发',
      '设计',
      '测试',
    ])
    expect(await getCellValue(secondPage, INITIAL_SHEET_ID, 6, 5)).toBe(
      '远端修改应保留',
    )
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('offline sort and concurrent cell edit converge without update loops', async ({
  browser,
}) => {
  const roomId = `sort-concurrent-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    await Promise.all([disconnect(firstPage), disconnect(secondPage)])
    await Promise.all([
      sortRange(firstPage, 1, 0, 3, 4, 1, true),
      setCellValue(secondPage, INITIAL_SHEET_ID, 1, 0, '离线并发编辑'),
    ])
    await Promise.all([reconnect(firstPage), reconnect(secondPage)])

    await expect
      .poll(() => getCollaborationStateVector(secondPage))
      .toBe(await getCollaborationStateVector(firstPage))
    await expect
      .poll(() => getColumnValues(secondPage, 0, 1, 3))
      .toEqual(await getColumnValues(firstPage, 0, 1, 3))

    const firstFormulas = await Promise.all(
      [1, 2, 3].map((row) => getCellFormula(firstPage, row, 3)),
    )
    await expect
      .poll(() =>
        Promise.all(
          [1, 2, 3].map((row) => getCellFormula(secondPage, row, 3)),
        ),
      )
      .toEqual(firstFormulas)

    const settledStateVector = await getCollaborationStateVector(firstPage)

    for (let sample = 0; sample < 4; sample += 1) {
      await firstPage.waitForTimeout(100)
      expect(await getCollaborationStateVector(firstPage)).toBe(
        settledStateVector,
      )
      expect(await getCollaborationStateVector(secondPage)).toBe(
        settledStateVector,
      )
    }
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('shared filter synchronizes, recalculates, preserves manual hiding, and survives refresh', async ({
  browser,
}) => {
  const roomId = `shared-filter-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()
  const expectedRange = {
    startRow: 0,
    endRow: 3,
    startColumn: 0,
    endColumn: 3,
  }

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    await createSharedFilter(firstPage, 0, 0, 4, 4)
    await setSharedFilterValues(firstPage, 0, ['设计', '测试'])

    await expect.poll(() => getSharedFilterRange(secondPage)).toEqual(
      expectedRange,
    )
    await expect.poll(() => getFilteredOutRows(firstPage)).toEqual([2])
    await expect.poll(() => getFilteredOutRows(secondPage)).toEqual([2])

    await secondPage.evaluate((sheetId) => {
      window.__COLLABORATIVE_SHEET_E2E__?.hideRows(sheetId, 3, 1)
    }, INITIAL_SHEET_ID)
    await expect
      .poll(async () => (await getLayoutSnapshot(firstPage, 3, 0))?.rowVisible)
      .toBe(false)

    await firstPage.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => getFilteredOutRows(secondPage)).toEqual([])
    expect(await getSharedFilterRange(secondPage)).toEqual(expectedRange)
    expect((await getLayoutSnapshot(firstPage, 3, 0))?.rowVisible).toBe(false)

    await firstPage.keyboard.press('ControlOrMeta+y')
    await expect.poll(() => getFilteredOutRows(secondPage)).toEqual([2])

    await setCellValue(secondPage, INITIAL_SHEET_ID, 2, 0, '设计')
    await expect.poll(() => getFilteredOutRows(firstPage)).toEqual([])
    await setCellValue(secondPage, INITIAL_SHEET_ID, 2, 0, '开发')
    await expect.poll(() => getFilteredOutRows(firstPage)).toEqual([2])

    await secondPage.reload()
    await waitForSpreadsheet(secondPage)
    await expect.poll(() => getSharedFilterRange(secondPage)).toEqual(
      expectedRange,
    )
    await expect.poll(() => getFilteredOutRows(secondPage)).toEqual([2])
    expect((await getLayoutSnapshot(secondPage, 3, 0))?.rowVisible).toBe(false)

    await removeSharedFilter(firstPage)
    await expect.poll(() => getSharedFilterRange(secondPage)).toBeNull()
    await expect.poll(() => getFilteredOutRows(secondPage)).toEqual([])
    expect((await getLayoutSnapshot(secondPage, 3, 0))?.rowVisible).toBe(false)

    const settledStateVector = await getCollaborationStateVector(firstPage)
    await firstPage.waitForTimeout(400)
    expect(await getCollaborationStateVector(firstPage)).toBe(
      settledStateVector,
    )
    expect(await getCollaborationStateVector(secondPage)).toBe(
      settledStateVector,
    )
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('native data validation synchronizes with stable ranges and survives refresh', async ({
  browser,
}) => {
  const roomId = `data-validation-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()

  try {
    await Promise.all([firstPage.goto(documentPath), secondPage.goto(documentPath)])
    await Promise.all([waitForSpreadsheet(firstPage), waitForSpreadsheet(secondPage)])

    await setListDataValidation(
      firstPage,
      5,
      5,
      ['待处理', '进行中', '已完成'],
      true,
    )
    await expect.poll(() => getDataValidation(secondPage, 5, 5)).toMatchObject({
      type: 'listMultiple',
      formula1: '["待处理","进行中","已完成"]',
    })
    // Programmatic rule creation does not focus the sheet. Exercise the real
    // keyboard shortcut from the native canvas, as for conditional formatting.
    await firstPage.locator('[data-u-comp="render-canvas"]').last().click({
      position: { x: 120, y: 80 },
    })
    await firstPage.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => getDataValidation(secondPage, 5, 5)).toBeNull()
    await firstPage.keyboard.press('ControlOrMeta+y')
    await expect.poll(() => getDataValidation(secondPage, 5, 5)).toMatchObject({
      type: 'listMultiple',
    })

    await setCheckboxDataValidation(secondPage, 6, 6)
    await expect.poll(() => getDataValidation(firstPage, 6, 6)).toMatchObject({
      type: 'checkbox',
    })

    await firstPage.evaluate((sheetId) => {
      window.__COLLABORATIVE_SHEET_E2E__?.insertRows(sheetId, 0, 1)
    }, INITIAL_SHEET_ID)
    await expect.poll(() => getDataValidation(secondPage, 6, 5)).toMatchObject({
      type: 'listMultiple',
    })
    await expect.poll(() => getDataValidation(secondPage, 5, 5)).toBeNull()

    await clearDataValidation(secondPage, 6, 5)
    await expect.poll(() => getDataValidation(firstPage, 6, 5)).toBeNull()
    await secondPage.reload()
    await waitForSpreadsheet(secondPage)
    await expect.poll(() => getDataValidation(secondPage, 7, 6)).toMatchObject({
      type: 'checkbox',
    })
    const settledStateVector = await getCollaborationStateVector(firstPage)
    await firstPage.waitForTimeout(300)
    expect(await getCollaborationStateVector(firstPage)).toBe(settledStateVector)
    expect(await getCollaborationStateVector(secondPage)).toBe(settledStateVector)
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('native conditional formatting synchronizes with stable ranges and survives refresh', async ({
  browser,
}) => {
  const roomId = `conditional-formatting-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()

  try {
    await Promise.all([firstPage.goto(documentPath), secondPage.goto(documentPath)])
    await Promise.all([waitForSpreadsheet(firstPage), waitForSpreadsheet(secondPage)])

    const cfId = await setNumberConditionalFormatting(firstPage, 5, 4, 2, 1, 100)
    await expect.poll(() => getConditionalFormattingRules(secondPage)).toEqual([
      {
        cfId,
        priority: 0,
        ranges: [{ startRow: 5, endRow: 6, startColumn: 4, endColumn: 4 }],
        stopIfTrue: false,
        subType: 'number',
        type: 'highlightCell',
      },
    ])

    // Driver mutations do not guarantee DOM/editor focus. A real shortcut must
    // be tested from the native canvas, not from whichever page last loaded.
    await firstPage.locator('[data-u-comp="render-canvas"]').last().click({
      position: { x: 120, y: 80 },
    })
    await firstPage.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => getConditionalFormattingRules(secondPage)).toEqual([])
    await firstPage.keyboard.press('ControlOrMeta+y')
    await expect.poll(() => getConditionalFormattingRules(secondPage)).toHaveLength(1)

    const secondCfId = await setNumberConditionalFormatting(
      secondPage,
      8,
      4,
      1,
      1,
      200,
    )
    await expect
      .poll(async () => (await getConditionalFormattingRules(firstPage)).map((rule) => rule.cfId))
      .toEqual([secondCfId, cfId])
    await moveConditionalFormattingToTop(firstPage, cfId)
    await expect
      .poll(async () => (await getConditionalFormattingRules(secondPage)).map((rule) => rule.cfId))
      .toEqual([cfId, secondCfId])

    await secondPage.evaluate((sheetId) => {
      window.__COLLABORATIVE_SHEET_E2E__?.insertRows(sheetId, 0, 1)
    }, INITIAL_SHEET_ID)
    await expect.poll(() => getConditionalFormattingRules(firstPage)).toMatchObject([
      {
        cfId,
        ranges: [{ startRow: 6, endRow: 7, startColumn: 4, endColumn: 4 }],
      },
      {
        cfId: secondCfId,
        ranges: [{ startRow: 9, endRow: 9, startColumn: 4, endColumn: 4 }],
      },
    ])

    await secondPage.reload()
    await waitForSpreadsheet(secondPage)
    await expect.poll(() => getConditionalFormattingRules(secondPage)).toMatchObject([
      {
        cfId,
        ranges: [{ startRow: 6, endRow: 7, startColumn: 4, endColumn: 4 }],
      },
      {
        cfId: secondCfId,
        ranges: [{ startRow: 9, endRow: 9, startColumn: 4, endColumn: 4 }],
      },
    ])

    await deleteConditionalFormatting(secondPage, cfId)
    await deleteConditionalFormatting(secondPage, secondCfId)
    await expect.poll(() => getConditionalFormattingRules(firstPage)).toEqual([])
    const settledStateVector = await getCollaborationStateVector(firstPage)
    await firstPage.waitForTimeout(300)
    expect(await getCollaborationStateVector(firstPage)).toBe(settledStateVector)
    expect(await getCollaborationStateVector(secondPage)).toBe(settledStateVector)
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('personal filter mode stays local and restores the latest shared filter', async ({
  browser,
}) => {
  const roomId = `personal-filter-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    expect(await getSharedFilterModeSwitchVisible(firstPage)).toBe(true)
    expect(await getSharedFilterModeSwitchVisible(secondPage)).toBe(true)
    expect(await getSharedFilterMode(firstPage)).toBe(true)
    expect(await getSharedFilterMode(secondPage)).toBe(true)

    await createSharedFilter(firstPage, 0, 0, 4, 4)
    await setSharedFilterValues(firstPage, 0, ['设计', '测试'])
    await expect.poll(() => getFilteredOutRows(secondPage)).toEqual([2])

    const sharedStateVector = await getCollaborationStateVector(secondPage)
    await setSharedFilterMode(secondPage, false)
    await setSharedFilterValues(secondPage, 0, ['开发'])
    expect(await getSharedFilterMode(secondPage)).toBe(false)
    await expect.poll(() => getFilteredOutRows(secondPage)).toEqual([1, 3])
    expect(await getFilteredOutRows(firstPage)).toEqual([2])
    expect(await getCollaborationStateVector(secondPage)).toBe(
      sharedStateVector,
    )

    await setSharedFilterValues(firstPage, 0, ['设计'])
    await expect.poll(() => getFilteredOutRows(firstPage)).toEqual([2, 3])
    expect(await getFilteredOutRows(secondPage)).toEqual([1, 3])

    await secondPage.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => getFilteredOutRows(secondPage)).toEqual([2])
    expect(await getFilteredOutRows(firstPage)).toEqual([2, 3])
    await secondPage.keyboard.press('ControlOrMeta+y')
    await expect.poll(() => getFilteredOutRows(secondPage)).toEqual([1, 3])

    await removeSharedFilter(secondPage)
    expect(await getSharedFilterRange(secondPage)).toBeNull()
    expect(await getSharedFilterRange(firstPage)).toMatchObject({
      startRow: 0,
      endRow: 3,
      startColumn: 0,
      endColumn: 3,
    })

    await setSharedFilterMode(secondPage, true)
    expect(await getSharedFilterMode(secondPage)).toBe(true)
    await expect.poll(() => getFilteredOutRows(secondPage)).toEqual([2, 3])
    expect(await getSharedFilterRange(secondPage)).toMatchObject({
      startRow: 0,
      endRow: 3,
      startColumn: 0,
      endColumn: 3,
    })

    await setSharedFilterMode(secondPage, false)
    await setSharedFilterValues(secondPage, 0, ['测试'])
    await expect.poll(() => getFilteredOutRows(secondPage)).toEqual([1, 2])
    await secondPage.reload()
    await waitForSpreadsheet(secondPage)
    expect(await getSharedFilterMode(secondPage)).toBe(true)
    await expect.poll(() => getFilteredOutRows(secondPage)).toEqual([2, 3])
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('shared filter keeps stable anchors through row and column changes', async ({
  browser,
}) => {
  const roomId = `filter-structure-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    await createSharedFilter(firstPage, 0, 0, 4, 4)
    await setSharedFilterValues(firstPage, 0, ['设计', '测试'])
    await expect.poll(() => getFilteredOutRows(secondPage)).toEqual([2])

    await firstPage.evaluate((sheetId) => {
      window.__COLLABORATIVE_SHEET_E2E__?.insertRows(sheetId, 2, 1)
    }, INITIAL_SHEET_ID)
    await expect.poll(() => getSharedFilterRange(secondPage)).toEqual({
      startRow: 0,
      endRow: 4,
      startColumn: 0,
      endColumn: 3,
    })
    await expect.poll(() => getFilteredOutRows(secondPage)).toEqual([2, 3])

    await firstPage.evaluate((sheetId) => {
      window.__COLLABORATIVE_SHEET_E2E__?.insertColumns(sheetId, 0, 1)
    }, INITIAL_SHEET_ID)
    await expect.poll(() => getSharedFilterRange(secondPage)).toEqual({
      startRow: 0,
      endRow: 4,
      startColumn: 1,
      endColumn: 4,
    })
    await expect.poll(() => getFilteredOutRows(secondPage)).toEqual([2, 3])

    await secondPage.evaluate((sheetId) => {
      window.__COLLABORATIVE_SHEET_E2E__?.deleteColumns(sheetId, 0, 1)
    }, INITIAL_SHEET_ID)
    await expect.poll(() => getSharedFilterRange(firstPage)).toEqual({
      startRow: 0,
      endRow: 4,
      startColumn: 0,
      endColumn: 3,
    })

    await secondPage.evaluate((sheetId) => {
      window.__COLLABORATIVE_SHEET_E2E__?.deleteRows(sheetId, 1, 1)
    }, INITIAL_SHEET_ID)
    await expect.poll(() => getSharedFilterRange(firstPage)).toEqual({
      startRow: 0,
      endRow: 3,
      startColumn: 0,
      endColumn: 3,
    })
    await expect.poll(() => getFilteredOutRows(firstPage)).toEqual([1, 2])
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('offline shared filter criteria on different columns merge and converge', async ({
  browser,
}) => {
  const roomId = `filter-concurrent-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    await Promise.all([disconnect(firstPage), disconnect(secondPage)])
    await Promise.all([
      (async () => {
        await createSharedFilter(firstPage, 0, 0, 4, 4)
        await setSharedFilterValues(firstPage, 0, ['设计'])
      })(),
      (async () => {
        await createSharedFilter(secondPage, 0, 0, 4, 4)
        await setSharedFilterValues(secondPage, 2, ['3', '26'])
      })(),
    ])
    await Promise.all([reconnect(firstPage), reconnect(secondPage)])

    await expect.poll(() => getFilteredOutRows(firstPage)).toEqual([2, 3])
    await expect.poll(() => getFilteredOutRows(secondPage)).toEqual([2, 3])
    await expect
      .poll(() => getCollaborationStateVector(secondPage))
      .toBe(await getCollaborationStateVector(firstPage))

    const settledStateVector = await getCollaborationStateVector(firstPage)
    await firstPage.waitForTimeout(400)
    expect(await getCollaborationStateVector(firstPage)).toBe(
      settledStateVector,
    )
    expect(await getCollaborationStateVector(secondPage)).toBe(
      settledStateVector,
    )
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('offline concurrent row and column changes converge with formula references', async ({
  browser,
}) => {
  const roomId = `structure-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()
  const firstRowLabel = '窗口 A 离线行'
  const secondRowLabel = '窗口 B 离线行'
  const firstColumnLabel = '窗口 A 离线列'
  const secondColumnLabel = '窗口 B 离线列'

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    await Promise.all([disconnect(firstPage), disconnect(secondPage)])
    await Promise.all([
      insertOfflineRow(firstPage, 2, firstRowLabel),
      insertOfflineRow(secondPage, 2, secondRowLabel),
    ])
    await Promise.all([reconnect(firstPage), reconnect(secondPage)])

    await expect
      .poll(() => getDimensionCount(firstPage))
      .toEqual({ columns: 26, rows: 102 })
    await expect
      .poll(() => getDimensionCount(secondPage))
      .toEqual({ columns: 26, rows: 102 })
    await expect
      .poll(async () =>
        (await getColumnValues(firstPage, 0, 0, 8)).filter(
          (value) => value === firstRowLabel || value === secondRowLabel,
        ),
      )
      .toHaveLength(2)
    await expect
      .poll(() => getColumnValues(secondPage, 0, 0, 8))
      .toEqual(await getColumnValues(firstPage, 0, 0, 8))

    const rowLabels = await getColumnValues(firstPage, 0, 0, 8)
    const developmentRow = rowLabels.indexOf('开发')
    const totalRow = rowLabels.indexOf('合计')

    expect(developmentRow).toBeGreaterThan(1)
    expect(totalRow).toBeGreaterThan(developmentRow)
    await expect
      .poll(() => getCellFormula(firstPage, developmentRow, 3))
      .toBe(`=B${developmentRow + 1}*C${developmentRow + 1}`)
    await expect
      .poll(() => getCellFormula(secondPage, developmentRow, 3))
      .toBe(`=B${developmentRow + 1}*C${developmentRow + 1}`)
    await expect
      .poll(() => getCellFormula(firstPage, totalRow, 3))
      .toBe(`=SUM(D2:D${totalRow})`)

    const firstRowIndex = rowLabels.indexOf(firstRowLabel)
    const secondRowIndex = rowLabels.indexOf(secondRowLabel)

    expect(firstRowIndex).toBeGreaterThan(0)
    expect(secondRowIndex).toBeGreaterThan(0)
    await Promise.all([disconnect(firstPage), disconnect(secondPage)])
    await Promise.all([
      deleteOfflineRow(firstPage, firstRowIndex),
      deleteOfflineRow(secondPage, secondRowIndex),
    ])
    await Promise.all([reconnect(firstPage), reconnect(secondPage)])

    await expect
      .poll(() => getDimensionCount(firstPage))
      .toEqual({ columns: 26, rows: 100 })
    await expect
      .poll(() => getDimensionCount(secondPage))
      .toEqual({ columns: 26, rows: 100 })
    await expect
      .poll(() => getColumnValues(firstPage, 0, 0, 5))
      .toEqual(['项目', '设计', '开发', '测试', '合计'])
    await expect.poll(() => getCellFormula(firstPage, 2, 3)).toBe('=B3*C3')
    await expect
      .poll(() => getCollaborativeCellFormula(firstPage, 2, 3))
      .toBe('=B3*C3')
    await expect
      .poll(() => getCellFormula(secondPage, 4, 3))
      .toBe('=SUM(D2:D4)')
    await expect
      .poll(() => getCollaborativeCellFormula(secondPage, 4, 3))
      .toBe('=SUM(D2:D4)')

    await Promise.all([disconnect(firstPage), disconnect(secondPage)])
    await Promise.all([
      insertOfflineColumn(firstPage, 1, firstColumnLabel),
      insertOfflineColumn(secondPage, 1, secondColumnLabel),
    ])
    await Promise.all([reconnect(firstPage), reconnect(secondPage)])

    await expect
      .poll(() => getDimensionCount(firstPage))
      .toEqual({ columns: 28, rows: 100 })
    await expect
      .poll(() => getDimensionCount(secondPage))
      .toEqual({ columns: 28, rows: 100 })
    await expect
      .poll(() => getRowValues(secondPage, 0, 0, 7))
      .toEqual(await getRowValues(firstPage, 0, 0, 7))

    const columnLabels = await getRowValues(firstPage, 0, 0, 7)
    const priceColumn = columnLabels.indexOf('单价')
    const quantityColumn = columnLabels.indexOf('数量')
    const amountColumn = columnLabels.indexOf('金额')

    expect(columnLabels).toEqual(
      expect.arrayContaining([firstColumnLabel, secondColumnLabel]),
    )
    expect(priceColumn).toBeGreaterThan(2)
    expect(quantityColumn).toBe(priceColumn + 1)
    expect(amountColumn).toBe(quantityColumn + 1)
    await expect
      .poll(() => getCellFormula(firstPage, 1, amountColumn))
      .toBe(`=${columnName(priceColumn)}2*${columnName(quantityColumn)}2`)
    await expect
      .poll(() => getCellFormula(secondPage, 4, amountColumn))
      .toBe(
        `=SUM(${columnName(amountColumn)}2:${columnName(amountColumn)}4)`,
      )

    const firstColumnIndex = columnLabels.indexOf(firstColumnLabel)
    const secondColumnIndex = columnLabels.indexOf(secondColumnLabel)

    expect(firstColumnIndex).toBeGreaterThan(0)
    expect(secondColumnIndex).toBeGreaterThan(0)
    await Promise.all([disconnect(firstPage), disconnect(secondPage)])
    await Promise.all([
      deleteOfflineColumn(firstPage, firstColumnIndex),
      deleteOfflineColumn(secondPage, secondColumnIndex),
    ])
    await Promise.all([reconnect(firstPage), reconnect(secondPage)])

    await expect
      .poll(() => getDimensionCount(firstPage))
      .toEqual({ columns: 26, rows: 100 })
    await expect
      .poll(() => getDimensionCount(secondPage))
      .toEqual({ columns: 26, rows: 100 })
    await expect
      .poll(() => getRowValues(firstPage, 0, 0, 4))
      .toEqual(['项目', '单价', '数量', '金额'])
    await expect.poll(() => getCellFormula(firstPage, 1, 3)).toBe('=B2*C2')
    await expect
      .poll(() => getCellFormula(secondPage, 4, 3))
      .toBe('=SUM(D2:D4)')
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('merged ranges, dimensions, visibility, and freeze survive structure changes', async ({
  browser,
}) => {
  const roomId = `layout-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    const fixedRowHeights = [...DEMO_ROW_HEIGHTS, 41]
    await firstPage.evaluate((sheetId) => {
      window.__COLLABORATIVE_SHEET_E2E__?.setRowHeight(sheetId, 10, 41)
    }, INITIAL_SHEET_ID)
    await expect
      .poll(async () => (await getLayoutSnapshot(secondPage, 10, 0))?.rowHeight)
      .toBe(41)

    await resizeFirstDemoColumnWithMouse(firstPage, 72)
    await expect
      .poll(async () => (await getLayoutSnapshot(firstPage, 3, 0))?.columnWidth)
      .toBeLessThan(100)
    for (const [index, expectedHeight] of fixedRowHeights.entries()) {
      const row = index < DEMO_ROW_HEIGHTS.length ? index : 10
      await expect
        .poll(async () => (await getLayoutSnapshot(firstPage, row, 0))?.rowHeight)
        .toBe(expectedHeight)
      await expect
        .poll(async () => (await getLayoutSnapshot(secondPage, row, 0))?.rowHeight)
        .toBe(expectedHeight)
    }

    await firstPage.evaluate((sheetId) => {
      window.__COLLABORATIVE_SHEET_E2E__?.mergeCells(sheetId, 5, 0, 2, 2)
    }, INITIAL_SHEET_ID)
    await expect
      .poll(async () => (await getLayoutSnapshot(secondPage, 5, 0))?.mergedRanges)
      .toContainEqual({
        startRow: 5,
        endRow: 6,
        startColumn: 0,
        endColumn: 1,
      })

    await firstPage.evaluate((sheetId) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      driver?.insertRows(sheetId, 5, 1)
      driver?.insertColumns(sheetId, 0, 1)
    }, INITIAL_SHEET_ID)
    await expect
      .poll(() => getDimensionCount(secondPage))
      .toEqual({ columns: 27, rows: 101 })
    await expect
      .poll(async () => (await getLayoutSnapshot(secondPage, 6, 1))?.mergedRanges)
      .toContainEqual({
        startRow: 6,
        endRow: 7,
        startColumn: 1,
        endColumn: 2,
      })

    await secondPage.evaluate((sheetId) => {
      window.__COLLABORATIVE_SHEET_E2E__?.unmergeCells(
        sheetId,
        6,
        1,
        2,
        2,
      )
    }, INITIAL_SHEET_ID)
    await expect
      .poll(async () => (await getLayoutSnapshot(firstPage, 6, 1))?.mergedRanges)
      .toEqual([])

    await secondPage.evaluate((sheetId) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      driver?.deleteRows(sheetId, 5, 1)
      driver?.deleteColumns(sheetId, 0, 1)
    }, INITIAL_SHEET_ID)
    await expect
      .poll(() => getDimensionCount(firstPage))
      .toEqual({ columns: 26, rows: 100 })

    await firstPage.evaluate((sheetId) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      driver?.setRowHeight(sheetId, 2, 48)
      driver?.setColumnWidth(sheetId, 2, 164)
      driver?.hideRows(sheetId, 2, 1)
      driver?.hideColumns(sheetId, 2, 1)
    }, INITIAL_SHEET_ID)
    await expect.poll(() => getLayoutSnapshot(secondPage, 2, 2)).toMatchObject({
      columnVisible: false,
      columnWidth: 164,
      rowHeight: 48,
      rowVisible: false,
    })

    await firstPage.evaluate((sheetId) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      driver?.insertRows(sheetId, 2, 1)
      driver?.insertColumns(sheetId, 2, 1)
    }, INITIAL_SHEET_ID)
    await expect
      .poll(() => getDimensionCount(secondPage))
      .toEqual({ columns: 27, rows: 101 })
    await expect.poll(() => getLayoutSnapshot(secondPage, 3, 3)).toMatchObject({
      columnVisible: false,
      columnWidth: 164,
      rowHeight: 48,
      rowVisible: false,
    })

    await secondPage.evaluate((sheetId) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      driver?.showRows(sheetId, 3, 1)
      driver?.showColumns(sheetId, 3, 1)
      driver?.setRowHeight(sheetId, 3, 56)
      driver?.setColumnWidth(sheetId, 3, 176)
    }, INITIAL_SHEET_ID)
    await expect.poll(() => getLayoutSnapshot(firstPage, 3, 3)).toMatchObject({
      columnVisible: true,
      columnWidth: 176,
      rowHeight: 56,
      rowVisible: true,
    })

    await secondPage.evaluate((sheetId) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      driver?.deleteRows(sheetId, 2, 1)
      driver?.deleteColumns(sheetId, 2, 1)
    }, INITIAL_SHEET_ID)
    await expect.poll(() => getLayoutSnapshot(firstPage, 2, 2)).toMatchObject({
      columnVisible: true,
      columnWidth: 176,
      rowHeight: 56,
      rowVisible: true,
    })

    await firstPage.evaluate((sheetId) => {
      window.__COLLABORATIVE_SHEET_E2E__?.setFreeze(sheetId, {
        startRow: 2,
        startColumn: 2,
        xSplit: 2,
        ySplit: 2,
      })
    }, INITIAL_SHEET_ID)
    await expect.poll(() => getLayoutSnapshot(secondPage, 2, 2)).toMatchObject({
      freeze: { startRow: 2, startColumn: 2, xSplit: 2, ySplit: 2 },
    })

    await firstPage.evaluate((sheetId) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      driver?.insertRows(sheetId, 0, 1)
      driver?.insertColumns(sheetId, 0, 1)
    }, INITIAL_SHEET_ID)
    await expect.poll(() => getLayoutSnapshot(secondPage, 3, 3)).toMatchObject({
      freeze: { startRow: 3, startColumn: 3, xSplit: 3, ySplit: 3 },
    })

    await secondPage.evaluate((sheetId) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      driver?.deleteRows(sheetId, 0, 1)
      driver?.deleteColumns(sheetId, 0, 1)
    }, INITIAL_SHEET_ID)
    await expect.poll(() => getLayoutSnapshot(firstPage, 2, 2)).toMatchObject({
      freeze: { startRow: 2, startColumn: 2, xSplit: 2, ySplit: 2 },
    })

    await secondPage.evaluate((sheetId) => {
      window.__COLLABORATIVE_SHEET_E2E__?.cancelFreeze(sheetId)
    }, INITIAL_SHEET_ID)
    await expect.poll(() => getLayoutSnapshot(firstPage, 2, 2)).toMatchObject({
      freeze: { startRow: -1, startColumn: -1, xSplit: 0, ySplit: 0 },
    })

    await secondPage.reload()
    await waitForSpreadsheet(secondPage)
    await expect.poll(() => getLayoutSnapshot(secondPage, 2, 2)).toMatchObject({
      columnVisible: true,
      columnWidth: 176,
      freeze: { startRow: -1, startColumn: -1, xSplit: 0, ySplit: 0 },
      mergedRanges: [],
      rowHeight: 56,
      rowVisible: true,
    })
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('wrapped content auto height synchronizes and survives refresh', async ({
  browser,
}) => {
  const roomId = `auto-height-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()
  const row = 10
  const column = 4
  const longText =
    '这是用于验证自动换行行高持久化的长文本。刷新浏览器以后，文字仍应完整换行，所在行也不能恢复成默认短行高。'

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    await firstPage.evaluate(
      ({ sheetId, row, column, value }) => {
        const driver = window.__COLLABORATIVE_SHEET_E2E__
        driver?.setColumnWidth(sheetId, column, 90)
        driver?.setCellValue(sheetId, row, column, value)
        driver?.setCellWrap(sheetId, row, column, true)
      },
      { sheetId: INITIAL_SHEET_ID, row, column, value: longText },
    )

    await expect
      .poll(async () => (await getLayoutSnapshot(firstPage, row, column))?.rowHeight)
      .toBeGreaterThan(40)
    const automaticHeight =
      (await getLayoutSnapshot(firstPage, row, column))?.rowHeight

    expect(automaticHeight).toBeDefined()
    await expect
      .poll(async () => (await getLayoutSnapshot(secondPage, row, column))?.rowHeight)
      .toBe(automaticHeight)
    await expect
      .poll(() =>
        secondPage.evaluate(
          ({ sheetId, row, column }) =>
            window.__COLLABORATIVE_SHEET_E2E__?.getCellWrap(
              sheetId,
              row,
              column,
            ),
          { sheetId: INITIAL_SHEET_ID, row, column },
        ),
      )
      .toBe(true)

    await secondPage.reload()
    await waitForSpreadsheet(secondPage)
    await expect
      .poll(async () => (await getLayoutSnapshot(secondPage, row, column))?.rowHeight)
      .toBe(automaticHeight)
    await expect
      .poll(() => getCellValue(secondPage, INITIAL_SHEET_ID, row, column))
      .toBe(longText)
    await expect
      .poll(() =>
        secondPage.evaluate(
          ({ sheetId, row, column }) =>
            window.__COLLABORATIVE_SHEET_E2E__?.getCellWrap(
              sheetId,
              row,
              column,
            ),
          { sheetId: INITIAL_SHEET_ID, row, column },
        ),
      )
      .toBe(true)
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('native wrapped paste recalculates automatic heights but preserves fixed heights across peers and reload', async ({ browser }) => {
  const path = `/collaborative-sheet/paste-height-${randomUUID()}`
  const a = await browser.newPage()
  const b = await browser.newPage()
  const text = '粘贴后自动换行与行高需要同步。'.repeat(12)
  const source = { startRow: 10, endRow: 10, startColumn: 4, endColumn: 4 }
  const target = (row: number) => ({ startRow: row, endRow: row, startColumn: 4, endColumn: 4 })
  try {
    await a.goto(path); await waitForSpreadsheet(a)
    await b.goto(path); await waitForSpreadsheet(b)
    await a.evaluate(({ sheetId, text }) => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.setColumnWidth(sheetId, 4, 90)
      d.setCellValue(sheetId, 10, 4, text)
      d.setCellWrap(sheetId, 10, 4, true)
      d.setRowHeight(sheetId, 12, 48)
    }, { sheetId: INITIAL_SHEET_ID, text })
    for (const row of [11, 12]) {
      expect(await a.evaluate(({ sheetId, source, target }) => window.__COLLABORATIVE_SHEET_E2E__!
        .copyRange(sheetId, source, sheetId, target), { sheetId: INITIAL_SHEET_ID, source, target: target(row) })).toBe(true)
      await expect.poll(() => getCellValue(b, INITIAL_SHEET_ID, row, 4)).toBe(text)
    }
    await expect.poll(() => a.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getRowHeight(sheetId, 11), INITIAL_SHEET_ID)).toBeGreaterThan(48)
    const height = await a.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getRowHeight(sheetId, 11), INITIAL_SHEET_ID)
    const heights = (page: Page) => page.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      return [d.getRowHeight(sheetId, 11), d.getRowHeight(sheetId, 12)]
    }, INITIAL_SHEET_ID)
    await expect.poll(() => heights(b)).toEqual([height, 48])
    await expect.poll(() => heights(a)).toEqual([height, 48])
    await b.reload(); await waitForSpreadsheet(b)
    await expect.poll(() => heights(b)).toEqual([height, 48])
    await expect.poll(() => getCellValue(b, INITIAL_SHEET_ID, 11, 4)).toBe(text)
  } finally { await a.close(); await b.close() }
})

test('native double-click replacement and F2 keep percent values and real formulas collaborative', async ({ browser }) => {
  const path = `/collaborative-sheet/native-edit-${randomUUID()}`
  const a = await browser.newPage()
  const b = await browser.newPage()
  const x = DEMO_GRID_LEFT + DEMO_COLUMN_WIDTHS[0] + DEMO_COLUMN_WIDTHS[1] / 2
  const y = DEMO_GRID_TOP + DEMO_ROW_HEIGHTS[0] + DEMO_ROW_HEIGHTS[1] / 2
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  try {
    await a.goto(path); await waitForSpreadsheet(a)
    await b.goto(path); await waitForSpreadsheet(b)
    await setCellValue(a, INITIAL_SHEET_ID, 1, 1, 0.25)
    await a.mouse.click(x, y)
    await a.getByRole('button', { name: '百分比' }).click()
    await expect.poll(() => getCellNumberFormat(b, INITIAL_SHEET_ID, 1, 1)).toBe('0%')
    await a.mouse.dblclick(x, y)
    // 1.0.4 keeps a native caret on double-click rather than selecting the
    // numeric portion. Explicitly select the input for a whole-value replacement.
    await a.keyboard.press('ControlOrMeta+a')
    await a.keyboard.type('50%'); await a.keyboard.press('Enter')
    await expect.poll(() => getCellDisplayValue(b, INITIAL_SHEET_ID, 1, 1)).toBe('50%')
    await a.mouse.click(x, y); await a.keyboard.press('F2'); await a.keyboard.press('Enter')
    await expect.poll(() => getCellDisplayValue(b, INITIAL_SHEET_ID, 1, 1)).toBe('50%')
    await a.mouse.dblclick(x, y)
    // Percentage editing retains the % suffix. Replace the whole input when
    // switching to a real formula, independent of the native caret position.
    await a.keyboard.press('ControlOrMeta+a')
    await a.keyboard.type('=SUM(1,2)'); await a.keyboard.press('Enter')
    await expect.poll(() => getCellFormula(b, 1, 1)).toBe('=SUM(1,2)')
    await expect.poll(() => getCellDisplayValue(b, INITIAL_SHEET_ID, 1, 1)).toBe('300%')
    await a.mouse.click(x, y); await a.keyboard.press('F2'); await a.keyboard.press('Enter')
    await expect.poll(() => getCellFormula(b, 1, 1)).toBe('=SUM(1,2)')
    await a.mouse.dblclick(x, y); await a.keyboard.press('Enter')
    await expect.poll(() => getCellFormula(b, 1, 1)).toBe('=SUM(1,2)')
    await b.reload(); await waitForSpreadsheet(b)
    await expect.poll(() => getCellFormula(b, 1, 1)).toBe('=SUM(1,2)')
    await expect.poll(() => getCellDisplayValue(b, INITIAL_SHEET_ID, 1, 1)).toBe('300%')
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})

test('worksheet rename, reorder, and deletion preserve each client focus', async ({
  browser,
}) => {
  const roomId = `worksheets-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    const detailSheetId = await insertSheet(firstPage, '明细')
    const summarySheetId = await insertSheet(firstPage, '统计')
    const initialOrder = [INITIAL_SHEET_ID, detailSheetId, summarySheetId]

    await expect.poll(() => getSheetIds(firstPage)).toEqual(initialOrder)
    await expect.poll(() => getSheetIds(secondPage)).toEqual(initialOrder)
    expect(await getActiveSheetId(secondPage)).toBe(INITIAL_SHEET_ID)

    await setActiveSheet(firstPage, INITIAL_SHEET_ID)
    await setActiveSheet(secondPage, detailSheetId)
    await renameSheet(secondPage, INITIAL_SHEET_ID, '年度预算')
    await expect
      .poll(() => getSheetNames(firstPage))
      .toEqual(['年度预算', '明细', '统计'])
    await expect
      .poll(() => getSheetNames(secondPage))
      .toEqual(['年度预算', '明细', '统计'])
    expect(await getActiveSheetId(firstPage)).toBe(INITIAL_SHEET_ID)
    expect(await getActiveSheetId(secondPage)).toBe(detailSheetId)

    await moveSheet(firstPage, summarySheetId, 0)
    const firstReorder = [summarySheetId, INITIAL_SHEET_ID, detailSheetId]
    await expect.poll(() => getSheetIds(firstPage)).toEqual(firstReorder)
    await expect.poll(() => getSheetIds(secondPage)).toEqual(firstReorder)
    expect(await getActiveSheetId(firstPage)).toBe(INITIAL_SHEET_ID)
    expect(await getActiveSheetId(secondPage)).toBe(detailSheetId)

    await moveSheet(secondPage, detailSheetId, 0)
    const secondReorder = [detailSheetId, summarySheetId, INITIAL_SHEET_ID]
    await expect.poll(() => getSheetIds(firstPage)).toEqual(secondReorder)
    await expect.poll(() => getSheetIds(secondPage)).toEqual(secondReorder)
    expect(await getActiveSheetId(firstPage)).toBe(INITIAL_SHEET_ID)
    expect(await getActiveSheetId(secondPage)).toBe(detailSheetId)

    expect(await deleteSheet(firstPage, summarySheetId)).toBe(true)
    await expect
      .poll(() => getSheetIds(firstPage))
      .toEqual([detailSheetId, INITIAL_SHEET_ID])
    await expect
      .poll(() => getSheetIds(secondPage))
      .toEqual([detailSheetId, INITIAL_SHEET_ID])
    expect(await getActiveSheetId(firstPage)).toBe(INITIAL_SHEET_ID)
    expect(await getActiveSheetId(secondPage)).toBe(detailSheetId)

    expect(await deleteSheet(firstPage, detailSheetId)).toBe(true)
    await expect.poll(() => getSheetIds(firstPage)).toEqual([INITIAL_SHEET_ID])
    await expect.poll(() => getSheetIds(secondPage)).toEqual([INITIAL_SHEET_ID])
    expect(await getActiveSheetId(firstPage)).toBe(INITIAL_SHEET_ID)
    await expect.poll(() => getActiveSheetId(secondPage)).toBe(INITIAL_SHEET_ID)

    await Promise.all([firstPage.reload(), secondPage.reload()])
    await Promise.all([
      waitForSpreadsheet(firstPage),
      waitForSpreadsheet(secondPage),
    ])
    await expect.poll(() => getSheetIds(firstPage)).toEqual([INITIAL_SHEET_ID])
    await expect.poll(() => getSheetIds(secondPage)).toEqual([INITIAL_SHEET_ID])
    await expect.poll(() => getSheetNames(firstPage)).toEqual(['年度预算'])
    await expect.poll(() => getSheetNames(secondPage)).toEqual(['年度预算'])
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('sustained concurrent and offline edits converge without write loops', async ({
  browser,
}) => {
  const roomId = `stability-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()
  const startRow = 10
  const editCount = 48
  const firstOnlineValues = Array.from(
    { length: editCount },
    (_, index) => `窗口 A 在线 ${index}`,
  )
  const secondOnlineValues = Array.from(
    { length: editCount },
    (_, index) => `窗口 B 在线 ${index}`,
  )
  const firstOfflineValues = Array.from(
    { length: editCount },
    (_, index) => `窗口 A 离线 ${index}`,
  )
  const secondOnlineWhileOfflineValues = Array.from(
    { length: editCount },
    (_, index) => `窗口 B 持续在线 ${index}`,
  )

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    await Promise.all([
      setColumnValues(firstPage, 4, startRow, firstOnlineValues),
      setColumnValues(secondPage, 5, startRow, secondOnlineValues),
    ])
    await expect
      .poll(() => getColumnValues(secondPage, 4, startRow, editCount))
      .toEqual(firstOnlineValues)
    await expect
      .poll(() => getColumnValues(firstPage, 5, startRow, editCount))
      .toEqual(secondOnlineValues)

    await Promise.all([
      firstPage.evaluate((sheetId) => {
        const driver = window.__COLLABORATIVE_SHEET_E2E__
        if (!driver) {
          throw new Error('Spreadsheet E2E driver is not ready.')
        }

        for (let index = 0; index < 16; index += 1) {
          driver.setCellValue(sheetId, 1, 1, 10 + index)
        }
      }, INITIAL_SHEET_ID),
      secondPage.evaluate((sheetId) => {
        const driver = window.__COLLABORATIVE_SHEET_E2E__
        if (!driver) {
          throw new Error('Spreadsheet E2E driver is not ready.')
        }

        for (let index = 0; index < 16; index += 1) {
          driver.setCellValue(sheetId, 1, 2, 2 + index)
        }
      }, INITIAL_SHEET_ID),
    ])
    await Promise.all([
      setCellValue(firstPage, INITIAL_SHEET_ID, 1, 1, 25),
      setCellValue(secondPage, INITIAL_SHEET_ID, 1, 2, 8),
    ])
    await expect
      .poll(() => getCellDisplayValue(firstPage, INITIAL_SHEET_ID, 1, 3))
      .toContain('200')
    await expect
      .poll(() => getCellDisplayValue(secondPage, INITIAL_SHEET_ID, 1, 3))
      .toContain('200')

    await disconnect(firstPage)
    await Promise.all([
      setColumnValues(firstPage, 6, startRow, firstOfflineValues),
      setColumnValues(
        secondPage,
        7,
        startRow,
        secondOnlineWhileOfflineValues,
      ),
    ])
    await Promise.all([
      setCellValue(firstPage, INITIAL_SHEET_ID, 70, 8, '窗口 A 冲突值'),
      setCellValue(secondPage, INITIAL_SHEET_ID, 70, 8, '窗口 B 冲突值'),
    ])
    expect(await getCellValue(secondPage, INITIAL_SHEET_ID, startRow, 6)).toBe(
      null,
    )
    expect(await getCellValue(firstPage, INITIAL_SHEET_ID, startRow, 7)).toBe(
      null,
    )

    await reconnect(firstPage)
    await expect
      .poll(() => getColumnValues(secondPage, 6, startRow, editCount))
      .toEqual(firstOfflineValues)
    await expect
      .poll(() => getColumnValues(firstPage, 7, startRow, editCount))
      .toEqual(secondOnlineWhileOfflineValues)
    await expect
      .poll(async () => {
        const [firstValue, secondValue] = await Promise.all([
          getCellValue(firstPage, INITIAL_SHEET_ID, 70, 8),
          getCellValue(secondPage, INITIAL_SHEET_ID, 70, 8),
        ])
        return firstValue === secondValue ? firstValue : null
      })
      .toMatch(/窗口 [AB] 冲突值/)

    await setCellValue(
      firstPage,
      INITIAL_SHEET_ID,
      1,
      2,
      'stability-error',
    )
    await expect
      .poll(() => getCellDisplayValue(firstPage, INITIAL_SHEET_ID, 1, 3))
      .toBe('#VALUE!')
    await expect
      .poll(() => getCellDisplayValue(secondPage, INITIAL_SHEET_ID, 1, 3))
      .toBe('#VALUE!')
    await setCellValue(secondPage, INITIAL_SHEET_ID, 1, 2, 8)
    await expect
      .poll(() => getCellDisplayValue(firstPage, INITIAL_SHEET_ID, 1, 3))
      .toContain('200')
    await expect
      .poll(() => getCellDisplayValue(secondPage, INITIAL_SHEET_ID, 1, 3))
      .toContain('200')

    await firstPage.waitForTimeout(600)
    const settledStateVector = await getCollaborationStateVector(firstPage)
    expect(settledStateVector).not.toBe('')
    expect(await getCollaborationStateVector(secondPage)).toBe(
      settledStateVector,
    )
    for (let sample = 0; sample < 6; sample += 1) {
      await firstPage.waitForTimeout(200)
      expect(await getCollaborationStateVector(firstPage)).toBe(
        settledStateVector,
      )
      expect(await getCollaborationStateVector(secondPage)).toBe(
        settledStateVector,
      )
      expect(
        await getCellDisplayValue(firstPage, INITIAL_SHEET_ID, 1, 3),
      ).toContain('200')
      expect(
        await getCellDisplayValue(secondPage, INITIAL_SHEET_ID, 1, 3),
      ).toContain('200')
    }

    await secondPage.reload()
    await waitForSpreadsheet(secondPage)
    await expect
      .poll(() => getColumnValues(secondPage, 4, startRow, editCount))
      .toEqual(firstOnlineValues)
    await expect
      .poll(() => getColumnValues(secondPage, 6, startRow, editCount))
      .toEqual(firstOfflineValues)
    await expect
      .poll(() => getCollaborationStateVector(secondPage))
      .toBe(settledStateVector)
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('twenty-thousand-cell batch converges and survives a browser refresh', async ({
  browser,
}) => {
  test.setTimeout(180_000)

  const roomId = `large-document-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()
  const rowCount = 200
  const columnCount = 100
  const values = Array.from({ length: rowCount }, (_, row) =>
    Array.from(
      { length: columnCount },
      (_, column) => row * columnCount + column,
    ),
  )

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    await firstPage.evaluate(
      ({ sheetId, rowCount, columnCount }) => {
        const driver = window.__COLLABORATIVE_SHEET_E2E__
        if (!driver) {
          throw new Error('Spreadsheet E2E driver is not ready.')
        }

        driver.insertRows(
          sheetId,
          driver.getRowCount(sheetId) - 1,
          rowCount - 100,
        )
        driver.insertColumns(
          sheetId,
          driver.getColumnCount(sheetId) - 1,
          columnCount - 26,
        )
      },
      { sheetId: INITIAL_SHEET_ID, rowCount, columnCount },
    )

    await expect
      .poll(() => getDimensionCount(secondPage), { timeout: 30_000 })
      .toEqual({ columns: columnCount, rows: rowCount })

    await setCellValues(
      firstPage,
      INITIAL_SHEET_ID,
      0,
      0,
      values,
    )

    await expect
      .poll(
        () =>
          getCellValue(
            secondPage,
            INITIAL_SHEET_ID,
            rowCount - 1,
            columnCount - 1,
          ),
        { timeout: 60_000 },
      )
      .toBe(rowCount * columnCount - 1)
    expect(await getCellValue(secondPage, INITIAL_SHEET_ID, 75, 44)).toBe(
      7_544,
    )

    await secondPage.reload()
    await waitForSpreadsheet(secondPage)
    expectInitializationPerformance(
      await getLatestInitializationPerformance(secondPage),
      roomId,
    )
    expect(
      await getCellValue(
        secondPage,
        INITIAL_SHEET_ID,
        rowCount - 1,
        columnCount - 1,
      ),
    ).toBe(rowCount * columnCount - 1)
    expect(await getCellValue(secondPage, INITIAL_SHEET_ID, 0, 0)).toBe(0)

    await expect
      .poll(() => getCollaborationStateVector(secondPage), {
        timeout: 30_000,
      })
      .toBe(await getCollaborationStateVector(firstPage))
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('large clipboard paste and batch styles converge without duplicated style payloads', async ({
  browser,
}) => {
  test.setTimeout(120_000)

  const roomId = `clipboard-style-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext({
    permissions: ['clipboard-read', 'clipboard-write'],
  })
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()
  const rowCount = 80
  const columnCount = 20
  const values = Array.from({ length: rowCount }, (_, row) =>
    Array.from(
      { length: columnCount },
      (_, column) => `剪贴板-${row}-${column}`,
    ),
  )
  const clipboardText = values.map((row) => row.join('\t')).join('\n')

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    await firstPage.evaluate(
      (text) => navigator.clipboard.writeText(text),
      clipboardText,
    )
    await firstPage.mouse.click(DEMO_GRID_LEFT + 20, DEMO_GRID_TOP + 15)
    await firstPage.keyboard.press(
      process.platform === 'darwin' ? 'Meta+V' : 'Control+V',
    )

    await expect
      .poll(
        () =>
          getCellValue(
            secondPage,
            INITIAL_SHEET_ID,
            rowCount - 1,
            columnCount - 1,
          ),
        { timeout: 30_000 },
      )
      .toBe(`剪贴板-${rowCount - 1}-${columnCount - 1}`)

    await applyRangeStyle(
      firstPage,
      INITIAL_SHEET_ID,
      0,
      0,
      rowCount,
      columnCount,
    )

    await expect
      .poll(
        () =>
          getCellStyleData(
            secondPage,
            INITIAL_SHEET_ID,
            rowCount - 1,
            columnCount - 1,
          ),
        { timeout: 30_000 },
      )
      .toMatchObject({
        bg: { rgb: '#E8F3FF' },
        cl: { rgb: '#1D4ED8' },
        ff: 'Arial',
        fs: 12,
        n: { pattern: '¥#,##0.00' },
      })
    expect(
      await secondPage.evaluate(
        ({ sheetId, row, column }) =>
          window.__COLLABORATIVE_SHEET_E2E__?.getCellWrap(
            sheetId,
            row,
            column,
          ),
        {
          sheetId: INITIAL_SHEET_ID,
          row: rowCount - 1,
          column: columnCount - 1,
        },
      ),
    ).toBe(true)

    const storageMetrics = await getCollaborationStorageMetrics(
      secondPage,
      INITIAL_SHEET_ID,
    )
    expect(storageMetrics?.cellRecords).toBe(rowCount * columnCount)
    expect(storageMetrics?.styleReferenceCells).toBe(
      rowCount * columnCount,
    )
    expect(storageMetrics?.styleCatalogEntries).toBeLessThan(20)

    await secondPage.reload()
    await waitForSpreadsheet(secondPage)
    expect(
      await getCellValue(
        secondPage,
        INITIAL_SHEET_ID,
        rowCount - 1,
        columnCount - 1,
      ),
    ).toBe(`剪贴板-${rowCount - 1}-${columnCount - 1}`)
    await expect
      .poll(() =>
        getCellStyleData(secondPage, INITIAL_SHEET_ID, 0, 0),
      )
      .toMatchObject({
        bg: { rgb: '#E8F3FF' },
        cl: { rgb: '#1D4ED8' },
        ff: 'Arial',
        fs: 12,
        n: { pattern: '¥#,##0.00' },
      })
    expect(
      await getCollaborationStorageMetrics(secondPage, INITIAL_SHEET_ID),
    ).toEqual(storageMetrics)
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('floating image resize keeps its ratio and converges after refresh', async ({
  browser,
}) => {
  const roomId = `floating-image-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    const drawingId = await firstPage.evaluate(async (sheetId) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) throw new Error('Spreadsheet E2E driver is not ready.')
      return driver.insertFloatingImage(sheetId, 1, 1, 240, 120)
    }, INITIAL_SHEET_ID)

    await expect
      .poll(() =>
        secondPage.evaluate(
          ({ sheetId, drawingId }) =>
            window.__COLLABORATIVE_SHEET_E2E__
              ?.getFloatingImages(sheetId)
              .find((image) => image.drawingId === drawingId),
          { sheetId: INITIAL_SHEET_ID, drawingId },
        ),
      )
      .toEqual({ drawingId, width: 240, height: 120 })

    expect(
      await secondPage.evaluate(
        ({ sheetId, drawingId }) =>
          window.__COLLABORATIVE_SHEET_E2E__?.setFloatingImageSize(
            sheetId,
            drawingId,
            360,
            180,
          ),
        { sheetId: INITIAL_SHEET_ID, drawingId },
      ),
    ).toBe(true)

    await expect
      .poll(() =>
        firstPage.evaluate(
          ({ sheetId, drawingId }) =>
            window.__COLLABORATIVE_SHEET_E2E__
              ?.getFloatingImages(sheetId)
              .find((image) => image.drawingId === drawingId),
          { sheetId: INITIAL_SHEET_ID, drawingId },
        ),
      )
      .toEqual({ drawingId, width: 360, height: 180 })

    await firstPage.reload()
    await waitForSpreadsheet(firstPage)
    const restoredImage = await firstPage.evaluate(
      ({ sheetId, drawingId }) =>
        window.__COLLABORATIVE_SHEET_E2E__
          ?.getFloatingImages(sheetId)
          .find((image) => image.drawingId === drawingId),
      { sheetId: INITIAL_SHEET_ID, drawingId },
    )
    expect(restoredImage).toEqual({ drawingId, width: 360, height: 180 })
    expect(
      restoredImage ? restoredImage.width / restoredImage.height : 0,
    ).toBe(2)
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('cell notes synchronize metadata, dimensions, undo, and refresh', async ({
  browser,
}) => {
  const roomId = `note-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    await createOrUpdateNote(firstPage, 1, 0, '初始批注', 180, 96)
    await expect.poll(() => getNote(secondPage, 1, 0)).toMatchObject({
      content: '初始批注',
      width: 180,
      height: 96,
    })
    const created = await getCollaborativeNote(secondPage, 1, 0)
    expect(created?.createdAt).toBeGreaterThan(0)
    expect(created?.createdBy.userId).toBe('local-user')
    expect(created?.updatedBy.userName).toBe('本地用户')

    await firstPage.waitForTimeout(650)
    await createOrUpdateNote(firstPage, 1, 0, '本地更新', 240, 120)
    await expect.poll(() => getNote(secondPage, 1, 0)).toMatchObject({
      content: '本地更新',
      width: 240,
      height: 120,
    })

    await firstPage.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => getNote(secondPage, 1, 0)).toMatchObject({
      content: '初始批注',
      width: 180,
      height: 96,
    })
    await firstPage.keyboard.press('ControlOrMeta+y')
    await expect.poll(() => getNote(secondPage, 1, 0)).toMatchObject({
      content: '本地更新',
      width: 240,
      height: 120,
    })

    await secondPage.waitForTimeout(650)
    await createOrUpdateNote(secondPage, 1, 0, '远端更新应保留', 260, 130)
    await expect.poll(() => getNote(firstPage, 1, 0)).toMatchObject({
      content: '远端更新应保留',
      width: 260,
      height: 130,
    })

    await firstPage.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => getNote(firstPage, 1, 0)).toMatchObject({
      content: '远端更新应保留',
      width: 260,
      height: 130,
    })

    await secondPage.waitForTimeout(650)
    await deleteNote(secondPage, 1, 0)
    await expect.poll(() => getNote(firstPage, 1, 0)).toBeNull()
    await secondPage.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => getNote(firstPage, 1, 0)).toMatchObject({
      content: '远端更新应保留',
      width: 260,
      height: 130,
    })

    await firstPage.reload()
    await waitForSpreadsheet(firstPage)
    expect(await getNote(firstPage, 1, 0)).toMatchObject({
      content: '远端更新应保留',
      width: 260,
      height: 130,
    })
    expect((await getCollaborativeNote(firstPage, 1, 0))?.createdAt).toBe(
      created?.createdAt,
    )

    await firstPage.evaluate(() => {
      window.__COLLABORATIVE_SHEET_E2E__?.disconnect()
    })
    await createOrUpdateNote(firstPage, 1, 0, '离线并发更新', 280, 140)
    await createOrUpdateNote(secondPage, 1, 0, '在线并发更新', 300, 150)
    await firstPage.evaluate(async () => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) throw new Error('Spreadsheet E2E driver is not ready.')
      driver.reconnect()
      await driver.waitForSync()
    })
    await expect
      .poll(() => getCollaborationStateVector(firstPage))
      .toBe(await getCollaborationStateVector(secondPage))
    await expect.poll(() => getNote(firstPage, 1, 0)).toEqual(
      await getNote(secondPage, 1, 0),
    )

    const settledStateVector = await getCollaborationStateVector(firstPage)
    await firstPage.waitForTimeout(500)
    expect(await getCollaborationStateVector(firstPage)).toBe(
      settledStateVector,
    )
    expect(await getCollaborationStateVector(secondPage)).toBe(
      settledStateVector,
    )
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('cell notes keep stable anchors through row and column changes', async ({
  browser,
}) => {
  const roomId = `note-structure-${Date.now()}-${randomUUID()}`
  const documentPath = `/collaborative-sheet/${roomId}`
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const firstPage = await firstContext.newPage()
  const secondPage = await secondContext.newPage()

  try {
    await firstPage.goto(documentPath)
    await waitForSpreadsheet(firstPage)
    await secondPage.goto(documentPath)
    await waitForSpreadsheet(secondPage)

    await createOrUpdateNote(firstPage, 1, 1, '跟随原单元格', 200, 100)
    await expect.poll(() => getNote(secondPage, 1, 1)).toMatchObject({
      content: '跟随原单元格',
    })

    await firstPage.evaluate((sheetId) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) throw new Error('Spreadsheet E2E driver is not ready.')
      driver.insertRows(sheetId, 0, 1)
      driver.insertColumns(sheetId, 0, 1)
    }, INITIAL_SHEET_ID)
    await expect.poll(() => getNote(secondPage, 1, 1)).toBeNull()
    await expect.poll(() => getNote(secondPage, 2, 2)).toMatchObject({
      content: '跟随原单元格',
    })

    await secondPage.evaluate((sheetId) => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__
      if (!driver) throw new Error('Spreadsheet E2E driver is not ready.')
      driver.deleteRows(sheetId, 2, 1)
    }, INITIAL_SHEET_ID)
    await expect.poll(() => getNote(firstPage, 2, 2)).toBeNull()
    expect(await getCollaborativeNote(firstPage, 2, 2)).toBeNull()

    await expect
      .poll(() => getCollaborationStateVector(secondPage))
      .toBe(await getCollaborationStateVector(firstPage))
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})
