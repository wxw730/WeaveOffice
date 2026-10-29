import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import type { FUniver } from '@univerjs/core/facade'
import type { WebsocketCollaborationSession } from '../apps/web/src/features/collaborative-sheet/collaboration/websocket-collaboration-session'
import type { StandaloneSpreadsheetSession } from '../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet'

declare global {
  interface Window {
    __SHEET_DRAWING_REFRESH__?: {
      api: FUniver
      connection: WebsocketCollaborationSession
      session: StandaloneSpreadsheetSession
      imageLoaded(sheetId: string, drawingId: string): boolean
    }
  }
}

async function mount(page: Page, room: string, readOnly = false): Promise<void> {
  await page.goto('/login')
  await page.evaluate(async ({ room, readOnly }) => {
    const dataPath = '/src/features/collaborative-sheet/data/blank-workbook.ts'
    const connectionPath = '/src/features/collaborative-sheet/collaboration/websocket-collaboration-session.ts'
    const editorPath = '/src/features/collaborative-sheet/services/create-standalone-spreadsheet.ts'
    const facadePath = '/node_modules/.vite/deps/@univerjs_core_facade.js'
    const drawingPath = '/node_modules/.vite/deps/@univerjs_drawing.js'
    const renderPath = '/node_modules/.vite/deps/@univerjs_engine-render.js'
    const { createBlankWorkbook } = await import(dataPath) as typeof import('../apps/web/src/features/collaborative-sheet/data/blank-workbook')
    const { createWebsocketCollaborationSession } = await import(connectionPath) as typeof import('../apps/web/src/features/collaborative-sheet/collaboration/websocket-collaboration-session')
    const { createStandaloneSpreadsheet } = await import(editorPath) as typeof import('../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet')
    const { FUniver: Facade } = await import(facadePath) as typeof import('@univerjs/core/facade')
    const { getDrawingShapeKeyByDrawingSearch } = await import(drawingPath) as typeof import('@univerjs/drawing')
    const { IRenderManagerService, Image: NativeImage } = await import(renderPath) as typeof import('@univerjs/engine-render')
    await import('/src/features/collaborative-sheet/styles/univer.css')
    const user = { id: readOnly ? 'viewer' : 'editor', name: readOnly ? 'Viewer' : 'Editor' }
    const connection = await createWebsocketCollaborationSession({
      documentId: room, initialWorkbookData: createBlankWorkbook(room), user,
    })
    const host = document.createElement('div')
    host.style.cssText = 'position:fixed;inset:0'
    document.body.replaceChildren(host)
    let api: FUniver | undefined
    const newAPI = Facade.newAPI
    Facade.newAPI = wrapped => { api = newAPI(wrapped); return api }
    let session: StandaloneSpreadsheetSession
    try {
      session = await createStandaloneSpreadsheet(host, connection.workbook.toWorkbookData(), {
        collaborativeWorkbook: connection.workbook, collaborationAwareness: connection.awareness,
        imageStorage: { collaborationKey: room }, user, readOnly,
      })
    } catch (error) {
      connection.destroy()
      throw error
    } finally { Facade.newAPI = newAPI }
    if (!api) throw new Error('Missing sheet Facade')
    const native = api
    const unitId = native.getActiveWorkbook()!.getId()
    window.__SHEET_DRAWING_REFRESH__ = {
      api, session, connection,
      imageLoaded(sheetId, drawingId) {
        const object = native.getActiveWorkbook()!.getSheets()[0]!.getInject().get(IRenderManagerService)
          .getRenderUnitById(unitId)?.scene.getObject(getDrawingShapeKeyByDrawingSearch({
            unitId, subUnitId: sheetId, drawingId,
          }))
        const image = object instanceof NativeImage ? object.getNative() : null
        return !!image?.complete && image.naturalWidth > 0 && object?.visible === true
      },
    }
    window.addEventListener('pagehide', () => { session.dispose(); connection.destroy() }, { once: true })
  }, { room, readOnly })
  await expect(page.locator('canvas[id^="univer-sheet-main-canvas"]')).toBeVisible()
}

const saved = (page: Page) => page.evaluate(() => {
  const { connection } = window.__SHEET_DRAWING_REFRESH__!
  return Object.fromEntries([...connection.workbook.sheets.keys()].map(id =>
    [id, [...connection.workbook.getSheet(id)!.drawings.keys()].sort()]))
})
const vector = (page: Page) => page.evaluate(() => window.__SHEET_DRAWING_REFRESH__!.session.testDriver.getCollaborationStateVector())

async function activate(page: Page, sheetId: string): Promise<void> {
  await page.evaluate(sheetId => window.__SHEET_DRAWING_REFRESH__!.session.testDriver.setActiveSheet(sheetId), sheetId)
  await expect.poll(() => page.evaluate(() => window.__SHEET_DRAWING_REFRESH__!.session.testDriver.getActiveSheetId())).toBe(sheetId)
}

async function upload(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const { api } = window.__SHEET_DRAWING_REFRESH__!
    const canvas = document.createElement('canvas')
    canvas.width = 96; canvas.height = 48
    const context = canvas.getContext('2d')!
    context.fillStyle = '#fb7185'; context.fillRect(0, 0, 96, 48)
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/png'))
    const before = api.getActiveWorkbook()!.getActiveSheet()!.getImages().map(image => image.getId())
    const success = await api.executeCommand('sheet.command.insert-float-image', {
      files: [new File([blob], 'multi-sheet.png', { type: 'image/png' })],
    })
    if (!success) throw new Error('Native image upload failed')
    const image = api.getActiveWorkbook()!.getActiveSheet()!.getImages().find(image => !before.includes(image.getId()))
    if (!image) throw new Error('Missing uploaded image')
    return image.getId()
  })
}

for (const firstSheetHasImage of [true, false]) {
test(`uploaded images on added sheets survive tab switches, reload, viewer replay and real deletion undo (first=${firstSheetHasImage})`, async ({ browser }) => {
  const editor = await browser.newPage(), viewer = await browser.newPage()
  const files = new Map<string, Buffer>(), downloaded = new Set<string>()
  const errors: string[] = []
  for (const page of [editor, viewer]) {
    page.on('pageerror', error => errors.push(error.message))
    // Exercise native upload and protected file loading; binary storage is
    // isolated in the test rather than writing the user's object store.
    await page.route('**/api/v1/documents/**/files**', async route => {
      const request = route.request()
      if (request.method() === 'POST') {
        const id = randomUUID()
        files.set(id, request.postDataBuffer()!)
        await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({
          file: { id, originalName: 'multi-sheet.png', contentType: 'image/png' },
        }) })
      } else {
        const id = new URL(request.url()).pathname.split('/').at(-1)!
        const body = files.get(id)
        if (body) downloaded.add(id)
        await route.fulfill({ status: body ? 200 : 404, contentType: 'image/png', body: body ?? '' })
      }
    })
  }
  try {
    const room = `drawing-multi-${randomUUID()}`
    await mount(editor, room)
    const first = firstSheetHasImage ? await upload(editor) : null
    if (first) await expect.poll(() => editor.evaluate(id => window.__SHEET_DRAWING_REFRESH__!.imageLoaded('sheet-1', id), first)).toBe(true)
    const secondSheet = await editor.evaluate(() => window.__SHEET_DRAWING_REFRESH__!.session.testDriver.insertSheet('Second'))
    await activate(editor, secondSheet)
    const second = await upload(editor)
    await expect.poll(() => editor.evaluate(({ sheet, id }) => window.__SHEET_DRAWING_REFRESH__!.imageLoaded(sheet, id),
      { sheet: secondSheet, id: second })).toBe(true)
    const thirdSheet = await editor.evaluate(() => window.__SHEET_DRAWING_REFRESH__!.session.testDriver.insertSheet('Third'))
    await activate(editor, thirdSheet)
    const third = await upload(editor)
    const expected = { 'sheet-1': first ? [first] : [], [secondSheet]: [second], [thirdSheet]: [third] }
    await expect.poll(() => saved(editor)).toEqual(expected)
    expect(await editor.evaluate(() => {
      const { connection } = window.__SHEET_DRAWING_REFRESH__!
      return [...connection.workbook.sheets.keys()].flatMap(sheetId =>
        [...connection.workbook.getSheet(sheetId)!.drawings.values()].map(image => image.source))
    })).toEqual(expect.arrayContaining([...files.keys()].map(id => `weaveoffice-file://${id}/image.png`)))
    await activate(editor, 'sheet-1')
    if (first) await expect.poll(() => editor.evaluate(id => window.__SHEET_DRAWING_REFRESH__!.imageLoaded('sheet-1', id), first)).toBe(true)
    await expect.poll(() => saved(editor)).toEqual(expected)

    await mount(viewer, room, true)
    for (const page of [editor, viewer]) {
      await mount(page, room, page === viewer)
      await expect.poll(() => saved(page)).toEqual(expected)
      const targets = first ? [['sheet-1', first], [secondSheet, second], [thirdSheet, third], ['sheet-1', first]]
        : [[secondSheet, second], [thirdSheet, third], [secondSheet, second]]
      for (const [sheet, id] of targets) {
        await activate(page, sheet!)
        await expect.poll(() => page.evaluate(({ sheet, id }) => window.__SHEET_DRAWING_REFRESH__!.imageLoaded(sheet, id),
          { sheet: sheet!, id: id! })).toBe(true)
        await expect.poll(() => saved(page)).toEqual(expected)
      }
    }
    expect(downloaded.size).toBe(first ? 3 : 2)
    await activate(editor, secondSheet)
    await editor.evaluate(({ sheet, id }) => {
      const d = window.__SHEET_DRAWING_REFRESH__!.session.testDriver
      d.stopUndoCapturing(); d.removeFloatingImage(sheet, id); d.stopUndoCapturing()
    }, { sheet: secondSheet, id: second })
    await expect.poll(() => saved(viewer)).toEqual({ ...expected, [secondSheet]: [] })
    await editor.evaluate(() => window.__SHEET_DRAWING_REFRESH__!.session.testDriver.undoShared())
    await expect.poll(() => saved(viewer)).toEqual(expected)
    await mount(editor, room)
    await activate(editor, secondSheet)
    await expect.poll(() => editor.evaluate(({ sheet, id }) => window.__SHEET_DRAWING_REFRESH__!.imageLoaded(sheet, id),
      { sheet: secondSheet, id: second })).toBe(true)
    await expect.poll(async () => (await vector(editor)) === (await vector(viewer))).toBe(true)
    expect(errors).toEqual([])
    await expect(viewer.getByText('该范围已被保护，目前无编辑权限。如需编辑，请联系创建者。', { exact: true })).toHaveCount(0)
  } finally { await editor.close(); await viewer.close() }
})
}
