import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import type { WebsocketDocumentSession } from '../apps/web/src/features/collaborative-document/collaboration/websocket-document-session'
import type { StandaloneDocumentSession } from '../apps/web/src/features/collaborative-document/services/create-standalone-document'

declare global {
  interface Window {
    __UNIVER_UPGRADE_WORD__?: {
      collaboration: WebsocketDocumentSession
      editor: StandaloneDocumentSession
      updates: number
    }
  }
}

async function mountWord(page: Page, room: string, readOnly = false): Promise<void> {
  await page.goto('/login')
  await page.evaluate(async ({ room, readOnly }) => {
    const { createBlankDocument } = await import(
      '/src/features/collaborative-document/data/blank-document.ts'
    ) as typeof import('../apps/web/src/features/collaborative-document/data/blank-document')
    const { createWebsocketDocumentSession } = await import(
      '/src/features/collaborative-document/collaboration/websocket-document-session.ts'
    ) as typeof import('../apps/web/src/features/collaborative-document/collaboration/websocket-document-session')
    const { createStandaloneDocument } = await import(
      '/src/features/collaborative-document/services/create-standalone-document.ts'
    ) as typeof import('../apps/web/src/features/collaborative-document/services/create-standalone-document')
    await import('/src/features/collaborative-document/styles/univer-document.css')
    const initialDocument = createBlankDocument(room, '原生视图操作升级验收')
    const collaboration = await createWebsocketDocumentSession({
      documentId: room,
      initialDocument,
    })
    const host = document.createElement('div')
    host.style.position = 'fixed'
    host.style.inset = '0'
    document.body.style.margin = '0'
    document.body.replaceChildren(host)
    const editor = await createStandaloneDocument(host, collaboration.collaborativeDocument.toDocumentData(initialDocument), {
      collaborativeDocument: collaboration.collaborativeDocument,
      awareness: collaboration.awareness,
      readOnly,
    })
    const fixture = { collaboration, editor, updates: 0 }
    collaboration.collaborativeDocument.document.on('update', () => { fixture.updates++ })
    window.__UNIVER_UPGRADE_WORD__ = fixture
  }, { room, readOnly })
  await page.getByRole('tab', { name: '视图', exact: true }).click()
  await expect(page.getByRole('button', { name: '缩放', exact: true })).toBeVisible()
}

test('Word native toolbar zoom/fullscreen remain local and preserve editing and peer sync', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `upgrade-word-${randomUUID()}`
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  try {
    await mountWord(a, room)
    await a.evaluate(() => window.__UNIVER_UPGRADE_WORD__!.editor.testDriver.appendText('原始正文'))
    await mountWord(b, room)
    await expect.poll(() => b.evaluate(() => window.__UNIVER_UPGRADE_WORD__!.editor.testDriver.getDataStream())).toContain('原始正文')
    const snapshots = await Promise.all([a, b].map(page => page.evaluate(() => ({
      snapshot: Array.from(window.__UNIVER_UPGRADE_WORD__!.collaboration.encodeSnapshot()),
      updates: window.__UNIVER_UPGRADE_WORD__!.updates,
    }))))
    const zoom = a.getByRole('button', { name: '缩放', exact: true })
    await zoom.click()
    await a.getByText('150%', { exact: true }).click()
    await expect(a.getByRole('textbox', { name: '缩放', exact: true })).toHaveValue('150%')
    await expect(b.getByRole('textbox', { name: '缩放', exact: true })).toHaveValue('100%')
    const fullscreen = a.getByRole('button', { name: '全屏', exact: true })
    await fullscreen.click()
    await expect.poll(() => a.evaluate(() => !!document.fullscreenElement)).toBe(true)
    await fullscreen.click()
    await expect.poll(() => a.evaluate(() => !!document.fullscreenElement)).toBe(false)
    expect(await Promise.all([a, b].map(page => page.evaluate(() => ({
      snapshot: Array.from(window.__UNIVER_UPGRADE_WORD__!.collaboration.encodeSnapshot()),
      updates: window.__UNIVER_UPGRADE_WORD__!.updates,
    }))))).toEqual(snapshots)
    await a.evaluate(() => window.__UNIVER_UPGRADE_WORD__!.editor.testDriver.appendText('缩放后继续编辑'))
    await expect.poll(() => b.evaluate(() => window.__UNIVER_UPGRADE_WORD__!.editor.testDriver.getDataStream())).toContain('缩放后继续编辑')
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})

test('readonly Word permits native zoom and fullscreen without document writes', async ({ page }) => {
  await mountWord(page, `upgrade-viewer-${randomUUID()}`, true)
  const before = await page.evaluate(() => Array.from(window.__UNIVER_UPGRADE_WORD__!.collaboration.encodeSnapshot()))
  const zoom = page.getByRole('button', { name: '缩放', exact: true })
  await zoom.click()
  await page.getByText('80%', { exact: true }).click()
  await expect(page.getByRole('textbox', { name: '缩放', exact: true })).toHaveValue('80%')
  await page.getByRole('button', { name: '全屏', exact: true }).click()
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true)
  await page.evaluate(() => document.exitFullscreen())
  expect(await page.evaluate(() => Array.from(window.__UNIVER_UPGRADE_WORD__!.collaboration.encodeSnapshot()))).toEqual(before)
})

test('Sheets formula panel hides iterative calculation while ordinary formulas work', async ({ page }) => {
  await page.goto(`/collaborative-sheet/upgrade-sheet-${randomUUID()}`)
  await page.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
  await page.getByRole('tab', { name: '公式', exact: true }).click()
  await expect(page.locator('[data-u-command="sheets-formula-ui.operation.calculation-options"]')).toHaveCount(0)
  await expect(page.getByText('计算选项', { exact: true })).toHaveCount(0)
  await page.evaluate(() => {
    window.__COLLABORATIVE_SHEET_E2E__!.setCellValue('budget-sheet', 10, 0, '=SUM(1,2)')
  })
  await expect.poll(() => page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue('budget-sheet', 10, 0))).toBe(3)
})

test('1.2.0 native formula fixes calculate on both peers and survive reload', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `upgrade-formulas-${randomUUID()}`
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  const open = async (page: Page) => {
    await page.goto(`/collaborative-sheet/${room}`)
    await page.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
  }
  try {
    await open(a); await open(b)
    const sheet = await a.evaluate(() => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      const id = d.insertSheet('原生公式回归')
      for (const [row, value] of ['a', 'A', 'b'].entries()) d.setCellValue(id, row, 0, value)
      for (const [column, formula] of [
        '=ISBLANK(Z100)', '=AVERAGE(ABS({-1,2}))', '=PROPER("éCOLE 中文")', '=UNIQUE(A1:A3)',
      ].entries()) d.setCellValue(id, 0, column + 2, formula)
      return id
    })
    const values = (page: Page) => page.evaluate(sheet => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      return [d.getCellValue(sheet, 0, 2), d.getCellValue(sheet, 0, 3), d.getCellValue(sheet, 0, 4),
        d.getCellValue(sheet, 0, 5), d.getCellValue(sheet, 1, 5), d.getCellValue(sheet, 2, 5)]
    }, sheet)
    // Univer's raw cell value represents TRUE as numeric 1 (type BOOLEAN),
    // rather than the JavaScript boolean used by the formula evaluator.
    for (const page of [a, b]) await expect.poll(() => values(page)).toEqual([1, 1.5, 'École 中文', 'a', 'b', null])
    await open(b)
    await expect.poll(() => values(b)).toEqual([1, 1.5, 'École 中文', 'a', 'b', null])
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})
