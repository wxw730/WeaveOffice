import { randomUUID } from 'node:crypto'
import { cleanupDatabaseTestUsers } from '../scripts/test-database-fixtures.js'
import { loadEnvFile } from 'node:process'
import { readFile } from 'node:fs/promises'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { clickDetailExport, openDetailVersions } from './helpers/detail-actions'
import { createMySqlDatabase, readDatabaseConfig } from '@weaveoffice/database'
import { createS3ObjectStorage, readOptionalObjectStorageConfig } from '@weaveoffice/object-storage'
import { importXlsxWorkbook } from '@weaveoffice/spreadsheet-import'
import { createDocxImporter } from '@weaveoffice/document-import'
import JSZip from 'jszip'
import { DOCX_MIME_TYPE, XLSX_MIME_TYPE } from '@weaveoffice/shared'
import { createXlsFixture } from '../packages/spreadsheet-import/test/xls-fixture'

test.skip(process.env.WEAVE_AUTH_E2E !== 'true', 'Run with playwright.detail-regression.config.ts and WEAVE_AUTH_E2E=true')

for (const type of ['spreadsheet', 'document'] as const) {
  test(`conversion service ${type}: import images into S3, edit, peers, refresh and confirmed export`, async ({ browser, baseURL }) => {
    loadEnvFile('.env')
    const suffix = randomUUID().slice(0, 8)
    const ids = [`conversion-owner-${suffix}`, `conversion-peer-${suffix}`]
    const contexts = await Promise.all(ids.map(() => browser.newContext({ baseURL })))
    const [owner, peer] = contexts as [BrowserContext, BrowserContext]
    const [a, b] = await Promise.all(contexts.map(context => context.newPage())) as [Page, Page]
    const errors: string[] = []
    for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
    try {
      await register(owner, ids[0]!); await register(peer, ids[1]!)
      const name = type === 'spreadsheet' ? '09-详情页回归-样式公式图片.xlsx' : '09-详情页回归-高亮表格页眉图片.docx'
      const bytes = await readFile(new URL(`../${type === 'spreadsheet' ? 'excel' : 'word'}-demo/${name}`, import.meta.url))
      const imported = await owner.request.post(`/api/v1/imports/${type === 'spreadsheet' ? 'xlsx' : 'docx'}?fileName=${encodeURIComponent(name)}`, {
        data: bytes, headers: { 'content-type': type === 'spreadsheet' ? XLSX_MIME_TYPE : DOCX_MIME_TYPE },
      })
      expect(imported.status()).toBe(201)
      const id = (await imported.json() as { document: { id: string } }).document.id
      expect((await owner.request.post(`/api/v1/documents/${id}/members`, { data: { userId: ids[1], role: 'editor' } })).status()).toBe(201)
      for (const page of [a, b]) { await page.goto(`/${type === 'spreadsheet' ? 'collaborative-sheet' : 'collaborative-document'}/${id}`); await loaded(page, type) }
      const marker = `confirmed-conversion-${suffix}`
      if (type === 'spreadsheet') {
        await a.evaluate(marker => { const d = window.__COLLABORATIVE_SHEET_E2E__!; d.setCellValue(d.getSheetIds()[0]!, 9, 0, marker) }, marker)
        const value = () => b.evaluate(() => { const d = window.__COLLABORATIVE_SHEET_E2E__!; return d.getCellValue(d.getSheetIds()[0]!, 9, 0) })
        await expect.poll(value).toBe(marker)
      } else {
        await a.evaluate(marker => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText(marker), marker)
        await expect.poll(async () => String(await text(b, type))).toContain(marker)
      }
      for (const page of [a, b]) { await page.reload(); await loaded(page, type) }
      // Binary export resolves images through the actual API/file authorization path.
      const downloadPromise = a.waitForEvent('download')
      await clickDetailExport(a, type)
      const download = await downloadPromise
      const exported = await readFile((await download.path())!)
      const zip = await JSZip.loadAsync(exported)
      expect(Object.keys(zip.files).filter(path => /^(xl|word)\/media\/[^/]+$/u.test(path)).length).toBeGreaterThan(0)
      if (type === 'spreadsheet') {
        const result = await importXlsxWorkbook(exported, { fileName: 'verified.xlsx' })
        expect(result.imageFiles.length).toBeGreaterThan(0)
        expect(result.workbook.sheets[result.workbook.sheetOrder[0]!]!.cellData?.[9]?.[0]?.v).toBe(marker)
      } else {
        const result = await createDocxImporter().importDocx(exported, { fileName: 'verified.docx' })
        expect(result.imageFiles.length).toBeGreaterThan(0)
        expect(result.document.body?.dataStream).toContain(marker)
        expect(Object.keys(result.document.headers ?? {}).length).toBeGreaterThan(0)
      }
      // The standalone page reads an actual archived version (including S3
      // image references), without opening another live collaboration session.
      await a.getByRole('button', { name: '保存', exact: true }).click()
      await expect(a.locator('.el-message--success')).toContainText('当前内容已保存为新版本')
      const versionsResponse = await owner.request.get(`/api/v1/documents/${id}/versions`)
      expect(versionsResponse.status()).toBe(200)
      const archivedVersion = (await versionsResponse.json() as { versions: Array<{ id: string }> }).versions[0]!
      const standalone = await owner.newPage()
      const previewSockets: string[] = [], imageStatuses: number[] = []
      standalone.on('pageerror', error => errors.push(error.message))
      standalone.on('websocket', socket => {
        if (new URL(socket.url()).pathname.startsWith('/collaboration/')) previewSockets.push(socket.url())
      })
      standalone.on('response', response => {
        if (response.url().includes(`/api/v1/documents/${id}/files/`)) imageStatuses.push(response.status())
      })
      await standalone.goto(`/document-preview/${id}/versions/${archivedVersion.id}`)
      await standalone.waitForFunction(type => type === 'spreadsheet'
        ? !!window.__SPREADSHEET_VERSION_PREVIEW_E2E__ : !!window.__DOCUMENT_VERSION_PREVIEW_E2E__, type)
      await expect(standalone.locator('.version-viewer canvas:visible').first()).toBeVisible()
      await expect.poll(() => standalone.evaluate(type => {
        if (type === 'document') return window.__DOCUMENT_VERSION_PREVIEW_E2E__!.getDataStream()
        const d = window.__SPREADSHEET_VERSION_PREVIEW_E2E__!
        return d.getCellValue(d.getSheetIds()[0]!, 9, 0)
      }, type)).toContain(marker)
      await expect.poll(() => imageStatuses.length).toBeGreaterThan(0)
      expect(imageStatuses.every(status => status === 200)).toBe(true)
      expect(previewSockets).toEqual([])
      await standalone.reload()
      await standalone.waitForFunction(type => type === 'spreadsheet'
        ? !!window.__SPREADSHEET_VERSION_PREVIEW_E2E__ : !!window.__DOCUMENT_VERSION_PREVIEW_E2E__, type)
      expect(previewSockets).toEqual([])
      await standalone.close()
      expect(errors).toEqual([])
    } finally {
      try { for (const context of contexts) await context.close().catch(() => undefined) }
      finally { await cleanup(ids) }
    }
  })
}

test('legacy XLS: list upload, original S3 file, formula calculation, peers, refresh and XLSX export', async ({ browser, baseURL }) => {
  loadEnvFile('.env')
  const suffix = randomUUID().slice(0, 8)
  const ids = [`xls-owner-${suffix}`, `xls-peer-${suffix}`]
  const owner = await browser.newContext({ baseURL })
  const peer = await browser.newContext({ baseURL })
  const errors: string[] = []
  try {
    await register(owner, ids[0]!); await register(peer, ids[1]!)
    const home = await owner.newPage()
    home.on('pageerror', error => errors.push(error.message))
    await home.goto('/')
    await expect(home.getByRole('button', { name: '导入 Excel', exact: true })).toBeVisible()
    const responsePromise = home.waitForResponse(response => response.url().includes('/api/v1/imports/xls?'))
    const windowPromise = owner.waitForEvent('page')
    const bytes = createXlsFixture(true)
    await home.locator('input[type=file][accept*=".xlsx"]').setInputFiles({ name: `旧版协同-${suffix}.XLS`, mimeType: 'application/octet-stream', buffer: bytes })
    const response = await responsePromise
    expect(response.status()).toBe(201)
    const result = await response.json() as { document: { id: string; collaborationKey: string }; import: { warnings: string[] } }
    expect(result.import.warnings[0]).toContain('旧版 XLS')
    const detail = await windowPromise
    detail.on('pageerror', error => errors.push(error.message))
    await expect(detail).toHaveURL(new RegExp(`/collaborative-sheet/${result.document.collaborationKey}$`))
    await loaded(detail, 'spreadsheet')
    await expect(home).toHaveURL(/\/$/u)
    expect((await owner.request.post(`/api/v1/documents/${result.document.id}/members`, { data: { userId: ids[1], role: 'editor' } })).status()).toBe(201)
    const other = await peer.newPage()
    other.on('pageerror', error => errors.push(error.message))
    await other.goto(`/collaborative-sheet/${result.document.collaborationKey}`)
    await loaded(other, 'spreadsheet')
    for (const page of [detail, other]) {
      expect(await page.evaluate(() => { const d = window.__COLLABORATIVE_SHEET_E2E__!; return d.getCellValue(d.getSheetIds()[0]!, 1, 0) })).toBe('00123')
      await expect.poll(() => page.evaluate(() => { const d = window.__COLLABORATIVE_SHEET_E2E__!; return d.getCellValue(d.getSheetIds()[0]!, 1, 3) })).toBe('27.00')
    }
    await detail.evaluate(() => { const d = window.__COLLABORATIVE_SHEET_E2E__!; d.setCellValue(d.getSheetIds()[0]!, 1, 1, 10) })
    await expect.poll(() => other.evaluate(() => { const d = window.__COLLABORATIVE_SHEET_E2E__!; return d.getCellValue(d.getSheetIds()[0]!, 1, 3) })).toBe('30.00')
    await detail.reload(); await loaded(detail, 'spreadsheet')
    await expect.poll(() => detail.evaluate(() => { const d = window.__COLLABORATIVE_SHEET_E2E__!; return d.getCellValue(d.getSheetIds()[0]!, 1, 3) })).toBe('30.00')
    const downloadPromise = detail.waitForEvent('download')
    await clickDetailExport(detail, 'spreadsheet')
    const download = await downloadPromise
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/u)
    const exported = await importXlsxWorkbook(await readFile((await download.path())!), { fileName: 'exported.xlsx' })
    expect(exported.workbook.dateSystem).toBe('date1904')
    const sheet = exported.workbook.sheets[exported.workbook.sheetOrder[0]!]!
    expect(sheet.cellData?.[1]?.[0]?.v).toBe('00123')
    expect(sheet.cellData?.[1]?.[1]?.v).toBe(10)
    expect(sheet.cellData?.[1]?.[3]?.f).toBe('=$B$2*$C$2')
    const database = createMySqlDatabase(readDatabaseConfig())
    const storage = createS3ObjectStorage(readOptionalObjectStorageConfig()!)
    try {
      const files = await database.queryRows<{ object_key: string; original_name: string; content_type: string }>('select object_key, original_name, content_type from uploaded_files where document_id = ? and purpose = ?', [result.document.id, 'import'])
      expect(files).toHaveLength(1)
      expect(files[0]!.content_type).toBe('application/vnd.ms-excel')
      expect(files[0]!.original_name).toBe(`旧版协同-${suffix}.XLS`)
      expect(Buffer.from((await storage.getObject(files[0]!.object_key)).body).equals(Buffer.from(bytes))).toBe(true)
    } finally { await storage.close(); await database.close() }
    expect(errors).toEqual([])
  } finally {
    await owner.close(); await peer.close()
    await cleanup(ids)
  }
})

async function register(context: BrowserContext, userId: string): Promise<void> {
  const response = await context.request.post('/api/v1/auth/register', { data: {
    userId, userName: `详情验收-${userId}`, password: 'detail-regression-password',
  } })
  expect(response.status()).toBe(201)
}

async function loaded(page: Page, type: 'spreadsheet' | 'document'): Promise<void> {
  await page.waitForFunction(type => type === 'spreadsheet'
    ? !!window.__COLLABORATIVE_SHEET_E2E__ : !!window.__COLLABORATIVE_DOCUMENT_E2E__, type)
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute('data-status', 'connected')
}

async function text(page: Page, type: 'spreadsheet' | 'document'): Promise<unknown> {
  return page.evaluate(type => {
    if (type === 'document') return window.__COLLABORATIVE_DOCUMENT_E2E__?.getDataStream()
    const d = window.__COLLABORATIVE_SHEET_E2E__
    if (!d) return undefined
    return d.getCellValue(d.getSheetIds()[0]!, 0, 0)
  }, type)
}

async function cleanup(userIds: string[]): Promise<void> {
  const database = createMySqlDatabase(readDatabaseConfig())
  const config = readOptionalObjectStorageConfig()
  const storage = config ? createS3ObjectStorage(config) : undefined
  try {
    for (const userId of userIds) {
      // Only the exact generated test owners are eligible for cleanup.
      const keys = await database.queryRows<{ object_key: string }>('select object_key from uploaded_files where owner_id = ?', [userId])
      const snapshotKeys = await database.queryRows<{ object_key: string }>(
        'select s.object_key from yjs_document_snapshots s join documents d on d.id = s.document_id where d.owner_id = ?', [userId])
      for (const item of [...keys, ...snapshotKeys]) await storage?.deleteObject(item.object_key)
      await cleanupDatabaseTestUsers(database, [userId])
    }
  } finally { await storage?.close(); await database.close() }
}

test('real detail stack floating images: editor geometry replay to viewer, fixed image sizes and readonly UI', async ({ browser, baseURL }) => {
  loadEnvFile('.env')
  const suffix = randomUUID().slice(0, 8)
  const ids = ['owner', 'editor', 'viewer'].map(role => `drawing-${role}-${suffix}`)
  const contexts = await Promise.all(ids.map(() => browser.newContext({ baseURL, viewport: { width: 1440, height: 960 } })))
  const [owner, editor, viewer] = contexts as [BrowserContext, BrowserContext, BrowserContext]
  const pages = await Promise.all(contexts.map(context => context.newPage()))
  const [a, b, c] = pages as [Page, Page, Page]
  const errors: string[] = []
  for (const page of pages) page.on('pageerror', error => errors.push(error.message))
  try {
    for (const [index, context] of contexts.entries()) await register(context, ids[index]!)
    const created = await owner.request.post('/api/v1/documents', { data: { title: `图片行列回归-${suffix}`, type: 'spreadsheet' } })
    expect(created.status()).toBe(201)
    const id = (await created.json() as { document: { id: string } }).document.id
    for (const [index, role] of [[1, 'editor'], [2, 'viewer']] as const) {
      expect((await owner.request.post(`/api/v1/documents/${id}/members`, { data: { userId: ids[index], role } })).status()).toBe(201)
    }
    for (const page of pages) { await page.goto(`/collaborative-sheet/${id}`); await loaded(page, 'spreadsheet') }
    const sheetId = await b.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getSheetIds()[0]!)
    const drawingId = await b.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.insertFloatingImage(sheetId, 3, 3, 240, 120), sheetId)
    const sizes = (page: Page) => page.evaluate(({ sheetId, drawingId }) => {
      const layout = window.__COLLABORATIVE_SHEET_E2E__!.getFloatingImageLayout(sheetId, drawingId)
      return layout && { width: layout.model.width, height: layout.model.height,
        renderedWidth: layout.rendered?.width, renderedHeight: layout.rendered?.height }
    }, { sheetId, drawingId })
    const fixed = { width: 240, height: 120, renderedWidth: 240, renderedHeight: 120 }
    const noPermissionError = async () => {
      await expect(c.getByText('该范围已被保护，目前无编辑权限。如需编辑，请联系创建者。', { exact: true })).toHaveCount(0)
    }
    for (const page of pages) await expect.poll(() => sizes(page)).toEqual(fixed)
    await noPermissionError()
    await b.evaluate(({ sheetId, drawingId }) => window.__COLLABORATIVE_SHEET_E2E__!.moveFloatingImage(sheetId, drawingId, 5, 5), { sheetId, drawingId })
    const geometry = (page: Page) => page.evaluate(({ sheetId, drawingId }) => window.__COLLABORATIVE_SHEET_E2E__!.getFloatingImageLayout(sheetId, drawingId)?.model, { sheetId, drawingId })
    await expect.poll(() => geometry(c)).toEqual(await geometry(b))
    await noPermissionError()
    await b.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.setRowHeight(sheetId, 0, 80, 12); d.setColumnWidth(sheetId, 0, 120, 12)
    }, sheetId)
    for (const page of pages) {
      await expect.poll(() => sizes(page)).toEqual(fixed)
      await expect.poll(() => page.evaluate(sheetId => {
        const d = window.__COLLABORATIVE_SHEET_E2E__!; return [d.getRowHeight(sheetId, 6), d.getColumnWidth(sheetId, 6)]
      }, sheetId)).toEqual([80, 120])
    }
    await noPermissionError()
    await c.reload(); await loaded(c, 'spreadsheet')
    await expect.poll(() => sizes(c)).toEqual(fixed)
    await noPermissionError()
    await b.evaluate(({ sheetId, drawingId }) => window.__COLLABORATIVE_SHEET_E2E__!.removeFloatingImage(sheetId, drawingId), { sheetId, drawingId })
    await expect.poll(() => c.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getFloatingImages(sheetId), sheetId)).toEqual([])
    await noPermissionError()
    // Production readonly event guards must still prevent user cell editing.
    await c.locator('.standalone-spreadsheet canvas[id^="univer-sheet-main-canvas_"]').click({ position: { x: 100, y: 45 } })
    await c.keyboard.insertText('viewer-write'); await c.keyboard.press('Enter')
    for (const page of pages) expect(await page.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue(sheetId, 0, 0), sheetId)).toBeNull()
    expect(errors).toEqual([])
  } finally {
    try { for (const context of contexts) await context.close().catch(() => undefined) }
    finally { await cleanup(ids) }
  }
})

for (const type of ['spreadsheet', 'document'] as const) {
  test(`real detail stack ${type}: keyboard editing, peers, save, preview, restore, delete and file download`, async ({ browser, baseURL }) => {
    loadEnvFile('.env')
    const suffix = randomUUID().slice(0, 8)
    const ids = ['owner', 'editor', 'viewer'].map(role => `detail-${role}-${suffix}`)
    const contexts = await Promise.all(ids.map(() => browser.newContext({ baseURL })))
    const [owner, editor, viewer] = contexts as [BrowserContext, BrowserContext, BrowserContext]
    const pages = await Promise.all(contexts.map(context => context.newPage()))
    const [a, b, c] = pages as [Page, Page, Page]
    const errors: string[] = []
    for (const page of pages) page.on('pageerror', error => errors.push(error.message))
    try {
      for (const [index, context] of contexts.entries()) await register(context, ids[index]!)
      const created = await owner.request.post('/api/v1/documents', { data: { title: `详情专项-${type}`, type } })
      expect(created.status()).toBe(201)
      const id = (await created.json() as { document: { id: string } }).document.id
      for (const [index, role] of [[1, 'editor'], [2, 'viewer']] as const) {
        expect((await owner.request.post(`/api/v1/documents/${id}/members`, { data: { userId: ids[index], role } })).status()).toBe(201)
      }
      const url = `/collaborative-${type === 'spreadsheet' ? 'sheet' : 'document'}/${id}`
      await a.goto(url); await loaded(a, type)
      await b.goto(url); await loaded(b, type)
      await c.goto(url); await loaded(c, type)
      if (type === 'document') {
        await a.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.setSelection(0, 0))
        await a.locator('[contenteditable="true"][data-u-comp="editor"]').focus()
        await a.keyboard.insertText('版本A中文')
      } else {
        await a.locator('.standalone-spreadsheet canvas[id^="univer-sheet-main-canvas_"]').click({ position: { x: 100, y: 45 } })
        await a.keyboard.insertText('版本A中文')
        await a.keyboard.press('Enter')
      }
      const expected = type === 'document' ? '版本A中文\r\n' : '版本A中文'
      await expect.poll(() => text(a, type)).toBe(expected)
      await expect.poll(() => text(b, type)).toBe(expected)
      await expect.soft.poll(() => text(c, type), { timeout: 8000, message: 'viewer receives live owner edits' }).toBe(expected)
      const viewerLive = await text(c, type)
      await c.reload(); await loaded(c, type)
      await expect.poll(() => text(c, type)).toBe(expected)
      let stopRule: string | undefined
      const conditionalRules = (page: Page) => page.evaluate(() => {
        const d = window.__COLLABORATIVE_SHEET_E2E__!
        return d.getConditionalFormattingRules(d.getSheetIds()[0]!)
      })
      if (type === 'spreadsheet') {
        stopRule = await a.evaluate(() => {
          const d = window.__COLLABORATIVE_SHEET_E2E__!
          return d.setNumberConditionalFormatting(d.getSheetIds()[0]!, 0, 0, 1, 1, 0)
        })
        // Exercise the real detail-page Data entry, not a fixture-only panel.
        await a.getByRole('tab', { name: '数据', exact: true }).click()
        await a.locator('[data-u-command="sheet.operation.open.conditional.formatting.panel"]:visible').click()
        await a.getByText('管理条件格式', { exact: true }).click()
        await a.getByText('大于0', { exact: true }).click()
        await a.getByText('如果为真则停止', { exact: true }).click()
        await expect(a.getByRole('checkbox', { name: '如果为真则停止' })).toBeChecked()
        await a.getByRole('button', { name: '确认', exact: true }).click()
        for (const page of pages) await expect.poll(() => conditionalRules(page)).toMatchObject([{ cfId: stopRule, stopIfTrue: true }])
        await c.reload(); await loaded(c, type)
        await expect.poll(() => conditionalRules(c)).toMatchObject([{ cfId: stopRule, stopIfTrue: true }])
      }
      await test.info().attach('viewer-live-versus-refresh', { body: JSON.stringify({ type, expected, live: viewerLive, afterRefresh: await text(c, type) }), contentType: 'application/json' })
      await expect(c.getByRole('button', { name: '保存', exact: true })).toHaveCount(0)
      await b.getByRole('button', { name: '保存', exact: true }).click()
      await expect(b.locator('.el-message--success')).toContainText('当前内容已保存为新版本')
      await a.keyboard.press('ControlOrMeta+s')
      await expect(a.locator('.el-message--success')).toContainText('当前内容已保存为新版本')
      for (const page of [b, c]) {
        await openDetailVersions(page, type)
        const drawer = page.getByRole('dialog', { name: '文档版本', exact: true })
        await expect(drawer.locator('.el-timeline-item')).toHaveCount(2)
        await expect(drawer.getByRole('button', { name: '删除', exact: true })).toHaveCount(0)
        await expect(drawer.getByRole('button', { name: '切换到此版本' })).toHaveCount(0)
        await drawer.getByRole('button', { name: '查看', exact: true }).first().click()
        const preview = page.locator('.document-version-preview')
        const canvas = preview.locator(type === 'spreadsheet' ? 'canvas[id^="univer-sheet-main-canvas_"]' : 'canvas#univer-doc-main-canvas').first()
        await expect(canvas).toBeVisible()
        await canvas.click({ position: type === 'document' ? { x: 600, y: 160 } : { x: 100, y: 45 } })
        await page.keyboard.insertText('不允许写入')
        const confirm = page.getByRole('button', { name: /^(确定|确认|关闭)$/ }).last()
        if (await confirm.isVisible()) await confirm.click()
        await preview.locator('.el-dialog__headerbtn').click()
        await drawer.locator('.el-drawer__close-btn').click()
        expect(await text(page, type)).toBe(expected)
      }
      if (type === 'document') await b.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('修改B'))
      else await b.evaluate(() => {
        const d = window.__COLLABORATIVE_SHEET_E2E__!; d.setCellValue(d.getSheetIds()[0]!, 0, 0, '修改B')
      })
      if (stopRule) {
        await b.evaluate(cfId => {
          const d = window.__COLLABORATIVE_SHEET_E2E__!
          d.deleteConditionalFormatting(d.getSheetIds()[0]!, cfId)
        }, stopRule)
        await expect.poll(() => conditionalRules(c)).toEqual([])
      }
      await expect.poll(async () => String(await text(a, type))).toContain('修改B')
      const versionsResponse = await owner.request.get(`/api/v1/documents/${id}/versions`)
      expect(versionsResponse.status()).toBe(200)
      const versionId = (await versionsResponse.json() as { versions: Array<{ id: string }> }).versions[0]!.id
      const previewHome = await viewer.newPage()
      previewHome.on('pageerror', error => errors.push(error.message))
      await previewHome.goto('/')
      await previewHome.getByRole('menuitem', { name: '我参与的', exact: true }).click()
      const documentRow = previewHome.getByTestId('document-list').locator('.document-card').filter({
        has: previewHome.locator(`[data-document-id="${id}"]`),
      })
      await documentRow.getByRole('button', { name: '预览版本', exact: true }).click()
      const picker = previewHome.getByRole('dialog', { name: `预览版本 · 详情专项-${type}`, exact: true })
      const chosenVersion = picker.getByRole('link', { name: '预览', exact: true }).first()
      await expect(chosenVersion).toHaveAttribute('href', `/document-preview/${id}/versions/${versionId}`)
      const [standalone] = await Promise.all([previewHome.waitForEvent('popup'), chosenVersion.click()])
      const previewSockets: string[] = []
      standalone.on('pageerror', error => errors.push(error.message))
      standalone.on('websocket', socket => {
        if (new URL(socket.url()).pathname.startsWith('/collaboration/')) previewSockets.push(socket.url())
      })
      await standalone.waitForFunction(type => type === 'spreadsheet'
        ? !!window.__SPREADSHEET_VERSION_PREVIEW_E2E__ : !!window.__DOCUMENT_VERSION_PREVIEW_E2E__, type)
      const archivedText = () => standalone.evaluate(type => {
        if (type === 'document') return window.__DOCUMENT_VERSION_PREVIEW_E2E__!.getDataStream()
        const d = window.__SPREADSHEET_VERSION_PREVIEW_E2E__!
        return d.getCellValue(d.getSheetIds()[0]!, 0, 0)
      }, type)
      // The live room now contains B, but this page must keep the saved A.
      await expect.poll(archivedText).toBe(expected)
      expect(previewSockets).toEqual([])
      await standalone.close()
      await expect(previewHome).toHaveURL(/\/$/u)
      await previewHome.close()
      await openDetailVersions(a, type)
      await a.getByRole('dialog', { name: '文档版本', exact: true }).getByRole('button', { name: '切换到此版本' }).first().click()
      await a.getByRole('dialog', { name: '切换文档版本' }).getByRole('button', { name: '确定切换' }).click()
      for (const page of pages) {
        await loaded(page, type)
        await expect.poll(() => text(page, type)).toBe(expected)
        if (stopRule) await expect.poll(() => conditionalRules(page)).toMatchObject([{ cfId: stopRule, stopIfTrue: true }])
      }
      const downloadPromise = a.waitForEvent('download')
      await clickDetailExport(a, type)
      const download = await downloadPromise
      const downloadPath = await download.path()
      expect(downloadPath).toBeTruthy()
      const bytes = new Uint8Array(await readFile(downloadPath!))
      if (type === 'document') {
        const result = await createDocxImporter().importDocx(bytes, { fileName: download.suggestedFilename() })
        expect(result.document.body?.dataStream).toBe(expected)
      } else {
        const result = await importXlsxWorkbook(bytes, { fileName: download.suggestedFilename() })
        expect(result.workbook.sheets[result.workbook.sheetOrder[0]!]!.cellData?.[0]?.[0]?.v).toBe(expected)
      }
      await openDetailVersions(a, type)
      const drawer = a.getByRole('dialog', { name: '文档版本', exact: true })
      await drawer.getByRole('button', { name: '删除', exact: true }).first().click()
      await a.getByRole('dialog', { name: '删除文档版本' }).getByRole('button', { name: '确定删除' }).click()
      await expect(drawer.locator('.el-timeline-item')).toHaveCount(1)
      expect(errors).toEqual([])
    } finally {
      try { for (const context of contexts) await context.close().catch(() => undefined) }
      finally { await cleanup(ids) }
    }
  })
}
