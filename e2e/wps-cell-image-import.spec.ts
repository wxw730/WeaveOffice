import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import type { IWorkbookData } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import { importXlsxWorkbook } from '@weaveoffice/spreadsheet-import'
import { createWpsCellImageFixture } from '../packages/spreadsheet-import/test/wps-cell-image-fixture'
import type { WebsocketCollaborationSession } from '../apps/web/src/features/collaborative-sheet/collaboration/websocket-collaboration-session'
import type { StandaloneSpreadsheetSession } from '../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet'

declare global {
  interface Window {
    __WPS_IMAGE__?: {
      api: FUniver
      connection: WebsocketCollaborationSession
      session: StandaloneSpreadsheetSession
      imageLoaded(row?: number, column?: number): boolean
    }
  }
}

async function mount(page: Page, room: string, workbook: IWorkbookData, readOnly: boolean): Promise<void> {
  await page.goto('/login')
  await page.evaluate(async ({ room, workbook, readOnly }) => {
    const connectionPath = '/src/features/collaborative-sheet/collaboration/websocket-collaboration-session.ts'
    const editorPath = '/src/features/collaborative-sheet/services/create-standalone-spreadsheet.ts'
    const facadePath = '/node_modules/.vite/deps/@univerjs_core_facade.js'
    const sheetsPath = '/node_modules/.vite/deps/@univerjs_sheets.js'
    const { createWebsocketCollaborationSession } = await import(connectionPath) as typeof import('../apps/web/src/features/collaborative-sheet/collaboration/websocket-collaboration-session')
    const { createStandaloneSpreadsheet } = await import(editorPath) as typeof import('../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet')
    const { FUniver: Facade } = await import(facadePath) as typeof import('@univerjs/core/facade')
    const { SheetSkeletonService } = await import(sheetsPath) as typeof import('@univerjs/sheets')
    await import('/src/features/collaborative-sheet/styles/univer.css')
    const user = { id: readOnly ? 'wps-viewer' : 'wps-editor', name: readOnly ? '图片查看者' : '图片编辑者' }
    const connection = await createWebsocketCollaborationSession({ documentId: room, initialWorkbookData: workbook, user })
    const host = document.createElement('div')
    host.style.cssText = 'position:fixed;inset:0'
    document.body.replaceChildren(host)
    let api: FUniver | undefined
    const original = Facade.newAPI
    Facade.newAPI = value => { api = original(value); return api }
    let session: StandaloneSpreadsheetSession
    try {
      session = await createStandaloneSpreadsheet(host, connection.workbook.toWorkbookData(), {
        collaborativeWorkbook: connection.workbook, collaborationAwareness: connection.awareness,
        imageStorage: { collaborationKey: room }, user, readOnly,
      })
    } catch (error) { connection.destroy(); throw error }
    finally { Facade.newAPI = original }
    if (!api) throw new Error('Missing Univer Facade')
    const native = api
    window.__WPS_IMAGE__ = {
      api, session, connection,
      imageLoaded(row = 0, column = 0) {
        const sheet = native.getActiveWorkbook()!.getActiveSheet()!
        const skeleton = sheet.getInject().get(SheetSkeletonService)
          .getSkeleton(native.getActiveWorkbook()!.getId(), sheet.getSheetId()) as import('@univerjs/engine-render').SpreadsheetSkeleton | undefined
        const font = skeleton?.getFont(row, column)
        const drawing = Object.values(font?.cellData?.p?.drawings ?? {})[0] as {
          source: string; imageSourceType: import('@univerjs/core').ImageSourceType
        } | undefined
        // Inspect the actual cell renderer, including URL sources used during
        // remote replay; the image I/O service's separate preview cache is not
        // evidence that the native cell was laid out or rendered.
        if (!drawing || !font?.documentSkeleton?.getSkeletonData()?.pages[0]?.skeDrawings.size) return false
        const image = font.imageCacheMap.getImage(drawing.imageSourceType, drawing.source)
        return !!image?.complete && image.naturalWidth > 0
      },
    }
    window.addEventListener('pagehide', () => { session.dispose(); connection.destroy() }, { once: true })
  }, { room, workbook, readOnly })
  await expect(page.locator('canvas[id^="univer-sheet-main-canvas"]')).toBeVisible()
}

const saved = (page: Page) => page.evaluate(() => {
  const workbook = window.__WPS_IMAGE__!.connection.workbook.toWorkbookData()
  return workbook.sheets[workbook.sheetOrder[0]!]!.cellData?.[0]?.[0]
})

for (const fixture of ['actual', 'multi-sheet'] as const) {
test(`WPS cell image renders, syncs, survives reload and supports normal formula editing/undo (${fixture})`, async ({ browser }, testInfo) => {
  const bytes = fixture === 'actual' ? new Uint8Array(await readFile('excel-demo/内嵌图片.xlsx')) : await createWpsCellImageFixture()
  const imported = await importXlsxWorkbook(bytes, { fileName: '内嵌图片.xlsx' })
  const editor = await browser.newPage(), viewer = await browser.newPage()
  const errors: string[] = []
  const downloads = new Set<Page>()
  const files = new Map(imported.imageFiles.map(file => [file.fileId, file]))
  for (const page of [editor, viewer]) {
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/api/v1/documents/**/files/**', async route => {
      const id = new URL(route.request().url()).pathname.split('/').at(-1)!
      const file = files.get(id)
      if (file) downloads.add(page)
      await route.fulfill({ status: file ? 200 : 404, contentType: file?.contentType ?? 'text/plain', body: file ? Buffer.from(file.body) : 'Missing' })
    })
  }
  try {
    const room = `wps-image-${randomUUID()}`
    await mount(editor, room, imported.workbook, false)
    await expect.poll(() => downloads.has(editor)).toBe(true)
    await expect.poll(() => editor.evaluate(() => window.__WPS_IMAGE__!.imageLoaded())).toBe(true)
    expect((await saved(editor))?.f).toBeUndefined()
    await mount(viewer, room, imported.workbook, true)
    await expect.poll(() => downloads.has(viewer)).toBe(true)
    await expect.poll(() => viewer.evaluate(() => window.__WPS_IMAGE__!.imageLoaded())).toBe(true)
    await expect.poll(() => saved(viewer)).toEqual(await saved(editor))
    await editor.screenshot({ path: testInfo.outputPath('wps-cell-image-import.png') })

    await mount(editor, room, imported.workbook, false)
    await expect.poll(() => editor.evaluate(() => window.__WPS_IMAGE__!.imageLoaded())).toBe(true)
    const initial = await saved(editor)
    await editor.evaluate(() => {
      const { api, session } = window.__WPS_IMAGE__!
      session.testDriver.stopUndoCapturing()
      api.getActiveWorkbook()!.getActiveSheet()!.getRange('A1').setValue('=SUM(1,2)')
      session.testDriver.stopUndoCapturing()
    })
    await expect.poll(() => viewer.evaluate(() => {
      const { session, api } = window.__WPS_IMAGE__!
      return session.testDriver.getCellDisplayValue(api.getActiveWorkbook()!.getActiveSheet()!.getSheetId(), 0, 0)
    })).toBe('3')
    await editor.evaluate(() => window.__WPS_IMAGE__!.session.testDriver.undoShared())
    await expect.poll(() => saved(viewer)).toEqual(initial)
    await expect.poll(() => viewer.evaluate(() => window.__WPS_IMAGE__!.imageLoaded())).toBe(true)
    if (fixture === 'multi-sheet') {
      await expect.poll(() => viewer.evaluate(() => window.__WPS_IMAGE__!.imageLoaded(1, 1))).toBe(true)
      await expect.poll(() => viewer.evaluate(() => window.__WPS_IMAGE__!.imageLoaded(3, 3))).toBe(true)
      const secondSheet = imported.workbook.sheetOrder[1]!
      for (const page of [editor, viewer]) {
        await page.evaluate(id => window.__WPS_IMAGE__!.session.testDriver.setActiveSheet(id), secondSheet)
        await expect.poll(() => page.evaluate(() => window.__WPS_IMAGE__!.imageLoaded())).toBe(true)
      }
      await mount(editor, room, imported.workbook, false)
      await editor.evaluate(id => window.__WPS_IMAGE__!.session.testDriver.setActiveSheet(id), secondSheet)
      await expect.poll(() => editor.evaluate(() => window.__WPS_IMAGE__!.imageLoaded())).toBe(true)
    }
    expect(errors).toEqual([])
    await expect(viewer.getByText('该范围已被保护，目前无编辑权限。如需编辑，请联系创建者。', { exact: true })).toHaveCount(0)
  } finally { await editor.close(); await viewer.close() }
})
}
