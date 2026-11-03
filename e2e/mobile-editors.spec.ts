import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
const sheetId = 'budget-sheet'

async function mockWordAccess(page: Page, room: string, role: 'owner' | 'viewer' = 'owner'): Promise<void> {
  await page.route(`**/api/v1/documents/${room}/access*`, route => route.fulfill({
    json: {
      document: { id: room, title: '移动端协作测试 · 长标题应截断而不遮挡操作', type: 'document', collaborationGeneration: 1 },
      role, user: { userId: `${role}-${randomUUID()}`, userName: role === 'owner' ? '编辑人员' : '查看人员' },
    },
  }))
}

async function openWord(page: Page, room: string, role: 'owner' | 'viewer' = 'owner'): Promise<void> {
  await mockWordAccess(page, room, role)
  await page.goto(`/collaborative-document/${room}`)
  await page.waitForFunction(() => !!window.__COLLABORATIVE_DOCUMENT_E2E__)
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute('data-status', 'connected')
}

test('mobile Word Insert hides breaks and emoji while keeping standard entries', async ({ browser }) => {
  const context = await browser.newContext(phone)
  try {
    const page = await context.newPage()
    await openWord(page, `mobile-word-insert-menu-${randomUUID()}`)
    await page.getByRole('button', { name: '编辑', exact: true }).tap()
    await page.locator('.standalone-document canvas').first().tap({ position: { x: 60, y: 80 } })
    // Desktop Chrome emulation has no OS keyboard. Reproduce the viewport
    // shrink that exposes Univer's native mobile Insert toolbar on phones.
    await page.evaluate(() => {
      const viewport = window.visualViewport
      if (!viewport) throw new Error('Mobile test requires visualViewport')
      Object.defineProperty(viewport, 'height', { configurable: true, value: viewport.height - 300 })
      viewport.dispatchEvent(new Event('resize'))
    })
    await expect(page.getByRole('button', { name: '插入', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '插入', exact: true }).tap()
    await expect(page.getByRole('button', { name: '图片', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '表格', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '符号', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '水平分割线', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '分隔符', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '表情', exact: true })).toHaveCount(0)
  } finally { await context.close() }
})

test('mobile Word opens, refreshes and reopens populated content without icon ref warnings', async ({ browser }) => {
  const context = await browser.newContext(phone)
  const mobile = await context.newPage()
  const desktop = await browser.newPage()
  const errors: string[] = []
  const refWarnings: string[] = []
  for (const page of [mobile, desktop]) {
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => {
      if (/ref.*not a prop|Function components cannot be given refs/.test(message.text())) refWarnings.push(message.text())
    })
  }
  try {
    const room = `mobile-word-icon-ref-${randomUUID()}`
    await openWord(desktop, room)
    await desktop.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('已有文档的标题与正文22222222'))
    await mobile.goto(`/collaborative-sheet/before-word-icon-${randomUUID()}`)
    await mobile.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
    await mockWordAccess(mobile, room)
    await mobile.evaluate(room => {
      history.pushState({}, '', `/collaborative-document/${room}`)
      dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
    }, room)
    await mobile.waitForFunction(() => !!window.__COLLABORATIVE_DOCUMENT_E2E__)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt === 1) {
        await mobile.reload()
        await mobile.waitForFunction(() => !!window.__COLLABORATIVE_DOCUMENT_E2E__)
      } else if (attempt === 2) {
        await openWord(mobile, room)
      }
      await expect(mobile.locator('[data-editor-ui-mode="mobile"]')).toBeVisible()
      await expect.poll(() => mobile.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())).toContain('已有文档的标题与正文22222222')
      await mobile.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.setSelection(0, 4))
      const cancel = mobile.getByRole('button', { name: '取消', exact: true }).last()
      await expect(cancel).toBeVisible()
      await cancel.tap()
      await mobile.evaluate(attempt => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText(`第${attempt}次编辑`), attempt)
      await expect.poll(() => desktop.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())).toContain(`第${attempt}次编辑`)
      if (attempt === 1) {
        // Dispose the real Word component without resetting the loaded modules.
        await expect(mobile.getByRole('link', { name: '← 首页', exact: true })).toHaveCount(0)
        await mobile.evaluate(() => {
          history.pushState({}, '', '/')
          dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
        })
        await expect(mobile.locator('.standalone-document')).toHaveCount(0)
        await mobile.evaluate(room => {
          history.pushState({}, '', `/collaborative-document/${room}`)
          dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
        }, room)
        await mobile.waitForFunction(() => !!window.__COLLABORATIVE_DOCUMENT_E2E__)
        await expect.poll(() => mobile.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())).toContain('第1次编辑')
      }
    }
    expect(refWarnings).toEqual([])
    expect(errors).toEqual([])
  } finally { await context.close(); await desktop.close() }
})

test('native mobile Sheets and desktop share values, formulas, formats, images and reconnect without reinitializing on rotation', async ({ browser }) => {
  const context = await browser.newContext(phone)
  const mobile = await context.newPage()
  const desktop = await browser.newPage()
  const errors: string[] = []
  for (const page of [mobile, desktop]) page.on('pageerror', error => errors.push(error.message))
  try {
    const room = `/collaborative-sheet/mobile-${randomUUID()}`
    for (const page of [desktop, mobile]) {
      await page.goto(room)
      await page.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
    }
    await expect(mobile.locator('[data-editor-ui-mode="mobile"]')).toBeVisible()
    await expect(desktop.locator('[data-editor-ui-mode="desktop"]')).toBeVisible()
    await mobile.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.setCellValue(sheetId, 30, 0, 12)
      d.setCellValue(sheetId, 30, 1, '=A31*2')
    }, sheetId)
    await expect.poll(() => desktop.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue(sheetId, 30, 1), sheetId)).toBe(24)
    await mobile.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.applyRangeStyle(sheetId, 30, 0, 1, 1), sheetId)
    await expect.poll(() => desktop.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getCellDisplayValue(sheetId, 30, 0), sheetId)).toBe('¥12.00')
    const drawingId = await mobile.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.insertFloatingImage(sheetId, 3, 3, 40, 24), sheetId)
    await expect.poll(() => desktop.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getFloatingImages(sheetId), sheetId))
      .toContainEqual({ drawingId, width: 40, height: 24 })
    await desktop.evaluate(({ sheetId, drawingId }) => window.__COLLABORATIVE_SHEET_E2E__!.setFloatingImageSize(sheetId, drawingId, 60, 36), { sheetId, drawingId })
    await expect.poll(() => mobile.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getFloatingImages(sheetId), sheetId))
      .toContainEqual({ drawingId, width: 60, height: 36 })
    await mobile.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.setCheckboxDataValidation(sheetId, 33, 0)
      d.setCellValue(sheetId, 33, 0, true)
      d.setNumberConditionalFormatting(sheetId, 30, 0, 1, 1, 10)
    }, sheetId)
    await expect.poll(() => desktop.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getDataValidation(sheetId, 33, 0)?.type, sheetId)).toBe('checkbox')
    await expect.poll(() => desktop.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getConditionalFormattingRules(sheetId).length, sheetId)).toBe(1)
    await desktop.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.setCellValue(sheetId, 31, 0, '来自桌面'), sheetId)
    await expect.poll(() => mobile.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue(sheetId, 31, 0), sheetId)).toBe('来自桌面')
    await expect(mobile.locator('[data-u-comp="render-canvas"]:visible').first()).toBeVisible()
    await expect(mobile.locator('.spreadsheet-loading')).toHaveCount(0)
    await mobile.screenshot({ path: test.info().outputPath('mobile-sheets.png') })
    await mobile.evaluate(() => {
      window.__MOBILE_DRIVER_BEFORE_ROTATION__ = window.__COLLABORATIVE_SHEET_E2E__
    })
    await mobile.setViewportSize({ width: 844, height: 390 })
    expect(await mobile.evaluate(() => window.__MOBILE_DRIVER_BEFORE_ROTATION__ === window.__COLLABORATIVE_SHEET_E2E__)).toBe(true)
    await expect(mobile.locator('[data-editor-ui-mode="mobile"]')).toBeVisible()
    await mobile.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.disconnect())
    await desktop.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.setCellValue(sheetId, 32, 0, '重连内容'), sheetId)
    await mobile.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.reconnect())
    await expect.poll(() => mobile.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue(sheetId, 32, 0), sheetId)).toBe('重连内容')
    await mobile.reload()
    await mobile.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
    await expect.poll(() => mobile.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue(sheetId, 30, 1), sheetId)).toBe(24)
    await expect.poll(() => mobile.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getFloatingImages(sheetId), sheetId))
      .toContainEqual({ drawingId, width: 60, height: 36 })
    expect(errors).toEqual([])
  } finally { await context.close(); await desktop.close() }
})

test('mobile Sheets double tap opens the native cell editor and Chinese input synchronizes', async ({ browser }) => {
  const context = await browser.newContext(phone)
  const mobile = await context.newPage()
  const desktop = await browser.newPage()
  const errors: string[] = []
  mobile.on('pageerror', error => errors.push(error.message))
  try {
    const room = `/collaborative-sheet/mobile-cell-input-${randomUUID()}`
    for (const page of [desktop, mobile]) {
      await page.goto(room)
      await page.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
    }
    await mobile.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.setCellValue(sheetId, 1, 0, ''), sheetId)
    await expect(mobile.locator('.spreadsheet-loading')).toHaveCount(0)
    const canvas = mobile.locator('[data-u-comp="render-canvas"]:visible').first()
    await canvas.tap({ position: { x: 90, y: 80 } })
    await canvas.tap({ position: { x: 90, y: 80 } })
    const editor = mobile.locator('[data-u-comp="mobile-formula-bar"]')
    await expect(editor).toBeVisible()
    await mobile.waitForFunction(() => document.activeElement instanceof HTMLTextAreaElement ||
      document.activeElement instanceof HTMLInputElement || document.activeElement?.getAttribute('contenteditable') === 'true')
    await mobile.keyboard.insertText('手机单元格输入')
    await editor.getByRole('button', { name: '确定', exact: true }).tap()
    await expect.poll(() => desktop.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue(sheetId, 1, 0), sheetId)).toBe('手机单元格输入')
    expect(errors).toEqual([])
  } finally { await context.close(); await desktop.close() }
})

test('native mobile Word collaborates with desktop, uses tap presence and compact actions, and preserves room on resize', async ({ browser }) => {
  const context = await browser.newContext(phone)
  const mobile = await context.newPage()
  const desktop = await browser.newPage()
  const errors: string[] = []
  for (const page of [mobile, desktop]) page.on('pageerror', error => errors.push(error.message))
  try {
    const room = `mobile-word-${randomUUID()}`
    await openWord(desktop, room)
    await openWord(mobile, room)
    await expect(mobile.locator('[data-editor-ui-mode="mobile"]')).toBeVisible()
    await mobile.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('手机输入正文'))
    await expect.poll(() => desktop.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())).toContain('手机输入正文')
    await desktop.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('桌面连续输入22222222'))
    await expect.poll(() => mobile.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())).toContain('桌面连续输入22222222')
    await mobile.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.setSelection(0, 3))
    await expect.poll(() => desktop.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getRemoteSelections().length)).toBeGreaterThan(0)
    // A native touch selection opens a bottom sheet; dismiss that real UI first.
    const cancel = mobile.getByRole('button', { name: '取消', exact: true }).last()
    await expect(cancel).toBeVisible()
    await cancel.tap()
    await expect(mobile.getByRole('button', { name: '更多文档操作' })).toBeVisible()
    await mobile.getByRole('button', { name: '更多文档操作' }).tap()
    await expect(mobile.getByRole('menuitem', { name: '导出 DOCX' })).toBeVisible()
    await mobile.locator('.document-page__title').tap()
    await mobile.getByTestId('collaboration-user-avatars').tap()
    await expect(mobile.getByTestId('collaboration-user-list')).toBeVisible()
    expect(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await mobile.evaluate(() => { window.__MOBILE_WORD_BEFORE_ROTATION__ = window.__COLLABORATIVE_DOCUMENT_E2E__ })
    await mobile.setViewportSize({ width: 844, height: 390 })
    expect(await mobile.evaluate(() => window.__MOBILE_WORD_BEFORE_ROTATION__ === window.__COLLABORATIVE_DOCUMENT_E2E__)).toBe(true)
    await expect(mobile.locator('[data-editor-ui-mode="mobile"]')).toBeVisible()
    expect(errors).toEqual([])
  } finally { await context.close(); await desktop.close() }
})

test('phone Word readonly version drawer fits viewport; only editable roles show save', async ({ browser }) => {
  const context = await browser.newContext(phone)
  const page = await context.newPage()
  try {
    const room = `mobile-viewer-${randomUUID()}`
    await page.route(`**/api/v1/documents/${room}/versions`, route => route.fulfill({ json: { versions: [] } }))
    await openWord(page, room, 'viewer')
    await expect(page.getByTestId('collaboration-readonly')).toBeVisible()
    await expect(page.getByRole('button', { name: '保存', exact: true })).toHaveCount(0)
    expect(await page.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('禁止修改'))).toBe(false)
    await expect(page.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: '查看版本', exact: true }).tap()
    await expect(page.getByText('暂无已保存版本')).toBeVisible()
    const rect = await page.locator('.el-drawer').boundingBox()
    expect(rect!.x).toBeGreaterThanOrEqual(0)
    expect(rect!.width).toBeLessThanOrEqual(390)
  } finally { await context.close() }
})

test('touch tablet chooses mobile Sheets, narrow mouse desktop keeps desktop UI', async ({ browser }) => {
  for (const [options, mode] of [
    [{ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true }, 'mobile'],
    [{ viewport: { width: 390, height: 844 }, hasTouch: false, isMobile: false }, 'desktop'],
  ] as const) {
    const context = await browser.newContext(options)
    try {
      const page = await context.newPage()
      await page.goto(`/collaborative-sheet/device-${randomUUID()}`)
      await page.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
      await expect(page.locator(`[data-editor-ui-mode="${mode}"]`)).toBeVisible()
    } finally { await context.close() }
  }
})

test('mobile Word native edit button and IME input synchronize; save, scrolling versions and readonly preview fit the phone', async ({ browser }) => {
  const context = await browser.newContext(phone)
  const mobile = await context.newPage()
  const desktop = await browser.newPage()
  const errors: string[] = []
  for (const page of [mobile, desktop]) page.on('pageerror', error => errors.push(error.message))
  try {
    const room = `mobile-native-input-${randomUUID()}`
    let snapshot: Buffer | null = null
    const versions = Array.from({ length: 30 }, (_, index) => ({
      id: `version-${index}`, documentId: room, byteSize: 100,
      createdAt: new Date(Date.UTC(2026, 9, 1, 0, index)).toISOString(),
      createdBy: { userId: 'tester', userName: '测试人员' },
    }))
    await mobile.route(`**/api/v1/documents/${room}/versions`, async route => {
      if (route.request().method() === 'POST') {
        snapshot = route.request().postDataBuffer()
        await route.fulfill({ status: 201, json: { version: versions[0] } })
      } else await route.fulfill({ json: { versions } })
    })
    await mobile.route(`**/api/v1/documents/${room}/versions/*/content`, route => {
      if (!snapshot) throw new Error('No saved snapshot')
      return route.fulfill({ contentType: 'application/vnd.weaveoffice.yjs-update', body: snapshot })
    })
    await openWord(desktop, room)
    await openWord(mobile, room)
    await mobile.getByRole('button', { name: '编辑', exact: true }).tap()
    await mobile.locator('.standalone-document canvas').first().tap({ position: { x: 60, y: 80 } })
    await mobile.waitForFunction(() => document.activeElement instanceof HTMLTextAreaElement ||
      document.activeElement instanceof HTMLInputElement || document.activeElement?.getAttribute('contenteditable') === 'true')
    await mobile.keyboard.insertText('触摸编辑同步')
    await expect.poll(() => desktop.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())).toContain('触摸编辑同步')
    await mobile.getByRole('button', { name: '完成', exact: true }).tap()
    await mobile.getByRole('button', { name: '保存', exact: true }).tap()
    await expect.poll(() => snapshot?.byteLength ?? 0).toBeGreaterThan(0)
    await mobile.getByRole('button', { name: '查看版本', exact: true }).tap()
    await expect(mobile.locator('.el-drawer')).toBeVisible()
    expect(await mobile.locator('.el-drawer__body').evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
    await mobile.getByRole('button', { name: '查看', exact: true }).first().tap()
    await expect(mobile.locator('.document-version-preview [data-editor-ui-mode="mobile"]')).toBeVisible()
    await expect(mobile.locator('.document-version-preview').getByRole('button', { name: '编辑', exact: true })).toHaveCount(0)
    const rect = await mobile.locator('.document-version-preview').boundingBox()
    // Fullscreen dialogs can report fractional CSS pixels during their transition.
    expect(rect!.width).toBeLessThanOrEqual(391)
    expect(rect!.height).toBeLessThanOrEqual(845)
    await mobile.locator('.document-version-preview .el-dialog__headerbtn').tap()
    await expect(mobile.locator('.document-version-preview')).not.toBeVisible()
    await mobile.locator('.el-drawer__close-btn').tap()
    await expect(mobile.locator('.el-drawer')).not.toBeVisible()
    await mobile.screenshot({ path: test.info().outputPath('mobile-word.png') })
    expect(errors).toEqual([])
  } finally { await context.close(); await desktop.close() }
})

test('mobile Sheets readonly mode initializes without desktop renderer APIs, preview retains copy selection', async ({ browser }) => {
  const context = await browser.newContext(phone)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto('/login')
    const results = await page.evaluate(async () => {
      const dataPath = '/src/features/collaborative-sheet/data/blank-workbook.ts'
      const modelPath = '/src/features/collaborative-sheet/collaboration/local-collaborative-workbook.ts'
      const editorPath = '/src/features/collaborative-sheet/services/create-standalone-spreadsheet.ts'
      const dataModule = await import(dataPath) as typeof import('../apps/web/src/features/collaborative-sheet/data/blank-workbook')
      const modelModule = await import(modelPath) as typeof import('../apps/web/src/features/collaborative-sheet/collaboration/local-collaborative-workbook')
      const editorModule = await import(editorPath) as typeof import('../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet')
      await import('/src/features/collaborative-sheet/styles/univer.css')
      const results = []
      for (const allowCopyInReadOnly of [false, true]) {
        const initial = dataModule.createBlankWorkbook(`readonly-${allowCopyInReadOnly}`)
        initial.sheets['sheet-1']!.cellData = { 0: { 0: { v: '只读原文' } } }
        const workbook = modelModule.createLocalCollaborativeWorkbook(initial)
        const host = document.createElement('div')
        host.style.position = 'fixed'; host.style.inset = '0'
        document.body.replaceChildren(host)
        const session = await editorModule.createStandaloneSpreadsheet(host, initial, {
          collaborativeWorkbook: workbook, readOnly: true, allowCopyInReadOnly,
          user: { id: 'viewer', name: '查看人员' },
        })
        const driver = session.testDriver
        // canEditCell() only reports worksheet/range points, not workbook mode.
        // Exercise the native value command instead of mistaking it for a role check.
        try { driver.setCellValue('sheet-1', 0, 0, '不允许写入') } catch { /* permission rejection */ }
        const result = { mode: host.dataset.editorUiMode, disabled: driver.isSelectionDisabled(),
          value: driver.getCellValue('sheet-1', 0, 0), viewable: driver.getCellViewable('sheet-1', 0, 0) }
        results.push(result)
        session.dispose(); workbook.destroy(); host.remove()
      }
      return results
    })
    expect(results).toEqual([
      { mode: 'mobile', disabled: true, value: '只读原文', viewable: true },
      { mode: 'mobile', disabled: false, value: '只读原文', viewable: true },
    ])
    expect(errors).toEqual([])
  } finally { await context.close() }
})

declare global {
  interface Window {
    __MOBILE_DRIVER_BEFORE_ROTATION__?: Window['__COLLABORATIVE_SHEET_E2E__']
    __MOBILE_WORD_BEFORE_ROTATION__?: Window['__COLLABORATIVE_DOCUMENT_E2E__']
  }
}
