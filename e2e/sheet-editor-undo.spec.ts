import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import type { FUniver } from '@univerjs/core/facade'
import type { WebsocketCollaborationSession } from '../apps/web/src/features/collaborative-sheet/collaboration/websocket-collaboration-session'
import type { StandaloneSpreadsheetSession } from '../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet'

declare global {
  interface Window {
    __SHEET_UNDO_TEST__?: {
      api: FUniver
      session: StandaloneSpreadsheetSession
      connection: WebsocketCollaborationSession
      editorText(formulaBar?: boolean): string | undefined
    }
  }
}

async function mountSheet(page: Page, room: string, readOnly = false): Promise<void> {
  await page.goto('/login')
  await page.evaluate(async ({ room, readOnly }) => {
    const dataPath = '/src/features/collaborative-sheet/data/blank-workbook.ts'
    const connectionPath = '/src/features/collaborative-sheet/collaboration/websocket-collaboration-session.ts'
    const editorPath = '/src/features/collaborative-sheet/services/create-standalone-spreadsheet.ts'
    const facadePath = '/node_modules/.vite/deps/@univerjs_core_facade.js'
    const corePath = '/node_modules/.vite/deps/@univerjs_core.js'
    const { createBlankWorkbook } = await import(dataPath) as typeof import('../apps/web/src/features/collaborative-sheet/data/blank-workbook')
    const { createWebsocketCollaborationSession } = await import(connectionPath) as typeof import('../apps/web/src/features/collaborative-sheet/collaboration/websocket-collaboration-session')
    const { createStandaloneSpreadsheet } = await import(editorPath) as typeof import('../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet')
    const { FUniver: Facade } = await import(facadePath) as typeof import('@univerjs/core/facade')
    const core = await import(corePath) as typeof import('@univerjs/core')
    await import('/src/features/collaborative-sheet/styles/univer.css')

    const user = { id: crypto.randomUUID(), name: 'Undo test' }
    const connection = await createWebsocketCollaborationSession({
      documentId: room, initialWorkbookData: createBlankWorkbook(room), user,
    })
    await connection.waitForSync()
    const host = document.createElement('div')
    host.style.cssText = 'position:fixed;inset:0'
    document.body.replaceChildren(host)
    let api: FUniver | undefined
    const newAPI = Facade.newAPI
    Facade.newAPI = wrapped => { api = newAPI(wrapped); return api }
    let session: StandaloneSpreadsheetSession
    try {
      session = await createStandaloneSpreadsheet(host, connection.workbook.toWorkbookData(), {
        collaborativeWorkbook: connection.workbook,
        collaborationAwareness: connection.awareness, user, readOnly,
      })
    } catch (error) {
      connection.destroy()
      throw error
    } finally { Facade.newAPI = newAPI }
    if (!api) throw new Error('Could not capture sheet Facade')
    const instances = api.getActiveWorkbook()!.getActiveSheet()!.getInject().get(core.IUniverInstanceService)
    window.__SHEET_UNDO_TEST__ = {
      api, session, connection,
      editorText: formulaBar => instances.getUnit(
        formulaBar ? core.DOCS_FORMULA_BAR_EDITOR_UNIT_ID_KEY : core.DOCS_NORMAL_EDITOR_UNIT_ID_KEY,
        core.UniverInstanceType.UNIVER_DOC,
      )?.getBody()?.dataStream,
    }
    window.addEventListener('pagehide', () => { session.dispose(); connection.destroy() }, { once: true })
  }, { room, readOnly })
  await expect(page.locator('canvas').last()).toBeVisible()
}

const values = (page: Page) => page.evaluate(() => window.__SHEET_UNDO_TEST__!.api
  .getActiveWorkbook()!.getActiveSheet()!.getRange('A1:B1').getValues(true)
  .map(row => row.map(value => typeof value === 'object' && value !== null ? value.toPlainText() : value ?? null)))
const draft = (page: Page, formulaBar = false) => page.evaluate(formulaBar =>
  window.__SHEET_UNDO_TEST__!.editorText(formulaBar), formulaBar)

async function editA1(page: Page, formulaBar = false): Promise<void> {
  await page.evaluate(() => window.__SHEET_UNDO_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!.getRange('A1').activate())
  if (formulaBar) {
    // Click the rendered formula-bar text area, not a synthetic command.
    await page.locator('canvas').first().click({ position: { x: 24, y: 12 } })
  } else {
    const rect = await page.locator('canvas').evaluateAll(elements => elements
      .map(element => element.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height)[0]?.toJSON())
    if (!rect) throw new Error('Sheet canvas is missing')
    await page.mouse.dblclick(rect.x + 85, rect.y + 43)
  }
  await expect.poll(() => page.evaluate(() => window.__SHEET_UNDO_TEST__!.api.getActiveWorkbook()!.isCellEditing())).toBe(true)
  // Home/End are not consistent caret-to-edge keys on macOS contenteditable.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End')
}

for (const formulaBar of [false, true]) {
  test(`uncommitted sheet text uses native undo; committed edits stay collaborative (formulaBar=${formulaBar})`, async ({ browser }) => {
    const a = await browser.newPage(), b = await browser.newPage()
    const room = `sheet-editor-undo-${randomUUID()}`
    const errors: string[] = []
    for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
    try {
      await mountSheet(a, room)
      await mountSheet(b, room)
      await a.evaluate(() => {
        const state = window.__SHEET_UNDO_TEST__!
        state.api.getActiveWorkbook()!.getActiveSheet()!.getRange('A1').setValue('base')
        state.session.testDriver.stopUndoCapturing()
      })
      await expect.poll(() => values(b)).toEqual([['base', null]])
      await b.evaluate(() => window.__SHEET_UNDO_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!.getRange('B1').setValue('peer'))
      await expect.poll(() => values(a)).toEqual([['base', 'peer']])

      await editA1(a, formulaBar)
      const vector = await a.evaluate(() => window.__SHEET_UNDO_TEST__!.session.testDriver.getCollaborationStateVector())
      await a.keyboard.type('123', { delay: 100 })
      await expect.poll(() => draft(a, formulaBar)).toBe('base123\r\n')
      await a.keyboard.press('ControlOrMeta+z')
      await expect.poll(() => draft(a, formulaBar)).toBe('base\r\n')
      expect(await values(a)).toEqual([['base', 'peer']])
      expect(await values(b)).toEqual([['base', 'peer']])
      // Exhausting draft history must not fall through to an older shared edit.
      await a.keyboard.press('ControlOrMeta+z')
      expect(await draft(a, formulaBar)).toBe('base\r\n')
      expect(await values(b)).toEqual([['base', 'peer']])
      await a.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y')
      await expect.poll(() => draft(a, formulaBar)).toBe('base123\r\n')
      expect(await values(a)).toEqual([['base', 'peer']])
      expect(await values(b)).toEqual([['base', 'peer']])
      expect(await a.evaluate(() => window.__SHEET_UNDO_TEST__!.session.testDriver.getCollaborationStateVector())).toBe(vector)

      // A subsequent Unicode input is a separate native batch after redo.
      // This tests committed Unicode input, not an operating-system IME.
      await a.keyboard.insertText('中文')
      await expect.poll(() => draft(a, formulaBar)).toBe('base123中文\r\n')
      await a.keyboard.press('ControlOrMeta+z')
      await expect.poll(() => draft(a, formulaBar)).toBe('base123\r\n')

      await a.keyboard.press('Enter')
      await expect.poll(() => values(b)).toEqual([['base123', 'peer']])
      // The toolbar resumes workbook/Yjs history after the editor closes.
      await a.getByRole('button', { name: '撤销', exact: true }).first().click()
      await expect.poll(() => values(a)).toEqual([['base', 'peer']])
      await expect.poll(() => values(b)).toEqual([['base', 'peer']])
      await a.getByRole('button', { name: '重做', exact: true }).first().click()
      await expect.poll(() => values(b)).toEqual([['base123', 'peer']])

      await editA1(a, formulaBar)
      await a.keyboard.type('discard')
      await a.keyboard.press('Escape')
      expect(await values(a)).toEqual([['base123', 'peer']])
      expect(await values(b)).toEqual([['base123', 'peer']])
      await mountSheet(b, room)
      expect(await values(b)).toEqual([['base123', 'peer']])
      expect(errors).toEqual([])
    } finally { await a.close(); await b.close() }
  })
}

test('paused and read-only sheets cannot bypass undo/redo restrictions', async ({ browser }) => {
  const a = await browser.newPage(), viewer = await browser.newPage()
  const room = `sheet-undo-guard-${randomUUID()}`
  try {
    await mountSheet(a, room)
    await a.evaluate(() => {
      const state = window.__SHEET_UNDO_TEST__!
      state.api.getActiveWorkbook()!.getActiveSheet()!.getRange('A1').setValue('base')
      state.session.testDriver.stopUndoCapturing()
    })
    await editA1(a)
    await a.keyboard.type('123')
    await expect.poll(() => draft(a)).toBe('base123\r\n')
    await a.evaluate(() => window.__SHEET_UNDO_TEST__!.session.setEditingPaused(true))
    const paused = await draft(a)
    for (const id of ['univer.command.undo', 'univer.command.redo']) {
      await a.evaluate(id => window.__SHEET_UNDO_TEST__!.api.executeCommand(id), id)
      expect(await draft(a)).toBe(paused)
      expect(await values(a)).toEqual([['base', null]])
    }
    await a.evaluate(() => window.__SHEET_UNDO_TEST__!.session.setEditingPaused(false))
    await a.keyboard.press('Escape')
    await mountSheet(viewer, room, true)
    for (const id of ['univer.command.undo', 'univer.command.redo']) {
      await viewer.evaluate(id => window.__SHEET_UNDO_TEST__!.api.executeCommand(id), id)
      expect(await values(viewer)).toEqual([['base', null]])
      expect(await values(a)).toEqual([['base', null]])
    }
  } finally { await a.close(); await viewer.close() }
})
