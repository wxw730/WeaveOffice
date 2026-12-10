import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import type { FUniver } from '@univerjs/core/facade'
import type { IMarkSelectionService } from '@univerjs/sheets-ui'
import type { WebsocketCollaborationSession } from '../apps/web/src/features/collaborative-sheet/collaboration/websocket-collaboration-session'
import type { StandaloneSpreadsheetSession } from '../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet'
import type { UniverAwarenessAdapter } from '../apps/web/src/features/collaborative-sheet/adapters/univer-awareness-adapter'
import type { EditingPresenceShape } from '../apps/web/src/features/collaborative-sheet/adapters/univer-editing-presence-adapter'

declare global {
  interface Window {
    __SHEET_PRESENCE_TEST__?: {
      api: FUniver
      marks: IMarkSelectionService
      collaboration: WebsocketCollaborationSession
      session: StandaloneSpreadsheetSession
      editingShape(): EditingPresenceShape | undefined
      cleanupBots?(): void
    }
  }
}

async function mount(page: Page, documentId: string, userId: string, readOnly = false, userName = userId, renderPeerSelections = true): Promise<void> {
  await page.goto('/login')
  await page.evaluate(async ({ documentId, userId, readOnly, userName, renderPeerSelections }) => {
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
    const sheetsPath = '/node_modules/.vite/deps/@univerjs_sheets.js'
    const sheets = await import(sheetsPath) as typeof import('@univerjs/sheets')
    const renderPath = '/node_modules/.vite/deps/@univerjs_engine-render.js'
    const render = await import(renderPath) as typeof import('@univerjs/engine-render')
    const overlayPath = '/src/features/collaborative-sheet/adapters/univer-awareness-adapter.ts'
    const overlay = await import(overlayPath) as typeof import('../apps/web/src/features/collaborative-sheet/adapters/univer-awareness-adapter')
    await import('/src/features/collaborative-sheet/styles/univer.css')
    const collaboration = await connection.createWebsocketCollaborationSession({
      documentId, initialWorkbookData: data.createBlankWorkbook(documentId), user: { id: userId, name: userName },
    })
    const host = document.createElement('div')
    host.style.position = 'fixed'
    host.style.inset = '0'
    document.body.replaceChildren(host)
    let captured: { api: FUniver; getMarks(): IMarkSelectionService; editingShape(): EditingPresenceShape | undefined; createOverlay(): UniverAwarenessAdapter } | undefined
    const newAPI = facade.FUniver.newAPI
    // Capture native services only inside the test; do not expose the injector in production.
    facade.FUniver.newAPI = wrapped => {
      const api = newAPI(wrapped)
      if ('__getInjector' in wrapped) captured = {
        api,
        getMarks: () => wrapped.__getInjector().get(ui.IMarkSelectionService),
        editingShape: () => wrapped.__getInjector().get(render.IRenderManagerService)
          .getRenderUnitById(collaboration.workbook.toWorkbookData().id)?.scene.getObjectsByLayer(100)
          .find(object => object.oKey.startsWith('weaveoffice-editing-presence:')) as EditingPresenceShape | undefined,
        createOverlay: () => overlay.createUniverAwarenessAdapter({
          awareness: collaboration.awareness, univerAPI: api,
          workbookId: collaboration.workbook.toWorkbookData().id, container: host,
          selectionsService: wrapped.__getInjector().get(sheets.SheetsSelectionsService),
          markSelectionService: wrapped.__getInjector().get(ui.IMarkSelectionService),
          hoverManager: wrapped.__getInjector().get(ui.HoverManagerService),
        }),
      }
      return api
    }
    let session: StandaloneSpreadsheetSession
    try {
      session = await editor.createStandaloneSpreadsheet(host, collaboration.workbook.toWorkbookData(), {
        collaborativeWorkbook: collaboration.workbook, collaborationAwareness: collaboration.awareness,
        user: { id: userId, name: userName },
        readOnly,
      })
    } finally { facade.FUniver.newAPI = newAPI }
    if (!captured) throw new Error('Native spreadsheet services were not captured.')
    const native = captured
    // Historical selection/fade tests explicitly opt into the OLD adapter.
    // Production now displays editingCell only through its lightweight shape.
    const peerOverlay = renderPeerSelections ? native.createOverlay() : undefined
    window.__SHEET_PRESENCE_TEST__ = { api: native.api, get marks() { return native.getMarks() }, collaboration, session, editingShape: native.editingShape }
    window.addEventListener('pagehide', () => { peerOverlay?.dispose(); session.dispose(); collaboration.destroy() }, { once: true })
  }, { documentId, userId, readOnly, userName, renderPeerSelections })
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
      labels: control?.selectionShapeGroup.getObjects()
        .filter(object => object.oKey.startsWith('weaveoffice-peer-selection:'))
        .map(object => ({ text: object.toJson().text, color: object.toJson().color,
          opacity: object.toJson().opacity as number, visible: object.visible,
          right: object.left + object.width, top: object.top, evented: object.evented,
          rangeWidth: control.model.endX - control.model.startX,
          rangeHeight: control.model.endY - control.model.startY })) ?? [],
    })))
}

async function labelInkBelowCell(page: Page, range: string): Promise<number> {
  return page.evaluate(range => {
    const state = window.__SHEET_PRESENCE_TEST__!
    const cell = state.api.getActiveWorkbook()!.getActiveSheet()!.getRange(range).getCellRect()
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[id^="univer-sheet-main-canvas"]')!
    const scale = canvas.width / canvas.getBoundingClientRect().width
    const pixels = canvas.getContext('2d')!.getImageData(
      Math.floor((cell.x + cell.width - 60) * scale), Math.ceil((cell.y + cell.height + 3) * scale),
      Math.ceil(60 * scale), Math.ceil(18 * scale),
    ).data
    let ink = 0
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const channels = [pixels[offset]!, pixels[offset + 1]!, pixels[offset + 2]!]
      const saturation = Math.max(...channels) - Math.min(...channels)
      // Ignore white background and neutral gray grid lines in this empty area.
      // The native mark layer is transparent: fading can reduce pixel alpha
      // rather than RGB saturation, so measure alpha-weighted colored ink.
      if (saturation > 10) ink += saturation * pixels[offset + 3]! / 255
    }
    return ink
  }, range)
}

async function expectHighlight(page: Page, startRow: number, startColumn: number, endRow = startRow, endColumn = startColumn, sheetId = 'sheet-1') {
  await expect.poll(() => nativeHighlights(page)).toEqual([expect.objectContaining({
    sheetId, range: { startRow, startColumn, endRow, endColumn }, rendered: true,
    labels: [expect.objectContaining({ text: expect.any(String), color: expect.any(String), evented: false })],
  })])
}

async function selectRange(page: Page, range: string): Promise<void> {
  await page.evaluate(range => {
    const sheet = window.__SHEET_PRESENCE_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!
    sheet.setActiveRange(sheet.getRange(range))
  }, range)
}

async function clickCell(page: Page, range: string, double = false): Promise<void> {
  const point = await page.evaluate(range => {
    const rect = window.__SHEET_PRESENCE_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!.getRange(range).getCellRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  }, range)
  const canvas = await page.locator('canvas[id^="univer-sheet-main-canvas"]').boundingBox()
  if (!canvas) throw new Error('Spreadsheet canvas is not visible.')
  if (double) await page.mouse.dblclick(canvas.x + point.x, canvas.y + point.y)
  else await page.mouse.click(canvas.x + point.x, canvas.y + point.y)
}

async function hoverCell(page: Page, range: string): Promise<void> {
  const point = await page.evaluate(async range => {
    const state = window.__SHEET_PRESENCE_TEST__!
    const sheet = state.api.getActiveWorkbook()!.getActiveSheet()!
    const cell = sheet.getRange(range)
    const rect = cell.getCellRect()
    const scene = [...state.marks.getShapeMap().values()][0]!.control!.getScene()
    const uiPath = '/node_modules/.vite/deps/@univerjs_sheets-ui.js'
    const ui = await import(uiPath) as typeof import('@univerjs/sheets-ui')
    const { startRow, startColumn } = cell.getRange()
    const viewport = ui.getViewportByCell(startRow, startColumn, scene, sheet.getSheet())!
    const { scaleX, scaleY } = scene.getAncestorScale()
    return { x: (rect.x + rect.width / 2 - viewport.viewportScrollX) * scaleX,
      y: (rect.y + rect.height / 2 - viewport.viewportScrollY) * scaleY }
  }, range)
  const canvas = await page.locator('canvas[id^="univer-sheet-main-canvas"]').boundingBox()
  if (!canvas) throw new Error('Spreadsheet canvas is not visible.')
  await page.mouse.move(canvas.x + point.x, canvas.y + point.y)
}

for (const readOnly of [false, true]) {
test(`ordinary selections remain invisible and cell synchronization works (viewer=${readOnly})`, async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `sheet-overlays-disabled-${randomUUID()}`
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  try {
    await mount(a, room, 'Alice', false, 'Alice', false)
    await mount(b, room, 'Bob', readOnly, 'Bob', false)
    for (const page of [a, b]) {
      await expect.poll(() => page.evaluate(() => window.__SHEET_PRESENCE_TEST__!.collaboration.awareness.getSnapshot().users.length)).toBe(2)
    }
    await selectRange(a, 'B3')
    // Simulate an existing client/load generator that still publishes selections.
    // Receiving these messages must not create borders, name labels or handlers.
    await a.evaluate(() => {
      const state = window.__SHEET_PRESENCE_TEST__!
      for (let index = 0; index < 50; index++) state.collaboration.awareness.updateLocation('sheet-1', [{
        startRow: index + 1, endRow: index + 1, startColumn: 2, endColumn: 2,
      }])
      state.session.testDriver.setCellValue('sheet-1', 1, 0, 'from Alice')
    })
    await expect.poll(() => peerSelections(b)).toContainEqual({ selectedSheetId: 'sheet-1',
      selections: [{ startRow: 50, endRow: 50, startColumn: 2, endColumn: 2 }] })
    await expect.poll(() => b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getCellValue('sheet-1', 1, 0))).toBe('from Alice')
    if (!readOnly) {
      await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.setCellValue('sheet-1', 1, 1, 42))
      await expect.poll(() => a.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getCellValue('sheet-1', 1, 1))).toBe(42)
    }
    expect(await nativeHighlights(a)).toEqual([])
    expect(await nativeHighlights(b)).toEqual([])
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})
}

const editingPeers = (page: Page) => page.evaluate(() => window.__SHEET_PRESENCE_TEST__!.editingShape()?.getEditingPeers()
  .map(peer => ({ name: peer.name, range: peer.range, sheetId: peer.sheetId })) ?? [])

for (const readOnly of [false, true]) {
test(`lightweight editing overlay: start, persistent name, commit, cancel and disconnect (viewer=${readOnly})`, async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  try {
    const room = `editing-overlay-${randomUUID()}`
    await mount(a, room, 'Alice', false, 'Alice', false)
    await mount(b, room, 'Bob', readOnly, 'Bob', false)
    await clickCell(a, 'B3')
    expect(await editingPeers(b)).toEqual([])
    await clickCell(a, 'B3', true)
    await a.keyboard.type('new value')
    await expect.poll(() => editingPeers(b)).toEqual([expect.objectContaining({ name: 'Alice', range: {
      startRow: 2, endRow: 2, startColumn: 1, endColumn: 1,
    } })])
    await b.waitForTimeout(1100)
    expect(await editingPeers(b)).toHaveLength(1)
    expect(await labelInkBelowCell(b, 'B3')).toBeGreaterThan(20)
    await a.keyboard.press('Enter')
    await expect.poll(() => editingPeers(b)).toEqual([])
    await expect.poll(() => b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getCellValue('sheet-1', 2, 1))).toBe('new value')
    await clickCell(a, 'C4')
    await a.keyboard.press('F2')
    await expect.poll(() => editingPeers(b)).toHaveLength(1)
    await a.keyboard.press('Escape')
    await expect.poll(() => editingPeers(b)).toEqual([])
    // Direct typing is a real edit too, not only double-click.
    await clickCell(a, 'D5')
    await a.keyboard.type('draft')
    await expect.poll(() => editingPeers(b)).toHaveLength(1)
    await a.close()
    await expect.poll(() => editingPeers(b)).toEqual([])
    expect(await nativeHighlights(b)).toEqual([])
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})
}

test('100 real Awareness peers reuse one passive shape without native mark refreshes', async ({ page }) => {
  test.setTimeout(90000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const room = `editing-overlay-100-${randomUUID()}`
  await mount(page, room, 'Observer', false, 'Observer', false)
  const result = await page.evaluate(async room => {
    const yPath = '/node_modules/.vite/deps/yjs.js'
    const wsPath = '/node_modules/.vite/deps/y-websocket.js'
    const Y = await import(yPath) as typeof import('yjs')
    const { WebsocketProvider } = await import(wsPath) as typeof import('y-websocket')
    const state = window.__SHEET_PRESENCE_TEST__!
    const shape = state.editingShape()!
    let refreshes = 0
    const refresh = state.marks.refreshShapes.bind(state.marks)
    state.marks.refreshShapes = () => { refreshes++; return refresh() }
    const bots = Array.from({ length: 100 }, (_, i) => {
      const doc = new Y.Doc()
      const provider = new WebsocketProvider(`ws://${location.host}/collaboration`, `sheet:${room}`, doc, { disableBc: true })
      provider.awareness.setLocalState({ user: { id: `bot-${i}`, name: `Editor ${i}`, color: '#DC2626' }, selectedSheetId: null, selections: [] })
      return { doc, provider }
    })
    const wait = async (predicate: () => boolean) => {
      const deadline = performance.now() + 20000
      while (!predicate()) { if (performance.now() > deadline) throw new Error('Peer state timeout'); await new Promise(resolve => setTimeout(resolve, 20)) }
    }
    try {
      await wait(() => bots.every(bot => bot.provider.synced))
      const before = performance.now()
      for (let pass = 0; pass < 3; pass++) {
        bots.forEach(({ provider }, i) => provider.awareness.setLocalStateField('editingCell', {
          claimId: `claim-${pass}-${i}`, sheetId: 'sheet-1', range: { startRow: 1 + i, endRow: 1 + i, startColumn: pass, endColumn: pass },
        }))
        await wait(() => shape.getEditingPeers().length === 100 && shape.getEditingPeers().every(peer => peer.range.startColumn === pass))
      }
      const elapsedMs = performance.now() - before
      const count = shape.getScene()?.getObjectsByLayer(100).length
      const stable = state.editingShape() === shape
      const passive = !shape.evented
      const boxes = [...shape.getEditingPeers()]
      const drawStart = performance.now()
      for (let i = 0; i < 3; i++) {
        shape.setBoxes(boxes.map(box => ({ ...box, right: box.right + i + 1 })))
        await new Promise(requestAnimationFrame)
      }
      const threeFramesMs = performance.now() - drawStart
      state.cleanupBots = () => {
        state.marks.refreshShapes = refresh
        bots.forEach(({ doc, provider }) => { provider.destroy(); provider.awareness.destroy(); doc.destroy() })
      }
      return { refreshes, elapsedMs, threeFramesMs, count, stable, passive }
    } catch (error) {
      state.marks.refreshShapes = refresh
      bots.forEach(({ doc, provider }) => { provider.destroy(); provider.awareness.destroy(); doc.destroy() })
      throw error
    }
  }, room)
  console.log('100-peer editing overlay isolated measurement', result)
  expect(result).toMatchObject({ refreshes: 0, count: 1, stable: true, passive: true })
  // Isolate the renderer from 100 co-located generators and their N² inbound
  // messages. This coarse ceiling is not a system capacity/SLA assertion.
  expect(result.threeFramesMs).toBeLessThan(1000)
  await clickCell(page, 'E1', true)
  await page.keyboard.type('still responsive')
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getCellValue('sheet-1', 0, 4))).toBe('still responsive')
  await page.evaluate(() => window.__SHEET_PRESENCE_TEST__!.cleanupBots?.())
  await expect.poll(() => editingPeers(page)).toEqual([])
  expect(errors).toEqual([])
})

test('editing overlay follows native zoom, scroll, freeze and resize; hides hidden cells and disposes', async ({ browser }, testInfo) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  try {
    const room = `editing-geometry-${randomUUID()}`
    await mount(a, room, 'Alice', false, '张三 <>&', false)
    await mount(b, room, 'Bob', false, 'Bob', false)
    await b.evaluate(() => {
      const sheet = window.__SHEET_PRESENCE_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!
      sheet.hideRows(25)
      sheet.hideColumns(20)
      sheet.setColumnWidth(7, 120)
      sheet.setRowHeight(11, 40)
      sheet.setFreeze({ startRow: 2, startColumn: 1, xSplit: 1, ySplit: 2 })
      sheet.zoom(1.25)
      sheet.scrollToCell(6, 3, 0)
    })
    await a.evaluate(() => window.__SHEET_PRESENCE_TEST__!.collaboration.awareness.updateEditingCell({
      claimId: 'geometry-claim', sheetId: 'sheet-1', range: { startRow: 11, endRow: 11, startColumn: 7, endColumn: 7 },
    }))
    await expect.poll(() => editingPeers(b)).toEqual([expect.objectContaining({ name: '张三 <>&' })])
    const ink = () => b.evaluate(() => {
      const state = window.__SHEET_PRESENCE_TEST__!
      const color = state.editingShape()!.getEditingPeers()[0]!.color
      const rgb = [1, 3, 5].map(offset => Number.parseInt(color.slice(offset, offset + 2), 16))
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[id^="univer-sheet-main-canvas"]')!
      const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
      let matches = 0
      for (let i = 0; i < pixels.length; i += 4) if (rgb.every((c, j) => Math.abs(pixels[i + j]! - c) < 3) && pixels[i + 3]! > 200) matches++
      return matches
    })
    await expect.poll(ink).toBeGreaterThan(50)
    await b.setViewportSize({ width: 900, height: 700 })
    await expect.poll(ink).toBeGreaterThan(50)
    await testInfo.attach('editing-zoom-freeze', { body: await b.screenshot(), contentType: 'image/png' })
    for (const [row, col] of [[25, 1], [1, 20]]) {
      await a.evaluate(({ row, col }) => window.__SHEET_PRESENCE_TEST__!.collaboration.awareness.updateEditingCell({
        claimId: 'hidden-claim', sheetId: 'sheet-1', range: { startRow: row!, endRow: row!, startColumn: col!, endColumn: col! },
      }), { row, col })
      await expect.poll(() => editingPeers(b)).toEqual([])
    }
    expect(await b.evaluate(() => {
      const state = window.__SHEET_PRESENCE_TEST__!
      const shape = state.editingShape()!
      let disposed = 0
      const dispose = shape.dispose.bind(shape)
      shape.dispose = () => { disposed++; dispose() }
      state.session.dispose()
      return disposed
    })).toBe(1)
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})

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
    const label = (await nativeHighlights(b))[0]!.labels[0]!
    expect(label).toMatchObject({ text: 'Alice', color })
    expect(label.right).toBeCloseTo(label.rangeWidth)
    expect(label.top).toBe(label.rangeHeight + 2)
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
    // Native mark refresh must recreate the label with its new control.
    await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.marks.refreshShapes())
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
    expect((await nativeHighlights(a))[0]!.labels[0]!.text).toBe('SameAccount')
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
    expect((await nativeHighlights(c)).flatMap(item => item.labels.map(label => label.text)).sort()).toEqual(['Alice', 'Bob'])
    await selectRange(b, 'B3')
    await expect.poll(() => nativeHighlights(c).then(items => items.flatMap(item => item.labels.map(label => ({
      name: label.text, offset: label.top - label.rangeHeight,
    }))))).toEqual([{ name: 'Alice', offset: 2 }, { name: 'Bob', offset: 20 }])
    await selectRange(b, 'G8')
    await a.close()
    await expectHighlight(c, 7, 6)
    await expect.poll(() => c.evaluate(() => window.__SHEET_PRESENCE_TEST__!.collaboration.awareness.getSnapshot().connections.length)).toBe(2)
    await b.close()
    await expect.poll(() => nativeHighlights(c)).toEqual([])
  } finally { await Promise.all(pages.map(page => page.close())) }
})

test('peer names retain native geometry through zoom, scroll, freeze and control replacement', async ({ browser }, testInfo) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `sheet-presence-label-geometry-${randomUUID()}`
  const name = '王兴闻 <研发>&协作测试'
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  try {
    await mount(a, room, 'Alice', false, name)
    // Keep the transient name visible for the geometry/pixel assertions; fade
    // timing is exercised separately below with the same browser clock.
    await b.clock.install()
    await mount(b, room, 'Bob')
    await b.clock.pauseAt(await b.evaluate(() => Date.now() + 1_000))
    await selectRange(a, 'H12:I13')
    await b.clock.runFor(50)
    await expectHighlight(b, 11, 7, 12, 8)
    const verifyLabel = async () => {
      await expect.poll(() => nativeHighlights(b).then(items => items[0]?.labels[0]?.text)).toBe(name)
      const mark = (await nativeHighlights(b))[0]!
      const label = mark.labels[0]!
      expect(label.color).toBe(mark.color)
      expect(label.right).toBeCloseTo(label.rangeWidth)
      expect(label.top).toBe(label.rangeHeight + 2)
    }
    await verifyLabel()
    // Check real painted pixels below the border, not just the shape metadata.
    await expect.poll(() => b.evaluate(() => {
      const state = window.__SHEET_PRESENCE_TEST__!
      const cell = state.api.getActiveWorkbook()!.getActiveSheet()!.getRange('I13').getCellRect()
      const mark = [...state.marks.getShapeMap().values()][0]!
      const color = mark.selection.style!.stroke!
      const rgb = [1, 3, 5].map(offset => Number.parseInt(color.slice(offset, offset + 2), 16))
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[id^="univer-sheet-main-canvas"]')!
      const scale = canvas.width / canvas.getBoundingClientRect().width
      const pixels = canvas.getContext('2d')!.getImageData(
        Math.floor((cell.x + cell.width - 260) * scale), Math.ceil((cell.y + cell.height + 3) * scale),
        Math.ceil(260 * scale), Math.ceil(18 * scale),
      ).data
      let matches = 0
      for (let offset = 0; offset < pixels.length; offset += 4) {
        if (rgb.every((channel, index) => Math.abs(pixels[offset + index]! - channel) < 3) && pixels[offset + 3]! > 200) matches++
      }
      return matches
    })).toBeGreaterThan(5)
    await testInfo.attach('peer-name-original', { body: await b.screenshot({ path: testInfo.outputPath('peer-name-original.png') }), contentType: 'image/png' })
    const before = await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getCollaborationStateVector())
    await b.evaluate(() => {
      const sheet = window.__SHEET_PRESENCE_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!
      sheet.zoom(1.5)
      sheet.scrollToCell(6, 3, 0)
    })
    await b.clock.runFor(50)
    await verifyLabel()
    expect(await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getCollaborationStateVector())).toBe(before)
    await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!
      .setFreeze({ startRow: 2, startColumn: 1, xSplit: 1, ySplit: 2 }))
    await b.clock.runFor(50)
    await verifyLabel()
    await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.marks.refreshShapes())
    await verifyLabel()
    await testInfo.attach('peer-name-zoom-scroll-freeze', { body: await b.screenshot({ path: testInfo.outputPath('peer-name-zoom-scroll-freeze.png') }), contentType: 'image/png' })
    // Removing the peer's native marks must leave no independent label overlay.
    await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.marks.removeAllShapes())
    await expect.poll(() => nativeHighlights(b)).toEqual([])
    await selectRange(a, 'J14')
    await expectHighlight(b, 13, 9)
    await verifyLabel()
    await a.close()
    await expect.poll(() => nativeHighlights(b)).toEqual([])
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})

test('peer names fade once per selection change without hiding borders or restarting on redraw', async ({ browser }, testInfo) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `sheet-presence-label-fade-${randomUUID()}`
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  try {
    await mount(a, room, 'Alice')
    await b.clock.install()
    await mount(b, room, 'Bob')
    await b.clock.pauseAt(await b.evaluate(() => Date.now() + 1_000))
    const before = await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getCollaborationStateVector())
    await selectRange(a, 'C4:D5')
    await expectHighlight(b, 3, 2, 4, 3)
    const label = async () => (await nativeHighlights(b))[0]!.labels[0]!
    expect(await label()).toMatchObject({ text: 'Alice', opacity: 1, visible: true })
    await b.clock.runFor(32)
    const fullInk = await labelInkBelowCell(b, 'D5')
    expect(fullInk).toBeGreaterThan(100)
    await b.clock.runFor(400)
    expect((await label()).opacity).toBe(1)
    await b.clock.runFor(218)
    expect((await label()).opacity).toBeGreaterThan(0.3)
    expect((await label()).opacity).toBeLessThan(0.7)
    const fadingInk = await labelInkBelowCell(b, 'D5')
    expect(fadingInk).toBeGreaterThan(fullInk * 0.2)
    expect(fadingInk).toBeLessThan(fullInk * 0.8)
    await testInfo.attach('peer-name-fading', { body: await b.screenshot(), contentType: 'image/png' })
    await b.clock.runFor(300)
    await expectHighlight(b, 3, 2, 4, 3)
    expect(await label()).toMatchObject({ opacity: 0, visible: false })
    expect(await labelInkBelowCell(b, 'D5')).toBe(0)
    await testInfo.attach('peer-name-hidden-border-retained', { body: await b.screenshot(), contentType: 'image/png' })
    // Receiver movement, unchanged peer state and native geometry rebuilds are
    // not a new remote selection, so must not resurrect an expired name.
    await selectRange(b, 'G8')
    await a.evaluate(() => {
      const awareness = window.__SHEET_PRESENCE_TEST__!.collaboration.awareness
      const local = awareness.getSnapshot().connections.find(presence => presence.isLocal)!
      awareness.updateLocation(local.selectedSheetId!, local.selections)
    })
    await b.evaluate(() => {
      const state = window.__SHEET_PRESENCE_TEST__!
      const sheet = state.api.getActiveWorkbook()!.getActiveSheet()!
      sheet.zoom(1.25)
      sheet.scrollToCell(1, 1, 0)
      state.marks.refreshShapes()
    })
    await b.clock.runFor(100)
    await expectHighlight(b, 3, 2, 4, 3)
    expect(await label()).toMatchObject({ opacity: 0, visible: false })
    expect(await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getCollaborationStateVector())).toBe(before)
    await selectRange(a, 'E8')
    await expectHighlight(b, 7, 4)
    expect(await label()).toMatchObject({ opacity: 1, visible: true })
    await b.clock.runFor(650)
    expect((await label()).opacity).toBeGreaterThan(0.3)
    expect((await label()).opacity).toBeLessThan(0.7)
    await selectRange(a, 'F9')
    await expectHighlight(b, 8, 5)
    expect(await label()).toMatchObject({ opacity: 1, visible: true })
    await b.clock.runFor(1_900)
    expect(await label()).toMatchObject({ opacity: 0, visible: false })
    await selectRange(a, 'H10')
    await expectHighlight(b, 9, 7)
    await b.clock.runFor(650)
    await a.close()
    await expect.poll(() => nativeHighlights(b)).toEqual([])
    // Disposal in the middle of a fade must cancel queued frames/timers.
    await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.dispose())
    await b.clock.runFor(2_000)
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})

test('moving another peer does not restart a stationary peer name', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage(), c = await browser.newPage()
  const room = `sheet-presence-label-independent-${randomUUID()}`
  try {
    await mount(a, room, 'Alice')
    await mount(b, room, 'Bob')
    await c.clock.install()
    await mount(c, room, 'Charlie')
    await c.clock.pauseAt(await c.evaluate(() => Date.now() + 1_000))
    await selectRange(a, 'B3')
    await selectRange(b, 'G8')
    await expect.poll(() => nativeHighlights(c).then(items => items.length)).toBe(2)
    await c.clock.runFor(1_900)
    expect((await nativeHighlights(c)).flatMap(mark => mark.labels).every(label => !label.visible)).toBe(true)
    await selectRange(b, 'H9')
    await expect.poll(() => nativeHighlights(c).then(items => items.flatMap(mark => mark.labels)
      .map(({ text, opacity, visible }) => ({ text, opacity, visible })))).toEqual([
      { text: 'Alice', opacity: 0, visible: false },
      { text: 'Bob', opacity: 1, visible: true },
    ])
    await c.clock.runFor(1_900)
    expect((await nativeHighlights(c)).flatMap(mark => mark.labels).every(label => !label.visible)).toBe(true)
  } finally { await Promise.all([a.close(), b.close(), c.close()]) }
})

test('dragging a selection publishes and displays the name only after pointer release', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `sheet-presence-label-drag-${randomUUID()}`
  try {
    await mount(a, room, 'Alice')
    await mount(b, room, 'Bob')
    await selectRange(a, 'B3')
    await expectHighlight(b, 2, 1)
    await expect.poll(() => nativeHighlights(b).then(items => items[0]?.labels[0]?.visible)).toBe(false)
    const cells = await a.evaluate(() => {
      const sheet = window.__SHEET_PRESENCE_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!
      return ['D6', 'F8'].map(range => {
        const rect = sheet.getRange(range).getCellRect()
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      })
    })
    const canvas = await a.locator('canvas[id^="univer-sheet-main-canvas"]').boundingBox()
    if (!canvas) throw new Error('Spreadsheet canvas is not visible.')
    await a.mouse.move(canvas.x + cells[0]!.x, canvas.y + cells[0]!.y)
    await a.mouse.down()
    await a.mouse.move(canvas.x + cells[1]!.x, canvas.y + cells[1]!.y, { steps: 5 })
    await expectHighlight(b, 2, 1)
    expect((await nativeHighlights(b))[0]!.labels[0]!.visible).toBe(false)
    await a.mouse.up()
    await expectHighlight(b, 5, 3, 7, 5)
    expect((await nativeHighlights(b))[0]!.labels[0]!).toMatchObject({ opacity: 1, visible: true })
  } finally { await a.close(); await b.close() }
})

for (const readOnly of [false, true]) {
test(`hovering a peer range restores and holds its name without blocking the grid (viewer=${readOnly})`, async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  const room = `sheet-presence-label-hover-${randomUUID()}`
  try {
    await mount(a, room, 'Alice')
    await b.clock.install()
    await mount(b, room, 'Bob', readOnly)
    await b.clock.pauseAt(await b.evaluate(() => Date.now() + 1_000))
    await selectRange(a, 'C4:D5')
    await expectHighlight(b, 3, 2, 4, 3)
    await b.clock.runFor(900)
    const label = async () => (await nativeHighlights(b))[0]!.labels[0]!
    expect((await label()).visible).toBe(false)
    const before = await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getCollaborationStateVector())
    await hoverCell(b, 'C4')
    await expect.poll(label).toMatchObject({ opacity: 1, visible: true })
    await b.clock.runFor(2_000)
    expect(await label()).toMatchObject({ opacity: 1, visible: true, evented: false })
    // Moving within the same multi-cell range does not restart a disappearing name.
    await hoverCell(b, 'D5')
    await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.marks.refreshShapes())
    await b.clock.runFor(1_000)
    expect(await label()).toMatchObject({ opacity: 1, visible: true })
    // Clicks still reach the native grid; no overlay consumes the input.
    await b.mouse.down()
    await b.mouse.up()
    if (!readOnly) {
      await expect.poll(() => b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.api.getActiveWorkbook()!
        .getActiveSheet()!.getSelection()!.getActiveRange()!.getRange().startRow)).toBe(4)
    }
    expect(await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.testDriver.getCollaborationStateVector())).toBe(before)
    // Leaving the canvas for the toolbar must release a stationary hover.
    await b.mouse.move(10, 10)
    await b.clock.runFor(150)
    expect((await label()).opacity).toBeGreaterThan(0.3)
    expect((await label()).opacity).toBeLessThan(0.7)
    await b.clock.runFor(200)
    expect(await label()).toMatchObject({ opacity: 0, visible: false })
    await expectHighlight(b, 3, 2, 4, 3)
    // Return to the exact same cell, not just another cell of the range.
    await hoverCell(b, 'D5')
    await expect.poll(label).toMatchObject({ opacity: 1, visible: true })
    // A peer moving away must not remain pinned by stale hover state.
    await selectRange(a, 'F8')
    await expectHighlight(b, 7, 5)
    await b.clock.runFor(900)
    expect((await label()).visible).toBe(false)
    await hoverCell(b, 'F8')
    await expect.poll(label).toMatchObject({ opacity: 1, visible: true })
    await a.close()
    await expect.poll(() => nativeHighlights(b)).toEqual([])
    await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.session.dispose())
    await b.clock.runFor(1_000)
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})
}

test('peer-name hover follows zoom, freeze and scrolling and clears on headers', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `sheet-presence-label-hover-geometry-${randomUUID()}`
  try {
    await mount(a, room, 'Alice')
    await b.clock.install()
    await mount(b, room, 'Bob')
    await b.clock.pauseAt(await b.evaluate(() => Date.now() + 1_000))
    await b.evaluate(() => {
      const sheet = window.__SHEET_PRESENCE_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!
      sheet.zoom(1.5)
      sheet.setFreeze({ startRow: 2, startColumn: 1, xSplit: 1, ySplit: 2 })
      sheet.scrollToCell(6, 3, 0)
    })
    await selectRange(a, 'H12:I13')
    await expectHighlight(b, 11, 7, 12, 8)
    await b.clock.runFor(900)
    const label = async () => (await nativeHighlights(b))[0]!.labels[0]!
    expect((await label()).visible).toBe(false)
    await hoverCell(b, 'H12')
    await expect.poll(label).toMatchObject({ opacity: 1, visible: true })
    await b.clock.runFor(1_000)
    expect((await label()).visible).toBe(true)
    const canvas = await b.locator('canvas[id^="univer-sheet-main-canvas"]').boundingBox()
    if (!canvas) throw new Error('Spreadsheet canvas is not visible.')
    await b.mouse.move(canvas.x + 10, canvas.y + 10)
    await b.clock.runFor(350)
    expect((await label()).visible).toBe(false)
    await hoverCell(b, 'I13')
    await expect.poll(label).toMatchObject({ opacity: 1, visible: true })
    await b.evaluate(() => window.__SHEET_PRESENCE_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!
      .scrollToCell(20, 3, 0))
    await b.clock.runFor(350)
    expect((await label()).visible).toBe(false)
  } finally { await a.close(); await b.close() }
})

test('hover independently pins multi-range and overlapping peer names', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage(), c = await browser.newPage()
  const room = `sheet-presence-label-hover-multi-${randomUUID()}`
  try {
    await mount(a, room, 'Alice')
    await mount(b, room, 'Bob')
    await c.clock.install()
    await mount(c, room, 'Charlie')
    await c.clock.pauseAt(await c.evaluate(() => Date.now() + 1_000))
    await a.evaluate(() => window.__SHEET_PRESENCE_TEST__!.collaboration.awareness.updateLocation('sheet-1', [
      { startRow: 3, startColumn: 2, endRow: 4, endColumn: 3 },
      { startRow: 8, startColumn: 5, endRow: 8, endColumn: 5 },
    ]))
    await selectRange(b, 'C4:D5')
    await expect.poll(() => nativeHighlights(c).then(items => items.length)).toBe(3)
    await c.clock.runFor(900)
    await hoverCell(c, 'F9')
    await expect.poll(() => nativeHighlights(c).then(items => items.filter(mark => mark.labels[0]?.visible)
      .map(mark => ({ row: mark.range.startRow, name: mark.labels[0]!.text })))).toEqual([{ row: 8, name: 'Alice' }])
    await c.clock.runFor(1_000)
    await hoverCell(c, 'C4')
    await c.clock.runFor(350)
    await expect.poll(() => nativeHighlights(c).then(items => items.filter(mark => mark.labels[0]?.visible)
      .map(mark => mark.labels[0]!.text).sort())).toEqual(['Alice', 'Bob'])
    await c.clock.runFor(1_000)
    expect((await nativeHighlights(c)).filter(mark => mark.labels[0]?.visible)).toHaveLength(2)
    await a.close()
    await expectHighlight(c, 3, 2, 4, 3)
    expect((await nativeHighlights(c))[0]!.labels[0]!).toMatchObject({ text: 'Bob', opacity: 1, visible: true })
  } finally { await Promise.all([a.close(), b.close(), c.close()]) }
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
