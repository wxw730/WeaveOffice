import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

async function open(page: Page, key: string, kind: 'sheet' | 'document'): Promise<void> {
  if (kind === 'document') {
    await page.route(`**/api/v1/documents/${key}/access*`, route => route.fulfill({ json: {
      document: { id: key, title: 'Windows 字体回归', type: 'document', collaborationGeneration: 1 },
      role: 'owner', user: { userId: 'font-test', userName: '字体测试' },
    } }))
  }
  await page.goto(`/collaborative-${kind}/${key}`)
  await page.waitForFunction(kind => kind === 'sheet'
    ? !!window.__COLLABORATIVE_SHEET_E2E__ : !!window.__COLLABORATIVE_DOCUMENT_E2E__, kind)
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute('data-status', 'connected')
}

async function chooseFont(page: Page, kind: 'sheet' | 'document', value: string): Promise<void> {
  const command = kind === 'sheet' ? 'sheet.command.set-range-font-family' : 'doc.command.set-inline-format-font-family'
  const control = page.locator(`[data-u-command="${command}"]:visible`).first()
  await expect(control).toBeVisible()
  const box = await control.boundingBox()
  if (!box) throw new Error('Font control has no bounding box')
  await control.click({ position: { x: box.width - 8, y: box.height / 2 } })
  // Both the original native list and the added Windows names must be present.
  for (const name of ['Arial', '华文楷体', '楷体', 'KaiTi', '仿宋', 'Calibri', 'Microsoft YaHei']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(1)
  }
  await page.getByRole('button', { name: value, exact: true }).click()
}

test('Windows font selection in Sheets synchronizes and survives reload without changing cell text', async ({ browser }) => {
  const key = `windows-font-sheet-${randomUUID()}`
  const a = await browser.newPage(), b = await browser.newPage()
  const errors: string[] = []
  a.on('pageerror', error => errors.push(error.message)); b.on('pageerror', error => errors.push(error.message))
  const font = (page: Page) => page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getCellStyleData('budget-sheet', 0, 0)?.ff)
  try {
    await open(a, key, 'sheet'); await open(b, key, 'sheet')
    await a.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.setCellValue('budget-sheet', 0, 0, 'Windows 楷体正文'))
    const nameBox = a.locator('[data-u-comp="defined-name"] input')
    await nameBox.fill('A1'); await nameBox.press('Enter'); await a.keyboard.press('Escape')
    for (const family of ['楷体', 'KaiTi', '仿宋', 'Calibri']) {
      await chooseFont(a, 'sheet', family)
      await expect.poll(() => font(a)).toBe(family)
      await expect.poll(() => font(b)).toBe(family)
    }
    await b.reload(); await b.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
    await expect.poll(() => font(b)).toBe('Calibri')
    expect(await b.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue('budget-sheet', 0, 0))).toBe('Windows 楷体正文')
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})

test('Windows font selection in Word synchronizes and survives reload', async ({ browser }) => {
  const key = `windows-font-word-${randomUUID()}`
  const a = await browser.newPage(), b = await browser.newPage()
  const errors: string[] = []
  a.on('pageerror', error => errors.push(error.message)); b.on('pageerror', error => errors.push(error.message))
  const font = (page: Page) => page.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getTextRuns().find(run => run.st === 0)?.ts?.ff)
  try {
    await open(a, key, 'document'); await open(b, key, 'document')
    await a.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('Windows 字体正文'))
    for (const family of ['楷体', 'KaiTi', '仿宋', 'Calibri']) {
      await a.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.setSelection(0, 7))
      await chooseFont(a, 'document', family)
      await expect.poll(() => font(a)).toBe(family)
      await expect.poll(() => font(b)).toBe(family)
    }
    await b.reload(); await b.waitForFunction(() => !!window.__COLLABORATIVE_DOCUMENT_E2E__)
    await expect.poll(() => font(b)).toBe('Calibri')
    expect(await b.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())).toContain('Windows 字体正文')
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})

test('native mobile Sheets font options include Windows fonts and apply them', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  try {
    await open(page, `windows-font-mobile-${randomUUID()}`, 'sheet')
    await page.getByRole('button', { name: '打开表格工具', exact: true }).tap()
    await page.getByRole('tab', { name: '样式', exact: true }).tap()
    await page.getByRole('button', { name: /^字体/u }).tap()
    for (const family of ['楷体', 'KaiTi', 'Calibri', 'Arial']) {
      await expect(page.getByRole('button', { name: family, exact: true })).toHaveCount(1)
    }
    await page.getByRole('button', { name: '楷体', exact: true }).tap()
    await expect.poll(() => page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getCellStyleData('budget-sheet', 0, 0)?.ff)).toBe('楷体')
  } finally { await context.close() }
})
