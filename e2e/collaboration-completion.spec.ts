import { randomUUID } from 'node:crypto'
import { expect, test, type Browser, type Page } from '@playwright/test'

const sheetId = 'budget-sheet'
async function peers(browser: Browser): Promise<[Page, Page]> {
  const room = `/collaborative-sheet/completion-${randomUUID()}`
  const pages = await Promise.all([browser.newPage(), browser.newPage()])
  for (const page of pages) {
    await page.goto(room)
    await page.waitForFunction(() => Boolean(window.__COLLABORATIVE_SHEET_E2E__))
    await expect(page.getByTestId('collaboration-connection')).toHaveAttribute('data-status', 'connected')
  }
  return pages as [Page, Page]
}

async function stateVector(page: Page): Promise<string> {
  return page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getCollaborationStateVector())
}

async function converge(a: Page, b: Page): Promise<void> {
  await expect.poll(async () => (await stateVector(a)) === (await stateVector(b))).toBe(true)
}

test('SH-05 native row and column moves preserve metadata, formulas, isolated undo and refresh', async ({ browser }) => {
  const [a, b] = await peers(browser)
  try {
    await a.evaluate(sheetId => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__!
      driver.setCellValues(sheetId, 0, 0, [[1, 10], [2, 20], [3, 30], [4, 40], [5, 50], [6, 60]])
      driver.setCellValue(sheetId, 7, 3, '=A2*2')
      driver.setRowHeight(sheetId, 1, 64)
      driver.setColumnWidth(sheetId, 1, 180)
      driver.createOrUpdateNote(sheetId, 1, 0, 'move-note')
      driver.mergeCells(sheetId, 1, 4, 1, 2)
      driver.setListDataValidation(sheetId, 1, 1, ['20', '30'])
      driver.setCellValue(sheetId, 1, 1, 20)
      driver.stopUndoCapturing()
    }, sheetId)
    await converge(a, b)
    await a.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.moveRows(sheetId, 1, 1, 5), sheetId)
    for (const page of [a, b]) {
      await expect.poll(() => page.evaluate(sheetId => {
        const d = window.__COLLABORATIVE_SHEET_E2E__!
        return { value: d.getCellValue(sheetId, 4, 0), height: d.getRowHeight(sheetId, 4),
          note: d.getNote(sheetId, 4, 0)?.content, validation: !!d.getDataValidation(sheetId, 4, 1),
          formula: d.getCellFormula(sheetId, 7, 3), merges: d.getMergedRanges(sheetId) }
      }, sheetId)).toEqual({ value: 2, height: 64, note: 'move-note', validation: true, formula: '=A5*2',
        merges: [{ startRow: 4, endRow: 4, startColumn: 4, endColumn: 5 }] })
    }
    await a.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.stopUndoCapturing(); d.moveColumns(sheetId, 1, 1, 3)
    }, sheetId)
    await expect.poll(() => b.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      return [d.getCellValue(sheetId, 4, 2), d.getColumnWidth(sheetId, 2), !!d.getDataValidation(sheetId, 4, 2)]
    }, sheetId)).toEqual(['¥20.00', 180, true])
    await b.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.setCellValue(sheetId, 9, 3, 'peer-kept'), sheetId)
    await converge(a, b)
    await a.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.undoShared())
    await expect.poll(() => b.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue(sheetId, 4, 1), sheetId)).toBe('¥20.00')
    await a.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.undoShared())
    await expect.poll(() => b.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue(sheetId, 1, 0), sheetId)).toBe(2)
    await expect.poll(() => a.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue(sheetId, 9, 3), sheetId)).toBe('peer-kept')
    await a.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.redoShared())
    await converge(a, b)
    await b.reload()
    await b.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
    await expect.poll(() => b.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue(sheetId, 4, 0), sheetId)).toBe(2)
    await converge(a, b)
    const stable = await stateVector(a)
    await expect.poll(async () => ({ a: await stateVector(a), b: await stateVector(b) })).toEqual({ a: stable, b: stable })
  } finally { await a.close(); await b.close() }
})

test('SH-05 offline different-row moves preserve the identity of formula references', async ({ browser }) => {
  const [a, b] = await peers(browser)
  try {
    const source = await a.evaluate(() => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      const id = d.insertSheet('move-formulas')
      d.setCellValues(id, 0, 0, [[1], [2], [3], [4], [5], [6], [7], [8]])
      d.setCellValue(id, 10, 3, '=A2*2')
      d.setCellValue('budget-sheet', 30, 3, "='move-formulas'!$A$2*3")
      return id
    })
    await converge(a, b)
    for (const page of [a, b]) await page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.disconnect())
    await a.evaluate(source => window.__COLLABORATIVE_SHEET_E2E__!.moveRows(source, 1, 1, 5), source)
    await b.evaluate(source => window.__COLLABORATIVE_SHEET_E2E__!.moveRows(source, 0, 1, 8), source)
    for (const page of [a, b]) await page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.reconnect())
    await converge(a, b)
    for (const page of [a, b]) {
      await expect.poll(() => page.evaluate(source => {
        const d = window.__COLLABORATIVE_SHEET_E2E__!
        const row = Array.from({ length: 8 }, (_, row) => d.getCellValue(source, row, 0)).indexOf(2)
        return { actual: d.getCellFormula(source, 10, 3), expected: `=A${row + 1}*2` }
      }, source)).toEqual({ actual: '=A4*2', expected: '=A4*2' })
      await expect.poll(() => page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!
        .getCellFormula('budget-sheet', 30, 3))).toBe("='move-formulas'!$A$4*3")
    }
  } finally { await a.close(); await b.close() }
})

test('SH-06 native tab color and sheet hide/show synchronize without stealing visible focus', async ({ browser }) => {
  const [a, b] = await peers(browser)
  try {
    const second = await a.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.insertSheet('visibility-test'))
    await expect.poll(() => b.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getSheetIds())).toContain(second)
    await b.evaluate(second => window.__COLLABORATIVE_SHEET_E2E__!.setActiveSheet(second), second)
    await a.evaluate(second => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.setTabColor(second, '#DC2626'); d.hideSheet(second)
    }, second)
    await expect.poll(() => b.evaluate(second => window.__COLLABORATIVE_SHEET_E2E__!.getSheetConfig(second), second))
      .toEqual({ hidden: 1, tabColor: '#DC2626' })
    await expect.poll(() => b.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getActiveSheetId())).not.toBe(second)
    await a.evaluate(second => window.__COLLABORATIVE_SHEET_E2E__!.showSheet(second), second)
    await expect.poll(() => b.evaluate(second => window.__COLLABORATIVE_SHEET_E2E__!.getSheetConfig(second), second))
      .toEqual({ hidden: 0, tabColor: '#DC2626' })
    await b.reload()
    await b.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
    await expect.poll(() => b.evaluate(second => window.__COLLABORATIVE_SHEET_E2E__!.getSheetConfig(second), second))
      .toEqual({ hidden: 0, tabColor: '#DC2626' })
    await converge(a, b)
  } finally { await a.close(); await b.close() }
})

test('SH-06 concurrent hides keep one visible sheet and tab color participates in isolated undo', async ({ browser }) => {
  const [a, b] = await peers(browser)
  try {
    const second = await a.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.insertSheet('concurrent-hide'))
    await converge(a, b)
    for (const page of [a, b]) await page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.disconnect())
    await a.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.hideSheet('budget-sheet'))
    await b.evaluate(second => window.__COLLABORATIVE_SHEET_E2E__!.hideSheet(second), second)
    for (const page of [a, b]) await page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.reconnect())
    await converge(a, b)
    const configs = (page: Page) => page.evaluate(() => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      return d.getSheetIds().map(id => ({ id, ...d.getSheetConfig(id) })).sort((left, right) => left.id < right.id ? -1 : 1)
    })
    await expect.poll(() => configs(b)).toEqual(await configs(a))
    expect((await configs(a)).filter(config => config.hidden === 0)).toHaveLength(1)
    await a.evaluate(second => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.stopUndoCapturing(); d.setTabColor(second, '#15803D'); d.stopUndoCapturing()
    }, second)
    await expect.poll(() => b.evaluate(second => window.__COLLABORATIVE_SHEET_E2E__!.getSheetConfig(second).tabColor, second)).toBe('#15803D')
    await b.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.setCellValue('budget-sheet', 30, 0, 'peer-kept'))
    await converge(a, b)
    await a.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.undoShared())
    await expect.poll(() => b.evaluate(second => window.__COLLABORATIVE_SHEET_E2E__!.getSheetConfig(second).tabColor, second)).toBe('')
    expect(await a.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue('budget-sheet', 30, 0))).toBe('peer-kept')
    await a.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.redoShared())
    await expect.poll(() => b.evaluate(second => window.__COLLABORATIVE_SHEET_E2E__!.getSheetConfig(second).tabColor, second)).toBe('#15803D')
    await b.reload(); await b.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
    await expect.poll(() => configs(b)).toEqual(await configs(a))
    await converge(a, b)
  } finally { await a.close(); await b.close() }
})

test('SH-05 offline column moves preserve same-sheet and absolute cross-sheet formula references', async ({ browser }) => {
  const [a, b] = await peers(browser)
  try {
    const source = await a.evaluate(() => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      const id = d.insertSheet('move-columns')
      d.setCellValues(id, 0, 0, [[1, 2, 3, 4, 5, 6, 7, 8]])
      d.setCellValue(id, 10, 10, '=B1*2')
      d.setCellValue('budget-sheet', 30, 3, "='move-columns'!$B$1*3")
      return id
    })
    await converge(a, b)
    for (const page of [a, b]) await page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.disconnect())
    await a.evaluate(source => window.__COLLABORATIVE_SHEET_E2E__!.moveColumns(source, 1, 1, 5), source)
    await b.evaluate(source => window.__COLLABORATIVE_SHEET_E2E__!.moveColumns(source, 0, 1, 8), source)
    for (const page of [a, b]) await page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.reconnect())
    await converge(a, b)
    for (const page of [a, b]) {
      await expect.poll(() => page.evaluate(source => window.__COLLABORATIVE_SHEET_E2E__!.getCellFormula(source, 10, 10), source)).toBe('=D1*2')
      await expect.poll(() => page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getCellFormula('budget-sheet', 30, 3))).toBe("='move-columns'!$D$1*3")
    }
    await b.reload(); await b.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
    await expect.poll(() => b.evaluate(source => window.__COLLABORATIVE_SHEET_E2E__!.getCellFormula(source, 10, 10), source)).toBe('=D1*2')
    await converge(a, b)
  } finally { await a.close(); await b.close() }
})

test('SH-09 native fill, range drag, cross-sheet copy and special paste retain shared results', async ({ browser }) => {
  const [a, b] = await peers(browser)
  try {
    const targetSheet = await a.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.setCellValues(sheetId, 0, 0, [[2], [4]])
      d.setCellValue(sheetId, 0, 1, '=A1*2')
      d.applyRangeStyle(sheetId, 0, 0, 1, 2)
      d.createOrUpdateNote(sheetId, 0, 0, 'copy-note')
      d.setListDataValidation(sheetId, 0, 0, ['2', '4'])
      d.setNumberConditionalFormatting(sheetId, 0, 0, 1, 1, 1)
      return d.insertSheet('copy-target')
    }, sheetId)
    await converge(a, b)
    await a.evaluate(async sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      await d.autoFill(sheetId, { startRow: 0, endRow: 1, startColumn: 0, endColumn: 0 },
        { startRow: 0, endRow: 5, startColumn: 0, endColumn: 0 }, 'SERIES')
      await d.autoFill(sheetId, { startRow: 0, endRow: 0, startColumn: 1, endColumn: 1 },
        { startRow: 0, endRow: 5, startColumn: 1, endColumn: 1 }, 'COPY')
    }, sheetId)
    await expect.poll(() => b.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      return [d.getCellValue(sheetId, 5, 0), d.getCellFormula(sheetId, 5, 1)]
    }, sheetId)).toEqual([12, '=A6*2'])
    await a.evaluate(async sheetId => {
      await window.__COLLABORATIVE_SHEET_E2E__!.moveRange(sheetId,
        { startRow: 0, endRow: 5, startColumn: 1, endColumn: 1 }, sheetId,
        { startRow: 0, endRow: 5, startColumn: 3, endColumn: 3 })
    }, sheetId)
    await expect.poll(() => b.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      return [d.getCellFormula(sheetId, 5, 1), d.getCellFormula(sheetId, 5, 3)]
    }, sheetId)).toEqual(['', '=A6*2'])
    expect(await a.evaluate(async ({ sheetId, targetSheet }) => window.__COLLABORATIVE_SHEET_E2E__!.copyRange(sheetId,
      { startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }, targetSheet,
      { startRow: 2, endRow: 2, startColumn: 2, endColumn: 2 }), { sheetId, targetSheet })).toBe(true)
    await expect.poll(() => b.evaluate(targetSheet => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      return { value: d.getCellValue(targetSheet, 2, 2), note: d.getNote(targetSheet, 2, 2)?.content,
        validation: !!d.getDataValidation(targetSheet, 2, 2), style: d.getCellStyleData(targetSheet, 2, 2)?.bg?.rgb }
    }, targetSheet)).toEqual({ value: '¥2.00', note: undefined, validation: true, style: '#FDE2E2' })
    await a.evaluate(async ({ sheetId, targetSheet }) => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.setCellValue(targetSheet, 3, 3, 'kept')
      await d.copyRange(sheetId, { startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }, targetSheet,
        { startRow: 3, endRow: 3, startColumn: 3, endColumn: 3 }, 'special-paste-format')
    }, { sheetId, targetSheet })
    await expect.poll(() => b.evaluate(targetSheet => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      return [d.getCellValue(targetSheet, 3, 3), d.getCellStyleData(targetSheet, 3, 3)?.bg?.rgb]
    }, targetSheet)).toEqual(['kept', '#FDE2E2'])
    await converge(a, b)
    await b.reload()
    await b.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
    await expect.poll(() => b.evaluate(targetSheet => !!window.__COLLABORATIVE_SHEET_E2E__!.getDataValidation(targetSheet, 2, 2), targetSheet)).toBe(true)
    await converge(a, b)
  } finally { await a.close(); await b.close() }
})

test('SH-09 native fill variants, value/formula paste, overlapping drag, cross-sheet cut and duplicate sheet', async ({ browser }) => {
  const [a, b] = await peers(browser)
  try {
    const source = await a.evaluate(() => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      const id = d.insertSheet('complex-source')
      d.setCellValues(id, 0, 0, [[2, '=A1*3'], [4, '=A2*3']])
      d.applyRangeStyle(id, 0, 0, 1, 1)
      d.setCellValue(id, 1, 0, 99)
      d.setCellValues(id, 10, 0, [['a'], ['b'], ['c']])
      d.setListDataValidation(id, 10, 0, ['a', 'b'])
      d.createOrUpdateNote(id, 10, 0, 'sheet-copy-note')
      d.mergeCells(id, 15, 0, 1, 2)
      d.setCellValue(id, 15, 0, 'merged')
      d.createSharedFilter(id, 20, 0, 3, 2)
      return id
    })
    await converge(a, b)
    await a.evaluate(async source => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      const r = (row: number, col = 0) => ({ startRow: row, endRow: row, startColumn: col, endColumn: col })
      await d.autoFill(source, r(0), { ...r(0), endRow: 1 }, 'ONLY_FORMAT')
      await d.autoFill(source, r(0), { ...r(0), endRow: 2 }, 'NO_FORMAT')
      await d.copyRange(source, r(0, 1), source, r(5, 1), 'special-paste-value')
      await d.copyRange(source, r(0, 1), source, r(6, 1), 'special-paste-formula')
      await d.moveRange(source, { startRow: 10, endRow: 12, startColumn: 0, endColumn: 0 }, source,
        { startRow: 11, endRow: 13, startColumn: 0, endColumn: 0 })
    }, source)
    await expect.poll(() => b.evaluate(source => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      return { values: [d.getCellValue(source, 1, 0), d.getCellValue(source, 2, 0)],
        style: d.getCellStyleData(source, 1, 0)?.bg?.rgb,
        noFormat: d.getCellStyleData(source, 2, 0)?.bg?.rgb,
        pasteValueFormula: d.getCellFormula(source, 5, 1), formula: d.getCellFormula(source, 6, 1),
        moved: [10, 11, 12, 13].map(row => d.getCellValue(source, row, 0)),
        validation: !!d.getDataValidation(source, 11, 0) }
    }, source)).toMatchObject({ values: ['¥3.00', 4], style: '#E8F3FF', noFormat: undefined,
      pasteValueFormula: '', formula: '=A7*3', moved: [null, 'a', 'b', 'c'], validation: true })
    const target = await a.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.insertSheet('cut-target'))
    await a.evaluate(async ({ source, target }) => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      await d.copyRange(source, { startRow: 11, endRow: 13, startColumn: 0, endColumn: 0 }, target,
        { startRow: 1, endRow: 3, startColumn: 0, endColumn: 0 }, 'default-paste', true)
    }, { source, target })
    await expect.poll(() => b.evaluate(({ source, target }) => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      return { source: [11, 12, 13].map(row => d.getCellValue(source, row, 0)),
        target: [1, 2, 3].map(row => d.getCellValue(target, row, 0)), validation: !!d.getDataValidation(target, 1, 0) }
    }, { source, target })).toEqual({ source: [null, null, null], target: ['a', 'b', 'c'], validation: true })
    await a.evaluate(async source => window.__COLLABORATIVE_SHEET_E2E__!.insertFloatingImage(source, 8, 3, 40, 30), source)
    await a.evaluate(source => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.createOrUpdateNote(source, 25, 5, 'duplicated-note')
      d.setListDataValidation(source, 25, 5, ['2', '4'])
      d.setNumberConditionalFormatting(source, 25, 5, 1, 1, 1)
    }, source)
    const copy = await a.evaluate(source => window.__COLLABORATIVE_SHEET_E2E__!.duplicateSheet(source), source)
    await expect.poll(() => b.evaluate(copy => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      return { merged: d.getMergedRanges(copy), images: d.getFloatingImages(copy).length,
        filter: d.getSharedFilterRange(copy), formula: d.getCellFormula(copy, 0, 1),
        note: d.getNote(copy, 25, 5)?.content, validation: !!d.getDataValidation(copy, 25, 5),
        conditionalFormats: d.getConditionalFormattingRules(copy).length }
    }, copy)).toMatchObject({ merged: [{ startRow: 15, endRow: 15, startColumn: 0, endColumn: 1 }],
      images: 1, filter: { startRow: 20, endRow: 22, startColumn: 0, endColumn: 1 }, formula: '=A1*3',
      note: 'duplicated-note', validation: true, conditionalFormats: 1 })
    await converge(a, b)
    await b.reload(); await b.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
    await expect.poll(() => b.evaluate(copy => window.__COLLABORATIVE_SHEET_E2E__!.getFloatingImages(copy).length, copy)).toBe(1)
    await converge(a, b)
  } finally { await a.close(); await b.close() }
})

test('SH-05 offline same-row moves and a concurrent insert converge without duplicated dimensions', async ({ browser }) => {
  const [a, b] = await peers(browser)
  try {
    const source = await a.evaluate(() => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      const id = d.insertSheet('offline-moves')
      d.setCellValues(id, 0, 0, [['one'], ['two'], ['three'], ['four']])
      return id
    })
    await converge(a, b)
    const count = await a.evaluate(source => window.__COLLABORATIVE_SHEET_E2E__!.getRowCount(source), source)
    for (const page of [a, b]) await page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.disconnect())
    await a.evaluate(source => window.__COLLABORATIVE_SHEET_E2E__!.moveRows(source, 1, 1, 0), source)
    await b.evaluate(source => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.moveRows(source, 1, 1, 4); d.insertRows(source, 2, 1); d.setCellValue(source, 2, 0, 'new')
    }, source)
    for (const page of [a, b]) await page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.reconnect())
    await converge(a, b)
    const values = (page: Page) => page.evaluate(source => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      return Array.from({ length: 5 }, (_, row) => d.getCellValue(source, row, 0))
    }, source)
    await expect.poll(() => values(b)).toEqual(await values(a))
    expect((await values(a)).filter(value => value === 'two')).toHaveLength(1)
    expect(await a.evaluate(source => window.__COLLABORATIVE_SHEET_E2E__!.getRowCount(source), source)).toBe(count + 1)
    await b.reload(); await b.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
    await expect.poll(() => values(b)).toEqual(await values(a))
  } finally { await a.close(); await b.close() }
})

test('SH-09 native fill, drag and paste respect protected targets and readonly workbooks', async ({ page }) => {
  await page.goto('/login')
  const results = await page.evaluate(async () => {
    const dataPath = '/src/features/collaborative-sheet/data/blank-workbook.ts'
    const modelPath = '/src/features/collaborative-sheet/collaboration/local-collaborative-workbook.ts'
    const editorPath = '/src/features/collaborative-sheet/services/create-standalone-spreadsheet.ts'
    const data = await import(dataPath) as typeof import('../apps/web/src/features/collaborative-sheet/data/blank-workbook')
    const model = await import(modelPath) as typeof import('../apps/web/src/features/collaborative-sheet/collaboration/local-collaborative-workbook')
    const editor = await import(editorPath) as typeof import('../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet')
    await import('/src/features/collaborative-sheet/styles/univer.css')
    const outcomes: Array<{ editable: boolean; fill: boolean; drag: boolean; paste: boolean; cut: boolean; unchanged: boolean; source: unknown; target: unknown }> = []
    for (const readOnly of [false, true]) {
      const initial = data.createBlankWorkbook(`permission-${readOnly}`)
      const sheetId = initial.sheetOrder[0]!
      const workbook = model.createLocalCollaborativeWorkbook(initial)
      const sheet = workbook.getSheet(sheetId)!
      const source = { startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }
      const target = { startRow: 1, endRow: 1, startColumn: 0, endColumn: 0 }
      workbook.document.transact(() => {
        sheet.setCell(0, 0, { v: 22, t: 2 })
        sheet.setCell(1, 0, { v: 33, t: 2 })
        if (!readOnly) sheet.setPermissionRule({
          createdBy: 'owner', description: 'Protected target', editSubjects: [], editState: 'onlyMe',
          nativeRuleId: 'target-rule', permissionId: 'target-permission', ranges: [target],
          strategies: [], unitType: 'range', viewMode: 'allMembers', viewSubjects: [],
        })
      }, 'fixture')
      const host = document.createElement('div'); host.style.position = 'fixed'; host.style.inset = '0'
      document.body.replaceChildren(host)
      const session = await editor.createStandaloneSpreadsheet(host, workbook.toWorkbookData(), {
        collaborativeWorkbook: workbook, documentId: initial.id, readOnly,
        user: { id: 'editor', name: 'Editor' }, canManagePermissions: false,
      })
      try {
        const d = session.testDriver
        const before = d.getCollaborationStateVector()
        outcomes.push({ editable: d.getCellEditable(sheetId, 1, 0),
          fill: await d.autoFill(sheetId, source, { ...source, endRow: 1 }),
          drag: await d.moveRange(sheetId, source, sheetId, target),
          paste: await d.copyRange(sheetId, source, sheetId, target),
          cut: await d.copyRange(sheetId, source, sheetId, target, 'default-paste', true),
          unchanged: before === d.getCollaborationStateVector(),
          source: d.getCellValue(sheetId, 0, 0), target: d.getCellValue(sheetId, 1, 0) })
      } finally { session.dispose(); workbook.destroy(); host.remove() }
    }
    return outcomes
  })
  // OSS clipboard may return true even when permissions prevent the write;
  // acceptance checks actual content and Yjs writes, not that return value.
  // Workbook readonly is independent of a cell's range-level permission point.
  expect(results).toEqual([
    { editable: false, fill: false, drag: false, paste: true, cut: true, unchanged: true, source: 22, target: 33 },
    { editable: true, fill: false, drag: false, paste: true, cut: true, unchanged: true, source: 22, target: 33 },
  ])
})
