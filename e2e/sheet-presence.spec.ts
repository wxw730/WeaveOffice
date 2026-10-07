import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import type { FUniver } from '@univerjs/core/facade'
import type { IMarkSelectionService } from '@univerjs/sheets-ui'
import type { WebsocketCollaborationSession } from '../apps/web/src/features/collaborative-sheet/collaboration/websocket-collaboration-session'
import type { StandaloneSpreadsheetSession } from '../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet'

declare global {
  interface Window {
    __SHEET_PRESENCE_TEST__?: {
      api: FUniver
      marks: IMarkSelectionService
      collaboration: WebsocketCollaborationSession
      session: StandaloneSpreadsheetSession
    }
  }
}

async function mount(page: Page, documentId: string, userId: string, readOnly = false): Promise<void> {
  await page.goto('/login')
  await page.evaluate(async ({ documentId, userId, readOnly }) => {
    const dataPath = '/src/features/collaborative-sheet/data/blank-workbook.ts'
    const connectionPath = '/src/features/collaborative-sheet/collaboration/websocket-collaboration-session.ts'
    const editorPath = '/src/features/collaborative-sheet/services/create-standalone-spreadsheet.ts'
    const data = await import(dataPath) as typeof import('../apps/web/src/features/collaborative-sheet/data/blank-workbook')
    const connection = await import(connectionPath) as typeof import('../apps/web/src/features/collaborative-sheet/collaboration/websocket-collaboration-session')
    const editor = await import(editorPath) as typeof import('../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet')
    const facadePath = '/node_modules/.vite/deps/@univerjs_core_facade.js'
    const uiPath = '/node_modules/.vite/deps/@univerjs_sheets-ui.js'
    const facade = await import(facadePath) as typeof import('@univerjs/core/facade')
    const ui = await import(uiPath) as typeof import('@univerjs/sheets-ui')
    await import('/src/features/collaborative-sheet/styles/univer.css')
    const collaboration = await connection.createWebsocketCollaborationSession({
      documentId, initialWorkbookData: data.createBlankWorkbook(documentId), user: { id: userId, name: userId },
    })
    const host = document.createElement('div')
    host.style.position = 'fixed'
    host.style.inset = '0'
    document.body.replaceChildren(host)
    let captured: { api: FUniver; getMarks(): IMarkSelectionService } | undefined
    const newAPI = facade.FUniver.newAPI
    // Capture native services only inside the test; do not expose the injector in production.
    facade.FUniver.newAPI = wrapped => {
      const api = newAPI(wrapped)
      if ('__getInjector' in wrapped) captured = { api, getMarks: () => wrapped.__getInjector().get(ui.IMarkSelectionService) }
      return api
    }
    let session: StandaloneSpreadsheetSession
    try {
      session = await editor.createStandaloneSpreadsheet(host, collaboration.workbook.toWorkbookData(), {
        collaborativeWorkbook: collaboration.workbook, collaborationAwareness: collaboration.awareness,
        user: { id: userId, name: userId },
        readOnly,
      })
    } finally { facade.FUniver.newAPI = newAPI }
    if (!captured) throw new Error('Native spreadsheet services were not captured.')
    const native = captured
    window.__SHEET_PRESENCE_TEST__ = { api: native.api, get marks() { return native.getMarks() }, collaboration, session }
    window.addEventListener('pagehide', () => { session.dispose(); collaboration.destroy() }, { once: true })
  }, { documentId, userId, readOnly })
  await expect(page.locator('canvas[id^="univer-sheet-main-canvas"]')).toBeVisible()
}

async function peerSelections(page: Page) {
  return page.evaluate(() => window.__SHEET_PRESENCE_TEST__!.collaboration.awareness.getSnapshot().connections
    .filter(presence => !presence.isLocal).map(({ selectedSheetId, selections }) => ({ selectedSheetId, selections })))
}

async function nativeHighlights(page: Page) {
  return page.evaluate(() => [...window.__SHEET_PRESENCE_TEST__!.marks.getShapeMap().values()]
    .map(({ selection: { range, style }, control, subUnitId }) => ({
      sheetId: subUnitId,
      range: { startRow: range.startRow, startColumn: range.startColumn, endRow: range.endRow, endColumn: range.endColumn },
      color: style?.stroke,
      rendered: Boolean(control),
    })))
}

async function expectHighlight(page: Page, startRow: number, startColumn: number, endRow = startRow, endColumn = startColumn, sheetId = 'sheet-1') {
  await expect.poll(() => nativeHighlights(page)).toEqual([expect.objectContaining({
    sheetId, range: { startRow, startColumn, endRow, endColumn }, rendered: true,
  })])
}

async function selectRange(page: Page, range: string): Promise<void> {
  await page.evaluate(range => {
    const sheet = window.__SHEET_PRESENCE_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!
    sheet.setActiveRange(sheet.getRange(range))
  }, range)
}

async function clickCell(page: Page, range: string): Promise<void> {
  const point = await page.evaluate(range => {
    const rect = window.__SHEET_PRESENCE_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!.getRange(range).getCellRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  }, range)
  const canvas = await page.locator('canvas[id^="univer-sheet-main-canvas"]').boundingBox()
  if (!canvas) throw new Error('Spreadsheet canvas is not visible.')
  await page.mouse.click(canvas.x + point.x, canvas.y + point.y)
}

for (const readOnly of [false, true]) {
test(`spreadsheet mouse, keyboard and Facade selections render for peers (viewer=${readOnly})`, async ({ browser }, testInfo) => {
  const a = await browser.newPage()
  const b = await browser.newPage()
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  const room = `sheet-presence-${randomUUID()}`
  try {
    await mount(a, room, 'Alice')
    await mount(b, room, 'Bob', readOnly)
    const before = await a.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getCollaborationStateVector())
    await selectRange(a, 'C4:D5')
    await expect.poll(() => peerSelections(b)).toEqual([{ selectedSheetId: 'sheet-1', selections: [
      { startRow: 3, startColumn: 2, endRow: 4, endColumn: 3 },
    ] }])
    await expectHighlight(b, 3, 2, 4, 3)
    const color = await a.evaluate(() => window.__SHEET_PRESENCE_TEST__!.collaboration.awareness.getSnapshot().connections.find(presence => presence.isLocal)!.user.color)
    expect((await nativeHighlights(b))[0]!.color).toBe(color)
    await clickCell(a, 'E8')
    await expectHighlight(b, 7, 4)
    await a.keyboard.press('ArrowRight')
    await expectHighlight(b, 7, 5)
    // Awareness never persists into the workbook or its undo history.
    expect(await a.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getCollaborationStateVector())).toBe(before)
    await a.keyboard.type('Peer123')
    await expectHighlight(b, 7, 5)
    await a.keyboard.press('Enter')
    await expect.poll(() => b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getCellValue('sheet-1', 7, 5))).toBe('Peer123')
    await testInfo.attach('peer-highlight', { body: await b.screenshot(), contentType: 'image/png' })
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})
}

test('peer highlights follow sheet switches, disconnection, reconnection and editor recreation', async ({ browser }) => {
  const a = await browser.newPage()
  const b = await browser.newPage()
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  const room = `sheet-presence-lifecycle-${randomUUID()}`
  try {
    await mount(a, room, 'Alice')
    await selectRange(a, 'C4:D5')
    // A late joiner must draw already-published selections during initialization.
    await mount(b, room, 'Bob')
    await expectHighlight(b, 3, 2, 4, 3)
    const second = await a.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.insertSheet('Second'))
    await expect.poll(() => b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getSheetIds())).toContain(second)
    await selectRange(a, 'B3')
    await expect.poll(() => nativeHighlights(b)).toEqual([])
    await b.evaluate(sheetId => window.__SHEET_PRESENCE_TEST__!.session.testDriver.setActiveSheet(sheetId), second)
    await expectHighlight(b, 2, 1, 2, 1, second)
    await a.evaluate(() => window.__SHEET_PRESENCE_TEST__!.collaboration.disconnect())
    await expect.poll(() => nativeHighlights(b)).toEqual([])
    await a.evaluate(() => window.__SHEET_PRESENCE_TEST__!.collaboration.reconnect())
    await expectHighlight(b, 2, 1, 2, 1, second)
    await mount(b, room, 'Bob')
    await b.evaluate(sheetId => window.__SHEET_PRESENCE_TEST__!.session.testDriver.setActiveSheet(sheetId), second)
    await expectHighlight(b, 2, 1, 2, 1, second)
    await a.evaluate(() => {
      const d = window.__SHEET_PRESENCE_TEST__!.session.testDriver
      d.setRowHeight(d.getActiveSheetId(), 2, 55)
      d.setColumnWidth(d.getActiveSheetId(), 1, 170)
    })
    await expectHighlight(b, 2, 1, 2, 1, second)
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})

test('mobile native sheet selections and same-account browser connections retain peer highlights', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const a = await context.newPage()
  const b = await browser.newPage()
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  const room = `sheet-presence-mobile-${randomUUID()}`
  try {
    await mount(a, room, 'SameAccount')
    await mount(b, room, 'SameAccount')
    await expect(a.locator('[data-editor-ui-mode="mobile"]')).toBeVisible()
    await selectRange(a, 'C4:D5')
    await expectHighlight(b, 3, 2, 4, 3)
    await selectRange(b, 'B2')
    await expectHighlight(a, 1, 1)
    expect(await a.evaluate(() => window.__SHEET_PRESENCE_TEST__!.collaboration.awareness.getSnapshot().users.length)).toBe(1)
    expect(await a.evaluate(() => window.__SHEET_PRESENCE_TEST__!.collaboration.awareness.getSnapshot().connections.length)).toBe(2)
    expect(errors).toEqual([])
  } finally { await context.close(); await b.close() }
})

test('AUD-PRESENCE: stationary peer highlights remain visible while the receiver edits a cell', async ({ browser }, testInfo) => {
  const a = await browser.newPage()
  const b = await browser.newPage()
  const room = `sheet-presence-editing-${randomUUID()}`
  try {
    await mount(a, room, 'Alice')
    await mount(b, room, 'Bob')
    await selectRange(a, 'C4:D5')
    await expectHighlight(b, 3, 2, 4, 3)
    await clickCell(b, 'G8')
    await expectHighlight(b, 3, 2, 4, 3)
    await b.keyboard.press('F2')
    await expect.poll(() => b.evaluate(() => document.activeElement?.getAttribute('contenteditable'))).toBe('true')
    const state = {
      awareness: await peerSelections(b), highlights: await nativeHighlights(b),
      focus: await b.evaluate(() => ({ tag: document.activeElement?.tagName,
        editable: document.activeElement?.getAttribute('contenteditable') })),
    }
    expect(state.awareness).toContainEqual(expect.objectContaining({
      selectedSheetId: 'sheet-1',
      selections: [{ startRow: 3, startColumn: 2, endRow: 4, endColumn: 3 }],
    }))
    await testInfo.attach('receiver-editing-view', { body: await b.screenshot(), contentType: 'image/png' })
    await b.keyboard.type('Observer123')
    await b.keyboard.press('Enter')
    await expect.poll(() => a.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getCellValue('sheet-1', 7, 6))).toBe('Observer123')
    await expectHighlight(b, 3, 2, 4, 3)
    const afterCommit = { awareness: await peerSelections(b), highlights: await nativeHighlights(b) }
    await selectRange(a, 'C6')
    await expectHighlight(b, 5, 2)
    const afterPeerMoves = await nativeHighlights(b)
    await testInfo.attach('receiver-editing-state', { body: JSON.stringify({ duringEditing: state, afterCommit, afterPeerMoves }, null, 2), contentType: 'application/json' })
    console.log('AUD-PRESENCE-01 evidence:', JSON.stringify({ duringEditing: state, afterCommit, afterPeerMoves }))
    // Only the rendering assertion is a known failure. Setup, synchronization
    // and recovery failures must still fail the test normally.
    test.fail(true, 'AUD-PRESENCE-01: native cell-edit visibility operations clear all peer mark shapes.')
    expect(state.highlights).toEqual([expect.objectContaining({
      range: { startRow: 3, startColumn: 2, endRow: 4, endColumn: 3 }, rendered: true,
    })])
  } finally { await a.close(); await b.close() }
})

test('AUD-PRESENCE: three browsers keep independent peer selections and clear only the departing peer', async ({ browser }) => {
  const pages = await Promise.all([browser.newPage(), browser.newPage(), browser.newPage()])
  const [a, b, c] = pages as [Page, Page, Page]
  const room = `sheet-presence-three-${randomUUID()}`
  try {
    await mount(a, room, 'Alice')
    await mount(b, room, 'Bob')
    await mount(c, room, 'Charlie')
    await selectRange(a, 'B3')
    await selectRange(b, 'G8')
    await expect.poll(() => nativeHighlights(c).then(items => items.map(item => item.range).sort((left, right) => left.startRow - right.startRow)))
      .toEqual([
        { startRow: 2, endRow: 2, startColumn: 1, endColumn: 1 },
        { startRow: 7, endRow: 7, startColumn: 6, endColumn: 6 },
      ])
    await a.close()
    await expectHighlight(c, 7, 6)
    await expect.poll(() => c.evaluate(() => window.__SHEET_PRESENCE_TEST__!.collaboration.awareness.getSnapshot().connections.length)).toBe(2)
    await b.close()
    await expect.poll(() => nativeHighlights(c)).toEqual([])
  } finally { await Promise.all(pages.map(page => page.close())) }
})

test('AUD-PRESENCE: peer highlights match the native selection after row insertion and removal', async ({ browser }, testInfo) => {
  const a = await browser.newPage()
  const b = await browser.newPage()
  const room = `sheet-presence-structure-${randomUUID()}`
  try {
    await mount(a, room, 'Alice')
    await mount(b, room, 'Bob')
    await selectRange(a, 'C8')
    await expectHighlight(b, 7, 2)
    await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.insertRows('sheet-1', 2, 2))
    await expect.poll(() => a.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getRowCount('sheet-1')))
      .toBe(await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getRowCount('sheet-1')))
    const actual = await a.evaluate(() => {
      const range = window.__SHEET_PRESENCE_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!.getSelection()!.getActiveRange()!.getRange()
      return { startRow: range.startRow, startColumn: range.startColumn }
    })
    await testInfo.attach('after-row-insertion', { body: JSON.stringify({ actual,
      awareness: await peerSelections(b), highlights: await nativeHighlights(b) }, null, 2), contentType: 'application/json' })
    await expectHighlight(b, actual.startRow, actual.startColumn)
    await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.deleteRows('sheet-1', 2, 2))
    await expectHighlight(b, 7, 2)
  } finally { await a.close(); await b.close() }
})
