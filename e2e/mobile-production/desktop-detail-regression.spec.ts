import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

async function open(page: Page, type: 'spreadsheet' | 'document', room = `acceptance-production-${randomUUID()}`, role: 'owner' | 'viewer' = 'owner'): Promise<void> {
  await page.route('**/runtime-config.json', route => route.fulfill({ json: {
    collaboration: { webSocketUrl: 'ws://127.0.0.1:1236/collaboration', roomIdleTimeoutMinutes: 3 },
  } }))
  const user = { userId: 'production-acceptance', userName: '生产包验收' }
  await page.route('**/api/v1/auth/me', route => route.fulfill({ json: { user } }))
  await page.route(`**/api/v1/documents/${room}/access*`, route => route.fulfill({ json: {
    document: { id: room, title: '桌面详情生产包验收', type, collaborationGeneration: 1 }, role, user,
  } }))
  await page.goto(`/collaborative-${type === 'spreadsheet' ? 'sheet' : 'document'}/${room}`)
  await page.waitForFunction(type => type === 'document' ? !!window.__COLLABORATIVE_DOCUMENT_E2E__ : !!window.__COLLABORATIVE_SHEET_E2E__, type)
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute('data-status', 'connected')
}

test('production floating image drag and dimension replay keep pixel sizes without viewer permission errors', async ({ browser }) => {
  const a = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const b = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const room = `production-images-${randomUUID()}`
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  try {
    await open(a, 'spreadsheet', room); await open(b, 'spreadsheet', room, 'viewer')
    const sheetId = await a.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getSheetIds()[0]!)
    const id = await a.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.insertFloatingImage(sheetId, 3, 3, 240, 120), sheetId)
    const layout = (page: Page) => page.evaluate(({ sheetId, id }) => window.__COLLABORATIVE_SHEET_E2E__!.getFloatingImageLayout(sheetId, id), { sheetId, id })
    await expect.poll(() => layout(b)).toMatchObject({ rendered: { width: 240, height: 120 } })
    const image = await layout(a)
    const box = await a.locator('.standalone-spreadsheet canvas[id^="univer-sheet-main-canvas_"]').boundingBox()
    expect(image?.rendered).toBeTruthy(); expect(box).toBeTruthy()
    const start = { x: box!.x + image!.rendered!.left + 80, y: box!.y + image!.rendered!.top + 40 }
    await a.mouse.move(start.x, start.y); await a.mouse.down()
    await a.mouse.move(start.x + 50, start.y + 30, { steps: 8 }); await a.mouse.up()
    await expect.poll(async () => (await layout(a))?.model.left).not.toBe(image!.model.left)
    await expect.poll(async () => (await layout(b))?.model).toEqual((await layout(a))!.model)
    await a.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!; d.setRowHeight(sheetId, 0, 60, 12); d.setColumnWidth(sheetId, 0, 120, 12)
    }, sheetId)
    for (const page of [a, b]) await expect.poll(() => layout(page)).toMatchObject({
      model: { width: 240, height: 120 }, rendered: { width: 240, height: 120 },
    })
    await b.reload(); await b.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
    await expect.poll(() => layout(b)).toMatchObject({ model: { width: 240, height: 120 }, rendered: { width: 240, height: 120 } })
    await a.evaluate(({ sheetId, id }) => window.__COLLABORATIVE_SHEET_E2E__!.removeFloatingImage(sheetId, id), { sheetId, id })
    await expect.poll(() => layout(b)).toBeNull()
    await expect(b.getByText('该范围已被保护，目前无编辑权限。如需编辑，请联系创建者。', { exact: true })).toHaveCount(0)
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})

test('production desktop sheet name-box scroll works after a Word-to-Sheet switch', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await open(page, 'document')
  await open(page, 'spreadsheet')
  const input = page.locator('[data-u-comp="defined-name"] input')
  await input.fill('A50'); await input.press('Enter')
  await expect.poll(() => page.evaluate(() => {
    const d = window.__COLLABORATIVE_SHEET_E2E__!
    return d.getScrollPosition(d.getSheetIds()[0]!).sheetViewStartRow
  })).toBeGreaterThan(0)
  expect(errors).toEqual([])
})

test('production desktop Word native find-replace entry becomes usable', async ({ page }) => {
  await open(page, 'document')
  await page.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('查找替换验收文本'))
  await page.locator('.standalone-document canvas').first().click({ position: { x: 180, y: 180 } })
  await page.keyboard.press('Escape')
  await expect.poll(async () => {
    await page.keyboard.press('Control+h')
    return page.locator('[data-u-comp="find-replace-dialog"]').isVisible()
  }, { timeout: 10000, intervals: [1000] }).toBe(true)
})

test('production Word native zoom and fullscreen preserve content and independent peer views', async ({ browser }) => {
  const a = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const b = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const room = `production-word-view-${randomUUID()}`
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  try {
    await open(a, 'document', room)
    await a.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('生产资源原生视图验收'))
    await open(b, 'document', room, 'viewer')
    const read = (page: Page) => page.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())
    await expect.poll(() => read(b)).toContain('生产资源原生视图验收')
    const before = await read(a)
    for (const page of [a, b]) await page.getByRole('tab', { name: '视图', exact: true }).click()
    await a.getByRole('button', { name: '缩放', exact: true }).click()
    await a.getByText('150%', { exact: true }).click()
    await expect(a.getByRole('textbox', { name: '缩放', exact: true })).toHaveValue('150%')
    await expect(b.getByRole('textbox', { name: '缩放', exact: true })).toHaveValue('100%')
    await b.getByRole('button', { name: '缩放', exact: true }).click()
    await b.getByText('80%', { exact: true }).click()
    await expect(b.getByRole('textbox', { name: '缩放', exact: true })).toHaveValue('80%')
    for (const page of [a, b]) {
      await page.getByRole('button', { name: '全屏', exact: true }).click()
      await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true)
      await page.evaluate(() => document.exitFullscreen())
      await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false)
      expect(await read(page)).toBe(before)
    }
    await a.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('继续协同'))
    await expect.poll(() => read(b)).toContain('继续协同')
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})
