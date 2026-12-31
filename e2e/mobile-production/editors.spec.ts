import { randomUUID } from 'node:crypto'
import { devices, expect, test, type Page } from '@playwright/test'

const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }

async function mockDetailApi(page: Page, room: string, role: 'owner' | 'viewer', type: 'spreadsheet' | 'document' = 'spreadsheet'): Promise<void> {
  const user = { userId: role, userName: role === 'owner' ? '创建人员' : '查看人员' }
  await page.route('**/runtime-config.json', route => route.fulfill({ json: {
    collaboration: { roomIdleTimeoutMinutes: 3, webSocketUrl: 'ws://127.0.0.1:1236/collaboration' },
  } }))
  await page.route('**/api/v1/auth/me', route => route.fulfill({ json: { user } }))
  await page.route(`**/api/v1/documents/${room}/access*`, route => route.fulfill({ json: {
    document: { id: room, title: '移动端真实编辑详情 · 长标题不会遮挡按钮', type, collaborationGeneration: 1 },
    role, user,
  } }))
  await page.route(`**/api/v1/documents/${room}/members`, route => route.fulfill({ json: { members: [] } }))
}

async function openSheet(page: Page, room: string): Promise<void> {
  await page.goto(`/collaborative-sheet/${room}`)
  await page.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
  await expect(page.locator('.standalone-spreadsheet__loading')).toHaveCount(0)
}

test('Android Sheets keeps the native editor and IME target above the keyboard, confirms and cancels', async ({ browser }) => {
  const mobile = await browser.newPage(devices['Pixel 7'])
  const reader = await browser.newPage()
  const errors: string[] = []
  mobile.on('pageerror', error => errors.push(error.message))
  try {
    const room = `android-ime-${randomUUID()}`
    await mockDetailApi(mobile, room, 'owner')
    await mockDetailApi(reader, room, 'viewer')
    await openSheet(mobile, room)
    await openSheet(reader, room)
    const canvas = mobile.locator('[data-u-comp="render-canvas"]:visible').first()
    const bar = mobile.locator('[data-u-comp="mobile-formula-bar"]')
    const target = mobile.locator('[contenteditable="true"][id$="DOCS_FORMULA_BAR"]:focus')
    const readCell = (page: Page) => page.evaluate(() =>
      window.__COLLABORATIVE_SHEET_E2E__!.getCellValue('sheet-1', 0, 0))
    // Chrome emulation does not include a system keyboard. Shrink only the visual viewport.
    const keyboard = (open: boolean) => mobile.evaluate(open => {
      const viewport = window.visualViewport!
      if (open) Object.defineProperty(viewport, 'height', { configurable: true, value: viewport.height - 345 })
      else Reflect.deleteProperty(viewport, 'height')
      viewport.dispatchEvent(new Event('resize'))
    }, open)
    const edit = async () => {
      const position = { x: 70, y: 32 }
      await canvas.tap({ position })
      await canvas.tap({ position })
      await expect(bar).toBeVisible()
      await expect(target).toHaveCount(1)
      await keyboard(true)
      // The hidden text input can have zero width. Its caret must not stay at the
      // old screen bottom, or Android may pan away from the visible formula bar.
      for (const element of [bar, target]) {
        await expect.poll(() => element.evaluate(node => {
          const rect = node.getBoundingClientRect()
          const viewport = window.visualViewport!
          return rect.height > 0 && rect.top >= viewport.offsetTop &&
            rect.bottom <= viewport.offsetTop + viewport.height + 1
        })).toBe(true)
      }
    }
    await edit()
    const cdp = await mobile.context().newCDPSession(mobile)
    for (const text of ['s', 'shou', '手机']) {
      await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    }
    await cdp.send('Input.insertText', { text: '手机' })
    await cdp.detach()
    await bar.getByRole('button', { name: '确定', exact: true }).tap()
    await expect(bar).toHaveCount(0)
    await keyboard(false)
    await expect.poll(() => readCell(reader)).toBe('手机')
    await edit()
    await mobile.keyboard.insertText('取消此更改')
    await bar.getByRole('button', { name: '取消', exact: true }).tap()
    await expect(bar).toHaveCount(0)
    await keyboard(false)
    expect(await readCell(mobile)).toBe('手机')
    expect(await readCell(reader)).toBe('手机')
    expect(errors).toEqual([])
  } finally {
    await mobile.close()
    await reader.close()
  }
})

test('Android WebView overlay keeps the native formula bar usable without viewport events', async ({ browser }) => {
  const page = await browser.newPage(devices['Pixel 7'])
  try {
    const room = `webview-overlay-${randomUUID()}`
    await mockDetailApi(page, room, 'owner')
    await openSheet(page, room)
    const canvas = page.locator('canvas[id^="univer-sheet-main-canvas"]')
    const bar = page.locator('[data-u-comp="mobile-formula-bar"]')
    const input = page.locator('[contenteditable="true"][id$="DOCS_FORMULA_BAR"]:focus')
    const entry = page.getByRole('button', { name: '点击编辑所选单元格' })
    await expect(entry).toBeVisible()
    await expect(page.locator('[data-u-comp="headerbar"]')).toHaveCount(0)
    await expect(input).toHaveCount(0)
    const entryBox = (await entry.boundingBox())!
    const canvasTop = (await canvas.boundingBox())!.y
    expect(canvasTop).toBeGreaterThanOrEqual(entryBox.y + entryBox.height)
    await page.screenshot({ path: test.info().outputPath('mobile-entry.png'), scale: 'css' })
    const edit = async () => {
      await entry.tap()
      await expect(input).toHaveCount(1)
      await expect(entry).toHaveCount(0)
      await expect.poll(async () => (await bar.boundingBox())?.y).toBe(entryBox.y)
      expect((await canvas.boundingBox())!.y).toBe(canvasTop)
      // An overlay-only WebView reports exactly the same layout and visual viewports.
      await page.evaluate(() => {
        const keyboard = document.createElement('div')
        keyboard.id = 'mock-ime'
        keyboard.style.cssText = 'position:fixed;inset:auto 0 0;height:46%;background:#bbb;z-index:2147483647'
        document.body.append(keyboard)
      })
      await expect.poll(() => bar.evaluate(element =>
        element.getBoundingClientRect().bottom <= document.querySelector('#mock-ime')!.getBoundingClientRect().top,
      ), { timeout: 3000 }).toBe(true)
      await expect(input).toHaveCount(1)
    }
    const cell = await page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getCellRenderRect('sheet-1', 1, 1))
    await canvas.tap({ position: { x: cell.x + cell.width / 2, y: cell.y + cell.height / 2 } })
    await edit()
    await page.keyboard.insertText('内网表格')
    await page.screenshot({ path: test.info().outputPath('webview-overlay.png'), scale: 'css' })
    await bar.getByRole('button', { name: '确定', exact: true }).tap()
    await expect(bar).toHaveCount(0)
    await expect(entry).toBeVisible()
    await page.locator('#mock-ime').evaluate(element => element.remove())
    const read = () => page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue('sheet-1', 1, 1))
    await expect.poll(read).toBe('内网表格')
    await edit()
    await page.keyboard.insertText('不保存')
    // A late resize must not move the bar or lose the draft.
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Object.defineProperty(viewport, 'height', { configurable: true, value: document.querySelector('#mock-ime')!.getBoundingClientRect().top })
      viewport.dispatchEvent(new Event('resize'))
    })
    await expect.poll(async () => (await bar.boundingBox())?.y).toBe(entryBox.y)
    await expect(input).toHaveCount(1)
    await bar.getByRole('button', { name: '取消', exact: true }).tap()
    await expect(bar).toHaveCount(0)
    expect(await read()).toBe('内网表格')
  } finally { await page.close() }
})

test('mobile Sheets keeps the keyboard shortcut and hides tools before and during editing', async ({ browser }) => {
  const page = await browser.newPage(devices['Pixel 7'])
  try {
    const room = `mobile-tools-${randomUUID()}`
    await mockDetailApi(page, room, 'owner')
    await openSheet(page, room)
    const keyboard = page.getByRole('button', { name: '开始编辑（选区切换到编辑器）', exact: true })
    const tools = page.getByRole('button', { name: '打开表格工具', exact: true })
    const bar = page.locator('[data-u-comp="mobile-formula-bar"]')
    await expect(keyboard).toBeVisible()
    await expect(tools).toHaveCount(0)
    await keyboard.tap()
    await expect(bar).toBeVisible()
    await expect(tools).toHaveCount(0)
    await bar.getByRole('button', { name: '取消', exact: true }).tap()
    await expect(keyboard).toBeVisible()
    await expect(tools).toHaveCount(0)
  } finally { await page.close() }
})

for (const role of ['owner', 'viewer'] as const) {
  test(`mobile Sheets previews floating images and requires selection to move or resize them (${role})`, async ({ browser }) => {
    const mobile = await browser.newPage(devices['Pixel 7'])
    const desktop = await browser.newPage()
    const errors: string[] = []
    for (const page of [desktop, mobile]) page.on('pageerror', error => errors.push(error.message))
    try {
      const room = `mobile-images-${randomUUID()}`
      await mockDetailApi(desktop, room, 'owner')
      await mockDetailApi(mobile, room, role)
      await openSheet(desktop, room)
      const id = await desktop.evaluate(() =>
        window.__COLLABORATIVE_SHEET_E2E__!.insertFloatingImage('sheet-1', 5, 1, 200, 144))
      const layout = (page: Page) => page.evaluate(id =>
        window.__COLLABORATIVE_SHEET_E2E__!.getFloatingImageLayout('sheet-1', id), id)
      await openSheet(mobile, room)
      await expect.poll(() => layout(mobile)).toMatchObject({ rendered: { width: 200, height: 144 } })
      const original = (await layout(mobile))!.model
      const canvas = mobile.locator('.standalone-spreadsheet canvas[id^="univer-sheet-main-canvas_"]')
      const box = (await canvas.boundingBox())!
      const left = box.x + original.left
      const top = box.y + original.top
      const preview = mobile.locator('[data-u-comp="gallery"]')
      const close = preview.locator('[data-u-comp="gallery-close"]')
      await mobile.touchscreen.tap(left + original.width - 22, top + 22)
      await expect(close).toBeVisible()
      // A compatibility click after touchend used to dismiss the overlay immediately.
      await expect(preview.locator('img')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)')
      await preview.locator('footer button').first().tap()
      await expect(preview.locator('img')).toHaveCSS('transform', 'matrix(1.25, 0, 0, 1.25, 0, 0)')
      await close.tap()
      await expect(preview).toHaveCount(0)
      await expect.poll(() => layout(mobile)).toMatchObject({ model: original })

      const cdp = await mobile.context().newCDPSession(mobile)
      const swipe = async (x: number, y: number, dx: number, dy: number) => {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
        for (let step = 1; step <= 6; step++) {
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchMove', touchPoints: [{ x: x + dx * step / 6, y: y + dy * step / 6 }],
          })
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      }
      let expected = original
      if (role === 'owner') {
        // The existing A1 selection border should also dismiss the image handles.
        await mobile.touchscreen.tap(left + 60, top + 60)
        await mobile.touchscreen.tap(box.x + 65, box.y + 45)
        await mobile.touchscreen.tap(left + 60, top + 60)
        await expect(preview).toHaveCount(0)
        await swipe(left + 96, top + 72, -24, -48)
        await expect.poll(async () => (await layout(mobile))!.model.top).toBeLessThan(original.top)
        const moved = (await layout(mobile))!.model
        expect(moved).toMatchObject({ width: original.width, height: original.height })
        await expect.poll(() => layout(desktop)).toMatchObject({ model: moved })

        // Corners scale the image. Side handles adjust one dimension at a time.
        const x = box.x + moved.left
        const y = box.y + moved.top
        await swipe(x + moved.width, y + moved.height, -36, -24)
        await expect.poll(async () => (await layout(mobile))!.model.width).toBeLessThan(moved.width)
        const scaled = (await layout(mobile))!.model
        expect(scaled.height).toBeLessThan(moved.height)
        expect(scaled.width / scaled.height).toBeCloseTo(moved.width / moved.height, 2)
        expect(scaled).toMatchObject({ left: moved.left, top: moved.top })
        await expect.poll(() => layout(desktop)).toMatchObject({ model: scaled })

        await swipe(x + scaled.width, y + scaled.height / 2, 24, 0)
        await expect.poll(async () => (await layout(mobile))!.model.width).toBeGreaterThan(scaled.width)
        const wider = (await layout(mobile))!.model
        expect(wider.height).toBe(scaled.height)
        await swipe(x + wider.width / 2, y + wider.height, 0, 24)
        await expect.poll(async () => (await layout(mobile))!.model.height).toBeGreaterThan(wider.height)
        expected = (await layout(mobile))!.model
        expect(expected).toMatchObject({ left: moved.left, top: moved.top, width: wider.width })
        await expect.poll(() => layout(desktop)).toMatchObject({ model: expected })
      }
      await mobile.touchscreen.tap(box.x + expected.left + 60, box.y + expected.top + 60)
      await expect(close).toBeVisible()
      await close.tap()
      await expect(preview).toHaveCount(0)
      if (role === 'owner') await mobile.touchscreen.tap(box.x + 60, box.y + 40)
      // After deselection even a swipe starting at the corner must scroll the sheet.
      await swipe(box.x + expected.left + expected.width - 2, box.y + expected.top + expected.height - 2, 0, -96)
      await cdp.detach()
      await expect.poll(() => mobile.evaluate(() =>
        window.__COLLABORATIVE_SHEET_E2E__!.getScrollPosition('sheet-1').sheetViewStartRow)).toBeGreaterThan(0)
      await expect(preview).toHaveCount(0)
      await expect(mobile.locator('[data-u-comp="mobile-formula-bar"]')).toHaveCount(0)
      for (const page of [mobile, desktop]) expect((await layout(page))!.model).toEqual(expected)
      await desktop.evaluate(id =>
        window.__COLLABORATIVE_SHEET_E2E__!.setFloatingImageSize('sheet-1', id, 155, 110), id)
      await expect.poll(() => layout(mobile)).toMatchObject({ rendered: { width: 155, height: 110 } })
      expect(errors).toEqual([])
    } finally { await mobile.close(); await desktop.close() }
  })
}

test('mobile formula operators open below the top editor and submit a formula', async ({ browser }) => {
  const page = await browser.newPage(devices['Pixel 7'])
  try {
    const room = `mobile-formula-${randomUUID()}`
    await mockDetailApi(page, room, 'owner')
    await openSheet(page, room)
    await page.getByRole('button', { name: '点击编辑所选单元格' }).tap()
    const bar = page.locator('[data-u-comp="mobile-formula-bar"]')
    await expect(page.locator('[id$="DOCS_FORMULA_BAR"]:focus')).toHaveCount(1)
    await page.keyboard.insertText('=1')
    const plus = bar.getByRole('button', { name: '+', exact: true })
    await expect(plus).toBeVisible()
    const rect = (await bar.boundingBox())!
    expect((await plus.boundingBox())!.y).toBeGreaterThanOrEqual(rect.y + rect.height - 1)
    await plus.tap()
    await page.keyboard.insertText('2')
    await bar.getByRole('button', { name: '确定', exact: true }).tap()
    await expect.poll(() => page.evaluate(() =>
      window.__COLLABORATIVE_SHEET_E2E__!.getCellFormula('sheet-1', 0, 0),
    )).toBe('=1+2')
  } finally { await page.close() }
})

test('Android WebView resizes only the layout viewport during cell input', async ({ browser }) => {
  const page = await browser.newPage(devices['Pixel 7'])
  try {
    const room = `webview-resize-${randomUUID()}`
    await mockDetailApi(page, room, 'owner')
    await openSheet(page, room)
    const canvas = page.locator('[data-u-comp="render-canvas"]:visible').first()
    const bar = page.locator('[data-u-comp="mobile-formula-bar"]')
    const top = (await page.locator('.standalone-spreadsheet').boundingBox())!.y
    const position = { x: 70, y: 32 }
    await canvas.tap({ position })
    await canvas.tap({ position })
    await expect(bar).toBeVisible()
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Object.defineProperty(viewport, 'height', { configurable: true, value: viewport.height })
    })
    const { width, height } = page.viewportSize()!
    await page.setViewportSize({ width, height: height - 320 })
    await expect.poll(async () => (await bar.boundingBox())?.y).toBe(top)
    await expect(page.locator('[contenteditable="true"][id$="DOCS_FORMULA_BAR"]:focus')).toHaveCount(1)
    await bar.getByRole('button', { name: '取消', exact: true }).tap()
    await expect(bar).toHaveCount(0)
  } finally { await page.close() }
})

async function expectDetailHeaderWithoutHome(page: Page): Promise<void> {
  const header = page.locator('.editor-detail-page__header')
  await expect(header.getByRole('link', { name: /首页/ })).toHaveCount(0)
  await expect(header.locator('.editor-detail-page__title')).toBeVisible()
}

async function expectRenderingPadding(page: Page, type: 'spreadsheet' | 'document', padding: number): Promise<void> {
  const detail = page.locator('main.editor-detail-page')
  const host = page.locator(type === 'spreadsheet' ? '.standalone-spreadsheet__host' : '.standalone-document__host')
  for (const side of ['top', 'right', 'bottom', 'left']) {
    await expect(detail).toHaveCSS(`padding-${side}`, `${padding}px`)
    await expect(host).toHaveCSS(`padding-${side}`, '0px')
  }
  // Also check the rendered layout, not just the CSS declaration: the editor
  // must actually reach both edges on mobile after layout/rotation settles.
  await expect.poll(async () => {
    const detailBox = await detail.boundingBox()
    const hostBox = await host.boundingBox()
    return detailBox && hostBox ? Math.abs(hostBox.x - detailBox.x - padding) : Infinity
  }).toBeLessThan(1)
  await expect.poll(async () => {
    const detailBox = await detail.boundingBox()
    const hostBox = await host.boundingBox()
    return detailBox && hostBox ? Math.abs(hostBox.width - detailBox.width + 2 * padding) : Infinity
  }).toBeLessThan(1)
}

test('production mobile Sheets keeps presence and the save shortcut without header version controls', async ({ browser }) => {
  const context = await browser.newContext(phone)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    const room = `production-owner-${randomUUID()}`
    let savedBytes = 0
    await mockDetailApi(page, room, 'owner')
    await page.route(`**/api/v1/documents/${room}/versions`, route => {
      if (route.request().method() === 'POST') {
        savedBytes = route.request().postDataBuffer()?.length ?? 0
        return route.fulfill({ status: 201, json: { version: {
          id: 'saved', documentId: room, byteSize: savedBytes, createdAt: new Date().toISOString(),
          createdBy: { userId: 'owner', userName: '创建人员' },
        } } })
      }
      return route.fulfill({ json: { versions: [] } })
    })
    await openSheet(page, room)
    await expectRenderingPadding(page, 'spreadsheet', 0)
    await expect(page.locator('[data-editor-ui-mode="mobile"]')).toBeVisible()
    await expectDetailHeaderWithoutHome(page)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const controls = page.locator('.sheet-page__header .document-version-controls')
    await expect(controls).toHaveCount(0)
    await expect(page.locator('[data-u-comp="render-canvas"]:visible').first()).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('production-mobile-sheets.png'), scale: 'css' })
    await page.keyboard.press('Control+s')
    await expect.poll(() => savedBytes).toBeGreaterThan(0)
    await page.getByTestId('collaboration-user-avatars').tap()
    await expect(page.getByTestId('collaboration-user-list')).toBeVisible()
    await page.getByTestId('collaboration-user-avatars').tap()
    await page.setViewportSize({ width: 844, height: 390 })
    await expectRenderingPadding(page, 'spreadsheet', 0)
    await expect(controls).toHaveCount(0)
    await page.setViewportSize({ width: 1024, height: 768 })
    await expectRenderingPadding(page, 'spreadsheet', 0)
    await expect(controls).toHaveCount(0)
    expect(errors).toEqual([])
  } finally { await context.close() }
})

test('production mobile Word works after a spreadsheet-to-document SPA switch', async ({ browser }) => {
  const context = await browser.newContext(phone)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    const sheetRoom = `production-before-word-${randomUUID()}`
    const wordRoom = `production-word-${randomUUID()}`
    await mockDetailApi(page, sheetRoom, 'owner')
    await mockDetailApi(page, wordRoom, 'owner', 'document')
    await openSheet(page, sheetRoom)
    // Navigate without reloading the JS modules, exercising real disposal and DI isolation.
    await page.evaluate(room => {
      history.pushState({}, '', `/collaborative-document/${room}`)
      dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
    }, wordRoom)
    await page.waitForFunction(() => !!window.__COLLABORATIVE_DOCUMENT_E2E__)
    await expect(page.locator('.standalone-spreadsheet')).toHaveCount(0)
    await expect(page.locator('[data-editor-ui-mode="mobile"]')).toBeVisible()
    await expectDetailHeaderWithoutHome(page)
    await expectRenderingPadding(page, 'document', 0)
    await page.getByRole('button', { name: '编辑', exact: true }).tap()
    await page.locator('.standalone-document canvas').first().tap({ position: { x: 60, y: 80 } })
    await page.waitForFunction(() => document.activeElement instanceof HTMLTextAreaElement ||
      document.activeElement instanceof HTMLInputElement || document.activeElement?.getAttribute('contenteditable') === 'true')
    await page.keyboard.insertText('生产构建触摸输入')
    await expect.poll(() => page.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())).toContain('生产构建触摸输入')
    await page.getByRole('button', { name: '完成', exact: true }).tap()
    await expect(page.getByRole('button', { name: '保存', exact: true })).toHaveCSS('height', '28px')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: test.info().outputPath('production-mobile-word.png') })
    await page.setViewportSize({ width: 844, height: 390 })
    await expectRenderingPadding(page, 'document', 0)
    await page.setViewportSize({ width: 1024, height: 768 })
    await expectRenderingPadding(page, 'document', 0)
    expect(errors).toEqual([])
  } finally { await context.close() }
})

for (const type of ['spreadsheet', 'document'] as const) {
  test(`production ${type} desktop rendering padding stays unchanged in wide and narrow windows`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, hasTouch: false })
    const page = await context.newPage()
    try {
      const room = `production-desktop-padding-${randomUUID()}`
      await mockDetailApi(page, room, 'owner', type)
      if (type === 'spreadsheet') {
        await openSheet(page, room)
      } else {
        await page.goto(`/collaborative-document/${room}`)
        await page.waitForFunction(() => !!window.__COLLABORATIVE_DOCUMENT_E2E__)
      }
      await expect(page.locator('[data-editor-ui-mode="desktop"]')).toBeVisible()
      await expectDetailHeaderWithoutHome(page)
      await expectRenderingPadding(page, type, 8)
      await page.setViewportSize({ width: 600, height: 900 })
      await expect(page.locator('[data-editor-ui-mode="desktop"]')).toBeVisible()
      await expectDetailHeaderWithoutHome(page)
      if (type === 'spreadsheet') {
        await expect(page.getByRole('button', { name: '更多操作', exact: true })).toBeVisible()
      }
      // The existing scoped detail-page styles retain 0.5rem even when a
      // mouse-driven desktop window is narrow. Preserve that baseline.
      await expectRenderingPadding(page, type, 8)
    } finally { await context.close() }
  })
}

for (const mobileViewer of [false, true]) {
  test(`REG-01 production readonly Word receives live body and header edits (mobile=${mobileViewer})`, async ({ browser }) => {
    const context = await browser.newContext(mobileViewer ? phone : { viewport: { width: 1440, height: 960 } })
    const reader = await context.newPage()
    const writer = await browser.newPage({ viewport: { width: 1440, height: 960 } })
    const room = `production-word-viewer-${randomUUID()}`
    const errors: string[] = []
    for (const page of [writer, reader]) page.on('pageerror', error => errors.push(error.message))
    try {
      await mockDetailApi(writer, room, 'owner', 'document')
      await mockDetailApi(reader, room, 'viewer', 'document')
      for (const page of [writer, reader]) {
        await page.goto(`/collaborative-document/${room}`)
        await page.waitForFunction(() => !!window.__COLLABORATIVE_DOCUMENT_E2E__)
      }
      await expect(reader.getByTestId('collaboration-readonly')).toBeVisible()
      await expect(reader.getByRole('button', { name: '保存', exact: true })).toHaveCount(0)
      await writer.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.setSelection(0, 0))
      await writer.locator('[contenteditable="true"][data-u-comp="editor"]').focus()
      await writer.keyboard.type('Production12345678', { delay: 40 })
      await writer.keyboard.insertText('中文')
      const expected = 'Production12345678中文\r\n'
      await expect.poll(() => reader.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())).toBe(expected)
      const header = await writer.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.ensureHeader())
      await writer.evaluate(header => window.__COLLABORATIVE_DOCUMENT_E2E__!.insertSegmentText(header, 0, 'Header12345678中文'), header)
      await expect.poll(() => reader.evaluate(header => window.__COLLABORATIVE_DOCUMENT_E2E__!.getRenderedSegmentDataStream(header), header))
        .toBe('Header12345678中文\r\n')
      await reader.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.setSelection(0, 0))
      await reader.locator('[contenteditable="true"][data-u-comp="editor"]').focus()
      await reader.keyboard.insertText('FORBIDDEN')
      expect(await reader.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())).toBe(expected)
      expect(await writer.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())).toBe(expected)
      await reader.reload()
      await reader.waitForFunction(() => !!window.__COLLABORATIVE_DOCUMENT_E2E__)
      await expect.poll(() => reader.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())).toBe(expected)
      expect(errors).toEqual([])
    } finally { await context.close(); await writer.close() }
  })
}

test('production readonly mobile Sheets pans with touch, switches tabs and cannot enter editing', async ({ browser }) => {
  const context = await browser.newContext(phone)
  const mobile = await context.newPage()
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const errors: string[] = []
  mobile.on('pageerror', error => errors.push(error.message))
  try {
    const room = `production-viewer-${randomUUID()}`
    await mockDetailApi(desktop, room, 'owner')
    await mockDetailApi(mobile, room, 'viewer')
    await openSheet(desktop, room)
    const secondSheet = await desktop.evaluate(() => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.setCellValue('sheet-1', 0, 0, '只读内容')
      return d.insertSheet('第二张工作表')
    })
    await openSheet(mobile, room)
    await expect(mobile.getByTestId('collaboration-readonly')).toBeVisible()
    await expect(mobile.getByRole('button', { name: '保存', exact: true })).toHaveCount(0)
    await expect(mobile.locator('.sheet-page__header .document-version-controls')).toHaveCount(0)
    await expect(mobile.locator('.standalone-spreadsheet__formula-entry, [data-u-comp="headerbar"]')).toHaveCount(0)
    const canvas = mobile.locator('[data-u-comp="render-canvas"]:visible').first()
    const rect = (await canvas.boundingBox())!
    const x = rect.x + 150
    const startY = rect.y + Math.min(450, rect.height - 50)
    const before = await mobile.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getScrollPosition('sheet-1'))
    const cdp = await context.newCDPSession(mobile)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: startY }] })
    for (const delta of [40, 80, 120, 160, 200]) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: startY - delta }] })
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await cdp.detach()
    await expect.poll(() => mobile.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getScrollPosition('sheet-1').sheetViewStartRow)).toBeGreaterThan(before.sheetViewStartRow)
    await expect.poll(() => mobile.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getSelectionControlCount())).toBe(0)
    await canvas.tap({ position: { x: 90, y: 80 } })
    await canvas.tap({ position: { x: 90, y: 80 } })
    await expect(mobile.locator('[data-u-comp="mobile-formula-bar"]')).toHaveCount(0)
    await mobile.getByRole('tab', { name: /第二张工作表/ }).tap()
    await expect.poll(() => mobile.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getActiveSheetId())).toBe(secondSheet)
    expect(await mobile.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue('sheet-1', 0, 0))).toBe('只读内容')
    expect(errors).toEqual([])
  } finally { await context.close(); await desktop.close() }
})
