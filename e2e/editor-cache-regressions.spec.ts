import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import type { FUniver } from '@univerjs/core/facade'
import type { IStyleData } from '@univerjs/core'
import type { WebsocketCollaborationSession } from '../apps/web/src/features/collaborative-sheet/collaboration/websocket-collaboration-session'
import type { StandaloneSpreadsheetSession } from '../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet'

declare global {
  interface Window {
    __AUD_CF_TEST__?: {
      api: FUniver
      collaboration: WebsocketCollaborationSession
      session: StandaloneSpreadsheetSession
      mutations: string[]
      background(): string | undefined
      conditionalStyle(row?: number, column?: number): IStyleData | undefined
    }
  }
}

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+3MxZ5wAAAABJRU5ErkJggg=='

test('image service bounds cache, cleans failed entries and releases only consumed previews', async ({ page }) => {
  let failedOnce = false
  await page.route('**/api/v1/documents/cache-test/files?*', route => route.fulfill({
    status: 201, contentType: 'application/json',
    body: JSON.stringify({ file: { id: '12345678-1234-4123-8123-123456789abc', originalName: 'image.png', contentType: 'image/png' } }),
  }))
  await page.route('**/api/v1/documents/cache-test/files/*', route => {
    if (!failedOnce) {
      failedOnce = true
      return route.fulfill({ status: 503, body: 'temporarily unavailable' })
    }
    return route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') })
  })
  await page.goto('/collaborative-sheet/demo')
  const result = await page.evaluate(async (pngData) => {
    const servicePath = '/src/features/documents/document-image-service.ts'
    const pastePath = '/src/features/collaborative-document/services/register-document-image-paste.ts'
    const { DocumentImageIoService } = await import(servicePath) as typeof import('../apps/web/src/features/documents/document-image-service.js')
    const { registerDocumentImagePasteUpload } = await import(pastePath) as typeof import('../apps/web/src/features/collaborative-document/services/register-document-image-paste.js')
    const service = new DocumentImageIoService({ collaborationKey: 'cache-test' }, {
      maxImageEntries: 2, maxDecodedBytes: 100, maxPreviewEntries: 2, maxPreviewBytes: 1024,
    })
    const originalRevoke = URL.revokeObjectURL
    const revoked: string[] = []
    URL.revokeObjectURL = url => { revoked.push(url); originalRevoke.call(URL, url) }
    const uuid = 'UUID' as Parameters<typeof service.getImageSourceCache>[1]
    const legacy = 'BASE64' as typeof uuid
    const file = new File([Uint8Array.from(atob(pngData), value => value.charCodeAt(0))], 'image.png', { type: 'image/png' })
    try {
      const upload = (await service.saveImage(file))!
      const initiallyRevoked = revoked.includes(upload.base64Cache)
      const preview = new Image()
      const loaded = new Promise<void>((resolve, reject) => {
        preview.onload = () => resolve()
        preview.onerror = () => reject(new Error('Preview was revoked before decoding.'))
      })
      preview.src = upload.base64Cache
      await loaded
      service.addImageSourceCache('preview', uuid, preview)
      const previewReleased = revoked.includes(upload.base64Cache)
      const previewStillUsable = service.getImageSourceCache('preview', uuid)?.naturalWidth === 1
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const drawing = canvas.getContext('2d')!
      drawing.drawImage(preview, 0, 0)
      const previewDrawable = drawing.getImageData(0, 0, 1, 1).data[3]! > 0
      const failed = service.getImageSourceCache(upload.source, legacy)!
      await new Promise<void>(resolve => failed.addEventListener('error', () => resolve(), { once: true }))
      const retry = service.getImageSourceCache(upload.source, uuid)!
      await new Promise<void>((resolve, reject) => {
        retry.addEventListener('load', () => resolve(), { once: true })
        retry.addEventListener('error', () => reject(new Error('Retry failed.')), { once: true })
      })
      const retried = retry !== failed && retry.naturalWidth === 1 && !retry.src.startsWith('weaveoffice-file:')
      service.getImageSourceCache('preview', uuid) // refresh LRU
      service.addImageSourceCache('third', uuid, preview)
      const oldestEvicted = service.getImageSourceCache(upload.source, uuid) !== retry
      // Paste uses the stable file marker, so it can release its unused preview immediately.
      let paste: (() => Promise<{ source: string } | null | undefined>) | undefined
      const pasteRegistration = registerDocumentImagePasteUpload({ addClipboardHook(hook) {
        paste = async () => hook.onBeforePasteImage?.(file)
        return { dispose() {} }
      } }, service)
      const pasted = await paste!()
      pasteRegistration.dispose()
      const pasteReleased = revoked.length >= 2 && pasted?.source === upload.source
      const pending = (await service.saveImage(file))!
      service.dispose()
      service.dispose()
      return { initiallyRevoked, previewReleased, previewStillUsable, previewDrawable, retried, oldestEvicted, pasteReleased,
        disposedPreview: revoked.includes(pending.base64Cache), cacheCleared: service.getImageSourceCache('preview', uuid) === null,
        uniqueRevocations: new Set(revoked).size === revoked.length }
    } finally { service.dispose(); URL.revokeObjectURL = originalRevoke }
  }, png)
  expect(result).toEqual({ initiallyRevoked: false, previewReleased: true, previewStillUsable: true, previewDrawable: true, retried: true,
    oldestEvicted: true, pasteReleased: true, disposedPreview: true, cacheCleared: true, uniqueRevocations: true })
})

async function mountConditionalFormatting(page: Page, room: string, userId: string, readOnly = false): Promise<void> {
  await page.goto('/login')
  await page.evaluate(async ({ room, userId, readOnly }) => {
    const dataPath = '/src/features/collaborative-sheet/data/blank-workbook.ts'
    const connectionPath = '/src/features/collaborative-sheet/collaboration/websocket-collaboration-session.ts'
    const editorPath = '/src/features/collaborative-sheet/services/create-standalone-spreadsheet.ts'
    const facadePath = '/node_modules/.vite/deps/@univerjs_core_facade.js'
    const corePath = '/node_modules/.vite/deps/@univerjs_core.js'
    const cfPath = '/node_modules/.vite/deps/@univerjs_sheets-conditional-formatting.js'
    const data = await import(dataPath) as typeof import('../apps/web/src/features/collaborative-sheet/data/blank-workbook')
    const connection = await import(connectionPath) as typeof import('../apps/web/src/features/collaborative-sheet/collaboration/websocket-collaboration-session')
    const editor = await import(editorPath) as typeof import('../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet')
    const facade = await import(facadePath) as typeof import('@univerjs/core/facade')
    const core = await import(corePath) as typeof import('@univerjs/core')
    const cf = await import(cfPath) as typeof import('@univerjs/sheets-conditional-formatting')
    await import('/src/features/collaborative-sheet/styles/univer.css')
    const collaboration = await connection.createWebsocketCollaborationSession({ documentId: room,
      initialWorkbookData: data.createBlankWorkbook(room), user: { id: userId, name: userId } })
    const host = document.createElement('div')
    host.style.position = 'fixed'; host.style.inset = '0'
    document.body.replaceChildren(host)
    let captured: FUniver | undefined
    const newAPI = facade.FUniver.newAPI
    facade.FUniver.newAPI = wrapped => { captured = newAPI(wrapped); return captured }
    let session: StandaloneSpreadsheetSession
    try {
      session = await editor.createStandaloneSpreadsheet(host, collaboration.workbook.toWorkbookData(), {
        collaborativeWorkbook: collaboration.workbook, collaborationAwareness: collaboration.awareness,
        user: { id: userId, name: userId },
        readOnly,
      })
    } finally { facade.FUniver.newAPI = newAPI }
    if (!captured) throw new Error('Could not capture native Facade.')
    const api = captured
    const workbook = api.getActiveWorkbook()!
    const worksheet = workbook.getActiveSheet()!
    const commands = worksheet.getInject().get(core.ICommandService)
    const conditional = worksheet.getInject().get(cf.ConditionalFormattingService)
    const mutations: string[] = []
    const listener = commands.onCommandExecuted(command => {
      if (/^sheet\.mutation\.(set|add|delete)-conditional-rule$/u.test(command.id)) mutations.push(command.id)
    })
    window.__AUD_CF_TEST__ = { api, collaboration, session, mutations,
      conditionalStyle: (row = 0, column = 0) => conditional.composeStyle(workbook.getId(), worksheet.getSheetId(), row, column)?.style,
      background: () => {
        const background = conditional.composeStyle(workbook.getId(), worksheet.getSheetId(), 0, 0)?.style?.bg?.rgb
        if (!background) return undefined
        const swatch = document.createElement('span')
        swatch.style.backgroundColor = background
        return swatch.style.backgroundColor
      } }
    window.addEventListener('pagehide', () => { listener.dispose(); session.dispose(); collaboration.destroy() }, { once: true })
  }, { room, userId, readOnly })
}

test('1.3 native stop-if-true checkbox synchronizes calculation, undo, late viewer and refresh', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage(), viewer = await browser.newPage()
  const room = `stop-if-true-${randomUUID()}`
  const errors: string[] = []
  for (const page of [a, b, viewer]) page.on('pageerror', error => errors.push(error.message))
  const stopped = (page: Page) => page.evaluate(() => window.__AUD_CF_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!.getConditionalFormattingRules()[0]?.stopIfTrue === true)
  const lowerBorder = (page: Page) => page.evaluate(() => !!window.__AUD_CF_TEST__!.conditionalStyle()?.bd?.b)
  try {
    await mountConditionalFormatting(a, room, 'Alice')
    await mountConditionalFormatting(b, room, 'Bob')
    await a.evaluate(() => {
      const state = window.__AUD_CF_TEST__!
      const sheet = state.api.getActiveWorkbook()!.getActiveSheet()!
      sheet.getRange('A1').setValue(123)
      const ranges = [sheet.getRange('A1').getRange()]
      const lower = sheet.newConditionalFormattingRule().whenNumberGreaterThan(0).setRanges(ranges).setFontColor('#0000ff').build()
      if (lower.rule.type !== 'highlightCell') throw new Error('Expected highlight rule')
      // A property the native editor does not fill with a default: font color
      // alone is unsuitable because that editor initializes a missing color.
      lower.rule.style.bd = { b: { s: 1, cl: { rgb: '#0000ff' } } }
      sheet.addConditionalFormattingRule(lower)
      sheet.addConditionalFormattingRule(sheet.newConditionalFormattingRule().whenNumberGreaterThan(100).setRanges(ranges).setBackground('#ff0000').build())
      sheet.setActiveRange(sheet.getRange('A1'))
      state.session.testDriver.stopUndoCapturing()
      state.api.executeCommand('sheet.operation.open.conditional.formatting.panel', { value: 2 })
    })
    await expect.poll(() => lowerBorder(b)).toBe(true)
    // Native rule manager -> rule editor -> actual checkbox -> native submit.
    await a.getByText('大于100', { exact: true }).click()
    const checkbox = a.getByRole('checkbox', { name: '如果为真则停止' })
    await expect(checkbox).not.toBeChecked()
    await a.getByText('如果为真则停止', { exact: true }).click()
    await expect(checkbox).toBeChecked()
    await a.getByRole('button', { name: '确认', exact: true }).click()
    for (const page of [a, b]) {
      await expect.poll(() => stopped(page)).toBe(true)
      await expect.poll(() => lowerBorder(page)).toBe(false)
      await expect.poll(() => page.evaluate(() => window.__AUD_CF_TEST__!.background())).toBe('rgb(255, 0, 0)')
    }
    await a.evaluate(() => { const d = window.__AUD_CF_TEST__!.session.testDriver; d.stopUndoCapturing(); d.undoShared() })
    await expect.poll(() => stopped(b)).toBe(false)
    await expect.poll(() => lowerBorder(b)).toBe(true)
    await a.evaluate(() => window.__AUD_CF_TEST__!.session.testDriver.redoShared())
    await expect.poll(() => stopped(b)).toBe(true)
    await mountConditionalFormatting(viewer, room, 'Viewer', true)
    await expect.poll(() => stopped(viewer)).toBe(true)
    await expect.poll(() => lowerBorder(viewer)).toBe(false)
    // A non-matching stop rule must not prevent the later matching rule.
    await b.evaluate(() => window.__AUD_CF_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!.getRange('A1').setValue(50))
    for (const page of [a, b, viewer]) await expect.poll(() => lowerBorder(page)).toBe(true)
    await mountConditionalFormatting(b, room, 'Bob')
    await expect.poll(() => stopped(b)).toBe(true)
    await expect.poll(() => lowerBorder(b)).toBe(true)
    await b.evaluate(() => {
      const state = window.__AUD_CF_TEST__!
      state.api.getActiveWorkbook()!.getActiveSheet()!.getRange('A1').setValue(123)
      state.api.executeCommand('sheet.operation.open.conditional.formatting.panel', { value: 2 })
    })
    await expect.poll(() => lowerBorder(viewer)).toBe(false)
    await b.getByText('大于100', { exact: true }).click()
    await expect(b.getByRole('checkbox', { name: '如果为真则停止' })).toBeChecked()
    await b.getByText('如果为真则停止', { exact: true }).click()
    await b.getByRole('button', { name: '确认', exact: true }).click()
    for (const page of [a, b, viewer]) {
      await expect.poll(() => stopped(page)).toBe(false)
      await expect.poll(() => lowerBorder(page)).toBe(true)
    }
    const vector = await a.evaluate(() => window.__AUD_CF_TEST__!.session.testDriver.getCollaborationStateVector())
    await b.waitForTimeout(300)
    expect(await b.evaluate(() => window.__AUD_CF_TEST__!.session.testDriver.getCollaborationStateVector())).toBe(vector)
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close(); await viewer.close() }
})

test('1.3 stop-if-true native scope and matched empty-style semantics', async ({ page }) => {
  await mountConditionalFormatting(page, `stop-scope-${randomUUID()}`, 'Scope')
  for (const value of [3, 4, 5, 6, 7, 8]) {
    await page.evaluate(value => window.__AUD_CF_TEST__!.api.executeCommand('sheet.operation.open.conditional.formatting.panel', { value }), value)
    await expect(page.getByRole('checkbox', { name: '如果为真则停止' })).toHaveCount(value <= 5 ? 1 : 0)
    await page.getByRole('button', { name: '取消', exact: true }).click()
  }
  await page.evaluate(() => {
    const sheet = window.__AUD_CF_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!
    sheet.getRange('A1').setValue(123)
    const ranges = [sheet.getRange('A1').getRange()]
    sheet.addConditionalFormattingRule(sheet.newConditionalFormattingRule().whenNumberGreaterThan(0).setRanges(ranges).setBackground('#ff0000').build())
    const empty = sheet.newConditionalFormattingRule().whenNumberGreaterThan(100).setRanges(ranges).build()
    if (empty.rule.type !== 'highlightCell') throw new Error('Expected highlight rule')
    empty.rule.style = {}
    empty.stopIfTrue = true
    sheet.addConditionalFormattingRule(empty)
  })
  await expect.poll(() => page.evaluate(() => window.__AUD_CF_TEST__!.background() ?? null)).toBeNull()
})

test('1.3 style-only commands preserve numeric-looking text across peers and reload', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `style-text-${randomUUID()}`
  const values = ['0014', '12345678901234567890', 'TRUE', '=not-a-formula']
  const cells = (page: Page) => page.evaluate(() => {
    const sheet = window.__AUD_CF_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!
    return [0, 1, 2, 3].map(row => {
      const cell = sheet.getRange(row, 0).getCellData()
      return { v: cell?.v, t: cell?.t, f: cell?.f ?? null }
    })
  })
  try {
    await mountConditionalFormatting(a, room, 'Alice'); await mountConditionalFormatting(b, room, 'Bob')
    await a.evaluate(values => {
      const sheet = window.__AUD_CF_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!
      values.forEach((v, row) => sheet.getRange(row, 0).setValue({ v, t: 1 }))
      sheet.getRange('A1:A4').setFontWeight('bold').setBackground('#ffff00').setFontSize(14)
    }, values)
    const expected = values.map(v => ({ v, t: 1, f: null }))
    for (const page of [a, b]) await expect.poll(() => cells(page)).toEqual(expected)
    await mountConditionalFormatting(b, room, 'Bob')
    await expect.poll(() => cells(b)).toEqual(expected)
  } finally { await a.close(); await b.close() }
})

test('1.3 narrow desktop More keeps hidden commands usable and synchronized', async ({ browser }) => {
  const a = await browser.newPage({ viewport: { width: 850, height: 960 } }), b = await browser.newPage()
  const room = `overflow-${randomUUID()}`
  try {
    await mountConditionalFormatting(a, room, 'Alice'); await mountConditionalFormatting(b, room, 'Bob')
    await a.evaluate(() => {
      const sheet = window.__AUD_CF_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!
      sheet.getRange('A1').setValue('narrow desktop wrap')
      sheet.setActiveRange(sheet.getRange('A1'))
    })
    const wrap = a.locator('[data-u-command="sheet.command.set-text-wrap"]:visible')
    await expect(wrap).toHaveCount(0)
    await a.getByRole('toolbar', { name: '开始', exact: true }).getByRole('button', { name: '更多', exact: true }).click()
    await expect(wrap).toBeVisible()
    await wrap.click()
    await a.getByText('自动换行', { exact: true }).click()
    for (const page of [a, b]) await expect.poll(() => page.evaluate(() => window.__AUD_CF_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!.getRange('A1').getWrap())).toBe(true)
    await a.getByRole('tab', { name: '插入', exact: true }).click()
    for (const label of ['数据条', '图标集']) await expect(a.getByRole('button', { name: label, exact: true })).toHaveCount(0)
  } finally { await a.close(); await b.close() }
})

for (const kind of ['formula', 'rank'] as const) {
  test(`1.3 ${kind} stop rule recalculates matching cells on both peers`, async ({ browser }) => {
    const a = await browser.newPage(), b = await browser.newPage()
    const room = `stop-${kind}-${randomUUID()}`
    const font = (page: Page, row: number) => page.evaluate(row => !!window.__AUD_CF_TEST__!.conditionalStyle(row)?.cl, row)
    try {
      await mountConditionalFormatting(a, room, 'Alice'); await mountConditionalFormatting(b, room, 'Bob')
      await a.evaluate(kind => {
        const sheet = window.__AUD_CF_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!
        sheet.getRange('A1').setValue(10); sheet.getRange('A2').setValue(20)
        const ranges = [sheet.getRange('A1:A2').getRange()]
        sheet.addConditionalFormattingRule(sheet.newConditionalFormattingRule().whenNumberGreaterThan(0).setRanges(ranges).setFontColor('#0000ff').build())
        const builder = sheet.newConditionalFormattingRule()
        const rule = (kind === 'formula' ? builder.whenFormulaSatisfied('=A1>15') : builder.setRank({ isBottom: false, isPercent: false, value: 1 }))
          .setRanges(ranges).setBackground('#ff0000').build()
        rule.stopIfTrue = true
        sheet.addConditionalFormattingRule(rule)
      }, kind)
      for (const page of [a, b]) {
        await expect.poll(() => font(page, 0)).toBe(true)
        await expect.poll(() => font(page, 1)).toBe(false)
      }
      await b.evaluate(() => window.__AUD_CF_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!.getRange('A1').setValue(30))
      for (const page of [a, b]) {
        await expect.poll(() => font(page, 0)).toBe(false)
        await expect.poll(() => font(page, 1)).toBe(kind === 'rank')
      }
    } finally { await a.close(); await b.close() }
  })
}

test('native conditional style edit is incremental on a peer and preserves undo/redo, priority and refresh', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `incremental-cf-${randomUUID()}`
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  const rules = (page: Page) => page.evaluate(() => window.__AUD_CF_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!.getConditionalFormattingRules().map(rule => ({
    ...rule,
    // Facade ranges may carry local unit/sheet/absolute-reference annotations;
    // collaboration persists stable coordinates, not these editor annotations.
    ranges: rule.ranges.map(({ startRow, endRow, startColumn, endColumn, rangeType }) => ({ startRow, endRow, startColumn, endColumn, rangeType })),
  })))
  try {
    await mountConditionalFormatting(a, room, 'Alice')
    await mountConditionalFormatting(b, room, 'Bob')
    const id = await a.evaluate(() => {
      const state = window.__AUD_CF_TEST__!
      const sheet = state.api.getActiveWorkbook()!.getActiveSheet()!
      sheet.getRange('A1').setValue(123)
      const main = sheet.newConditionalFormattingRule().whenNumberGreaterThan(100).setRanges([sheet.getRange('A1').getRange()]).setBackground('#ff0000').build()
      sheet.addConditionalFormattingRule(main)
      sheet.addConditionalFormattingRule(sheet.newConditionalFormattingRule().whenNumberGreaterThan(200).setRanges([sheet.getRange('B1').getRange()]).setBackground('#ffff00').build())
      state.session.testDriver.stopUndoCapturing()
      return main.cfId
    })
    await expect.poll(() => rules(b)).toEqual(await rules(a))
    await expect.poll(() => b.evaluate(() => window.__AUD_CF_TEST__!.background())).toBe('rgb(255, 0, 0)')
    const prior = await rules(a)
    await b.evaluate(() => { window.__AUD_CF_TEST__!.mutations.length = 0 })
    await a.evaluate(id => {
      const state = window.__AUD_CF_TEST__!
      const sheet = state.api.getActiveWorkbook()!.getActiveSheet()!
      const rule = structuredClone(sheet.getConditionalFormattingRules().find(rule => rule.cfId === id)!)
      if (rule.rule.type !== 'highlightCell') throw new Error('Unexpected native rule type.')
      rule.rule.style = { bg: { rgb: '#00ff00' } }
      sheet.setConditionalFormattingRule(id, rule)
      state.session.testDriver.stopUndoCapturing()
    }, id)
    await expect.poll(() => rules(b)).toEqual(await rules(a))
    await expect.poll(() => b.evaluate(() => window.__AUD_CF_TEST__!.background())).toBe('rgb(0, 255, 0)')
    expect(await b.evaluate(() => window.__AUD_CF_TEST__!.mutations)).toEqual(['sheet.mutation.set-conditional-rule'])
    expect((await rules(b)).map(rule => rule.cfId)).toEqual(prior.map(rule => rule.cfId))
    await a.evaluate(() => window.__AUD_CF_TEST__!.session.testDriver.undoShared())
    await expect.poll(() => rules(b)).toEqual(prior)
    await expect.poll(() => b.evaluate(() => window.__AUD_CF_TEST__!.background())).toBe('rgb(255, 0, 0)')
    await a.evaluate(() => window.__AUD_CF_TEST__!.session.testDriver.redoShared())
    await expect.poll(() => rules(b)).toEqual(await rules(a))
    await expect.poll(() => b.evaluate(() => window.__AUD_CF_TEST__!.background())).toBe('rgb(0, 255, 0)')
    await mountConditionalFormatting(b, room, 'Bob')
    await expect.poll(() => rules(b)).toEqual(await rules(a))
    await expect.poll(() => b.evaluate(() => window.__AUD_CF_TEST__!.background())).toBe('rgb(0, 255, 0)')
    const vector = await a.evaluate(() => window.__AUD_CF_TEST__!.session.testDriver.getCollaborationStateVector())
    await b.waitForTimeout(300)
    expect(await b.evaluate(() => window.__AUD_CF_TEST__!.session.testDriver.getCollaborationStateVector())).toBe(vector)
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})

test('disposing an image service during upload does not allocate a late Blob preview', async ({ page }) => {
  await page.route('**/api/v1/documents/late-image/files?*', route => route.fulfill({
    status: 201, contentType: 'application/json',
    body: JSON.stringify({ file: { id: '12345678-1234-4123-8123-123456789abc', originalName: 'image.png', contentType: 'image/png' } }),
  }))
  await page.goto('/collaborative-sheet/demo')
  const result = await page.evaluate(async () => {
    const path = '/src/features/documents/document-image-service.ts'
    const { DocumentImageIoService } = await import(path) as typeof import('../apps/web/src/features/documents/document-image-service.js')
    const service = new DocumentImageIoService({ collaborationKey: 'late-image' })
    const create = URL.createObjectURL
    let allocations = 0
    URL.createObjectURL = file => { allocations += 1; return create.call(URL, file) }
    try {
      const promise = service.saveImage(new File(['image'], 'image.png', { type: 'image/png' })).then(() => 'success', () => 'cancelled')
      service.dispose()
      return { status: await promise, allocations }
    } finally { service.dispose(); URL.createObjectURL = create }
  })
  expect(result).toEqual({ status: 'cancelled', allocations: 0 })
})

test('conditional rule property edits use one native set; structural changes keep rebuild fallback', async ({ page }) => {
  await page.goto('/collaborative-sheet/demo')
  const result = await page.evaluate(async () => {
    const path = '/src/features/collaborative-sheet/adapters/univer-yjs-conditional-formatting-adapter.ts'
    const { UniverYjsConditionalFormattingAdapter } = await import(path) as typeof import('../apps/web/src/features/collaborative-sheet/adapters/univer-yjs-conditional-formatting-adapter.js')
    const guardPath = '/src/features/collaborative-sheet/adapters/univer-yjs-remote-apply-guard.ts'
    const { UniverYjsRemoteApplyGuard } = await import(guardPath) as typeof import('../apps/web/src/features/collaborative-sheet/adapters/univer-yjs-remote-apply-guard.js')
    type Rule = { cfId: string; ranges: { startRow: number; endRow: number; startColumn: number; endColumn: number }[]; rule: { type: string; color: string }; stopIfTrue: boolean }
    let native: Rule[] = Array.from({ length: 100 }, (_, index) => ({ cfId: `rule-${index}`,
      ranges: [{ startRow: 0, endRow: 1, startColumn: 0, endColumn: 0 }], rule: { type: 'dataBar', color: '#ff0000' }, stopIfTrue: false }))
    let desired = native.map((rule, priority) => ({ ...structuredClone(rule), priority }))
    const guard = new UniverYjsRemoteApplyGuard()
    const calls: string[] = []
    let replayOnly = true
    const commands = { syncExecuteCommand(id: string, params: { cfId?: string; rule?: Rule }, options: { onlyLocal: boolean; fromCollab: boolean }) {
      calls.push(id)
      replayOnly &&= guard.isApplying && options.onlyLocal && options.fromCollab
      if (id.includes('.delete')) native = native.filter(rule => rule.cfId !== params.cfId)
      else if (id.includes('.add')) native.unshift(structuredClone(params.rule!))
      else if (id.includes('.set')) native = native.map(rule => rule.cfId === params.cfId ? structuredClone(params.rule!) : rule)
      return true
    } }
    const worksheet = { getInject: () => ({ get: () => commands }) }
    const fakeAdapter = { disposed: false, model: { getSubunitRules: () => native }, options: {
      workbookId: 'workbook', remoteApplyGuard: guard, univerAPI: { getWorkbook: () => ({ getSheetBySheetId: () => worksheet }) },
    } }
    const reconcile = () => {
      calls.length = 0
      const run = Reflect.get(UniverYjsConditionalFormattingAdapter.prototype, 'reconcileSheet') as (this: typeof fakeAdapter, id: string, sheet: { getConditionalFormattingRules: () => typeof desired }) => void
      run.call(fakeAdapter, 'sheet', { getConditionalFormattingRules: () => desired })
      return { sets: calls.filter(id => id.includes('.set')).length, adds: calls.filter(id => id.includes('.add')).length, deletes: calls.filter(id => id.includes('.delete')).length }
    }
    desired[50]!.rule.color = '#00ff00'
    const edit = reconcile(), unchanged = reconcile()
    desired[10]!.stopIfTrue = true
    desired[10]!.ranges[0]!.endRow = 2
    const rangeEdit = reconcile()
    desired = [...desired].reverse().map((rule, priority) => ({ ...rule, priority }))
    const reorder = reconcile()
    desired = desired.slice(1).map((rule, priority) => ({ ...rule, priority }))
    const removal = reconcile()
    desired.push({ cfId: 'new', priority: desired.length, ranges: [{ startRow: 2, endRow: 3, startColumn: 0, endColumn: 0 }], rule: { type: 'dataBar', color: '#ff0000' }, stopIfTrue: false })
    const addition = reconcile()
    const orderRestored = native.map(rule => rule.cfId).join() === desired.map(rule => rule.cfId).join()
    return { edit, unchanged, rangeEdit, reorder, removal, addition, replayOnly, orderRestored }
  })
  expect(result).toEqual({ edit: { sets: 1, adds: 0, deletes: 0 }, unchanged: { sets: 0, adds: 0, deletes: 0 },
    rangeEdit: { sets: 1, adds: 0, deletes: 0 }, reorder: { sets: 0, adds: 100, deletes: 100 },
    removal: { sets: 0, adds: 99, deletes: 100 }, addition: { sets: 0, adds: 100, deletes: 99 }, replayOnly: true, orderRestored: true })
})
