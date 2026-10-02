import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

// Acceptance-only tests. No production feature or adapter is changed here.
const sheetId = 'budget-sheet'

async function open(page: Page, type: 'sheet' | 'word', room: string): Promise<void> {
  if (type === 'word') {
    await page.route(`**/api/v1/documents/${room}/access*`, route => route.fulfill({ json: {
      document: { id: room, title: '详情操作面板验收', type: 'document', collaborationGeneration: 1 },
      role: 'owner', user: { userId: `tester-${randomUUID()}`, userName: '面板验收' },
    } }))
  }
  await page.goto(`/collaborative-${type === 'sheet' ? 'sheet' : 'document'}/${room}`)
  await page.waitForFunction(type => type === 'sheet'
    ? !!window.__COLLABORATIVE_SHEET_E2E__ : !!window.__COLLABORATIVE_DOCUMENT_E2E__, type)
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute('data-status', 'connected')
}

async function prepareSelection(page: Page, type: 'sheet' | 'word'): Promise<void> {
  await page.evaluate(({ type, sheetId }) => {
    if (type === 'sheet') {
      const driver = window.__COLLABORATIVE_SHEET_E2E__!
      driver.setCellValue(sheetId, 1, 0, '面板验收文字')
    } else window.__COLLABORATIVE_DOCUMENT_E2E__!.setSelection(0, 4)
  }, { type, sheetId })
  if (type === 'sheet') {
    await page.mouse.click(120, 232)
  }
}

for (const [type, panels] of [
  ['sheet', ['开始', '插入', '公式', '数据', '视图']],
  ['word', ['开始', '插入']],
] as const) {
  for (const panel of panels) {
    test(`panel entry smoke: ${type} / ${panel} / every visible command`, async ({ page }) => {
      test.setTimeout(150_000)
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      await open(page, type, `panel-${randomUUID()}`)
      if (type === 'word') await page.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('面板验收正文\r第二段'))
      await prepareSelection(page, type)
      await page.getByRole('tab', { name: panel, exact: true }).click()
      const ids = await page.locator('[data-u-command]:visible').evaluateAll(elements =>
        [...new Set(elements.map(element => element.getAttribute('data-u-command')!).filter(Boolean))])
      const results: Array<{ id: string; label: string | null; status: string }> = []
      for (const id of ids) {
        await test.step(id, async () => {
          await page.keyboard.press('Escape')
          await prepareSelection(page, type)
          await page.getByRole('tab', { name: panel, exact: true }).click()
          const control = page.locator(`[data-u-command="${id}"]:visible`).first()
          if (await control.count() === 0) {
            results.push({ id, label: null, status: 'became-hidden-after-prior-action' })
            return
          }
          const label = await control.getAttribute('aria-label')
          if (await control.getAttribute('aria-disabled') === 'true' || await control.isDisabled()) {
            results.push({ id, label, status: 'disabled-by-native-context' })
            return
          }
          await expect.soft(control, id).toBeVisible()
          // File chooser controls are intentionally cancelled: real file upload
          // and object-store recovery have their own functional tests.
          await control.click({ timeout: 5000 })
          results.push({ id, label, status: 'clicked' })
          await page.keyboard.press('Escape')
          const cancel = page.getByRole('dialog').getByRole('button', { name: '取消', exact: true })
          if (await cancel.isVisible()) await cancel.click()
        })
      }
      await test.info().attach('visible-command-results', {
        body: JSON.stringify({ type, panel, results, errors }, null, 2), contentType: 'application/json',
      })
      expect(errors).toEqual([])
    })
  }
}

for (const type of ['sheet', 'word'] as const) {
  for (const [label, field] of [['粗体', 'bl'], ['斜体', 'it'], ['下划线', 'ul'], ['删除线', 'st']] as const) {
    test(`toolbar result and collaboration: ${type} / ${label}`, async ({ browser }) => {
      const a = await browser.newPage(), b = await browser.newPage()
      const room = `toolbar-result-${randomUUID()}`
      try {
        await open(a, type, room); await open(b, type, room)
        if (type === 'word') await a.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('面板验收正文'))
        await prepareSelection(a, type)
        await a.getByRole('tab', { name: '开始', exact: true }).click()
        await a.getByRole('toolbar', { name: '开始', exact: true }).getByRole('button', { name: label, exact: true }).click()
        const read = (page: Page) => page.evaluate(({ type, field, sheetId }) => type === 'sheet'
          ? window.__COLLABORATIVE_SHEET_E2E__!.getCellStyleData(sheetId, 1, 0)?.[field]
          : window.__COLLABORATIVE_DOCUMENT_E2E__!.getTextRuns().find(run => run.st === 0)?.ts?.[field], { type, field, sheetId })
        await expect.poll(() => read(a)).toBeTruthy()
        await expect.poll(async () => JSON.stringify(await read(b))).toBe(JSON.stringify(await read(a)))
        await b.reload()
        await b.waitForFunction(type => type === 'sheet' ? !!window.__COLLABORATIVE_SHEET_E2E__ : !!window.__COLLABORATIVE_DOCUMENT_E2E__, type)
        await expect.poll(async () => JSON.stringify(await read(b))).toBe(JSON.stringify(await read(a)))
      } finally { await a.close(); await b.close() }
    })
  }
}

test('Word native find/replace modifies text across peers and survives refresh', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `word-find-${randomUUID()}`
  try {
    await open(a, 'word', room); await open(b, 'word', room)
    await a.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('待替换甲 待替换甲'))
    await a.locator('.standalone-document canvas').first().click({ position: { x: 180, y: 180 } })
    await a.keyboard.press('Escape')
    const dialog = a.locator('[data-u-comp="find-replace-dialog"]')
    await expect.poll(async () => {
      await a.keyboard.press('Control+h')
      return dialog.isVisible()
    }, { timeout: 8000, intervals: [1000] }).toBe(true)
    await expect(dialog).toBeVisible()
    await dialog.getByPlaceholder('输入查找内容').fill('待替换甲')
    await dialog.getByPlaceholder('输入替换内容').fill('替换乙')
    await dialog.getByRole('button', { name: '查找', exact: true }).click()
    await dialog.getByRole('button', { name: '替换全部', exact: true }).click()
    await a.getByRole('button', { name: '确定', exact: true }).last().click()
    await expect.poll(() => b.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())).toBe('替换乙 替换乙\r\n')
    await b.reload()
    await b.waitForFunction(() => !!window.__COLLABORATIVE_DOCUMENT_E2E__)
    await expect.poll(() => b.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())).toBe('替换乙 替换乙\r\n')
  } finally { await a.close(); await b.close() }
})

test('sheet name-box address navigation has no runtime error', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await open(page, 'sheet', `namebox-${randomUUID()}`)
  const address = page.locator('[data-u-comp="defined-name"] input')
  await address.fill('A50')
  await address.press('Enter')
  await expect(address).toHaveValue('A50')
  await expect.poll(() => page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getScrollPosition('budget-sheet').sheetViewStartRow)).toBeGreaterThan(0)
  expect(errors).toEqual([])
})

for (const type of ['sheet', 'word'] as const) {
  test(`native font selectors and list results synchronize: ${type}`, async ({ browser }) => {
    const a = await browser.newPage(), b = await browser.newPage()
    const room = `native-font-${randomUUID()}`
    try {
      await open(a, type, room); await open(b, type, room)
      if (type === 'word') await a.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('原生字号字体测试\r第二段'))
      await prepareSelection(a, type)
      const ids = type === 'sheet'
        ? ['sheet.command.set-range-font-family', 'sheet.command.set-range-fontsize']
        : ['doc.command.set-inline-format-font-family', 'doc.command.set-inline-format-fontsize']
      for (const [index, value] of ['Courier New', '18'].entries()) {
        const input = a.locator(`[data-u-command="${ids[index]}"]:visible input`).first()
        await input.fill(value); await input.press('Enter')
      }
      const read = (page: Page) => page.evaluate(({ type, sheetId }) => type === 'sheet'
        ? window.__COLLABORATIVE_SHEET_E2E__!.getCellStyleData(sheetId, 1, 0)
        : window.__COLLABORATIVE_DOCUMENT_E2E__!.getTextRuns().find(run => run.st === 0)?.ts, { type, sheetId })
      await expect.poll(() => read(a)).toMatchObject({ ff: 'Courier New', fs: 18 })
      await expect.poll(() => read(b)).toMatchObject({ ff: 'Courier New', fs: 18 })
      if (type === 'word') {
        await a.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.setSelection(0, 4))
        await a.locator('[data-u-command="doc.command.bullet-list"]:visible .univer-toolbar-button-selector-main').first().click()
        // Native preset lists need not create an entry in document.lists.
        // The effective paragraph bullet is the actual observable result.
        await expect.poll(() => a.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getParagraphs().some(p => !!p.bullet))).toBe(true)
        await expect.poll(() => b.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getParagraphs()))
          .toEqual(await a.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getParagraphs()))
      }
      await b.reload()
      await b.waitForFunction(type => type === 'sheet' ? !!window.__COLLABORATIVE_SHEET_E2E__ : !!window.__COLLABORATIVE_DOCUMENT_E2E__, type)
      await expect.poll(() => read(b)).toMatchObject({ ff: 'Courier New', fs: 18 })
    } finally { await a.close(); await b.close() }
  })
}
