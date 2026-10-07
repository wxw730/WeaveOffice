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
