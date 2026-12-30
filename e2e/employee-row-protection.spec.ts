import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, test, type Browser, type Page } from '@playwright/test'
import ExcelJS from 'exceljs'
import { openDetailVersions, openSpreadsheetMoreActions } from './helpers/detail-actions'

test.skip(process.env.WEAVE_EMPLOYEE_PROTECTION_E2E !== 'true', 'Use verify:browser:employee-protection with identity/access mocks and the real editor.')
type Role = 'owner' | 'editor' | 'viewer'

async function open(browser: Browser, room: string, userId: string, role: Role, mobile = false) {
  const context = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {})
  const user = { userId, userName: userId }
  await context.route('**/api/v1/auth/me', route => route.fulfill({ json: { user } }))
  await context.route(`**/api/v1/documents/${room}/access`, route => route.fulfill({ json: {
    user, role, document: { id: room, type: 'spreadsheet', title: '一键防护验收', collaborationGeneration: 1 },
  } }))
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`/collaborative-sheet/${room}`)
  await page.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute('data-status', 'connected')
  return { page, errors, close: () => context.close() }
}

async function seed(page: Page): Promise<void> {
  await page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.setCellValues('sheet-1', 0, 0, [
    ['工号', '工号', '内容', '数值'],
    ['ignored', 'A001', '甲', 10],
    ['A001', 'B002', '乙', 20],
    ['ignored', 'A001', '丙', 30],
    ['ignored', '', '无归属', 40],
  ]))
}

async function configure(page: Page) {
  await openSpreadsheetMoreActions(page)
  await page.getByRole('menuitem', { name: '一键防护', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '一键防护', exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

async function enable(page: Page): Promise<void> {
  const dialog = await configure(page)
  await dialog.locator('.el-select__wrapper').click()
  await page.getByRole('option', { name: '工号（第2列）', exact: true }).click()
  await dialog.getByRole('button', { name: '开启一键防护', exact: true }).click()
  await expect(dialog).toContainText('已开启')
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
}

const permissions = (page: Page) => page.evaluate(() => {
  const d = window.__COLLABORATIVE_SHEET_E2E__!
  return [0, 1, 2, 3, 4, 10].map(row => ({ view: d.getCellViewable('sheet-1', row, 2), edit: d.getCellEditable('sheet-1', row, 2) }))
})

for (const mobile of [false, true]) test(`sheet header respects save permissions and desktop-only more actions (mobile=${mobile})`, async ({ browser }) => {
  test.setTimeout(120_000)
  const room = `sheet-actions-${randomUUID()}`
  const clients: Awaited<ReturnType<typeof open>>[] = []
  const releases: Array<() => void> = []
  const workbook = new ExcelJS.Workbook()
  workbook.addWorksheet('菜单导出').getCell('A1').value = '菜单导出验证'
  const exported = Buffer.from(await workbook.xlsx.writeBuffer())
  try {
    for (const role of ['owner', 'editor', 'viewer'] as const) {
      const client = await open(browser, room, role, role, mobile)
      clients.push(client)
      const { page } = client
      let saves = 0, lists = 0, exports = 0
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      releases.push(release)
      await page.route(`**/api/v1/documents/${room}/versions`, route => {
        if (route.request().method() === 'POST') {
          saves++
          const size = route.request().postDataBuffer()?.length ?? 0
          expect(size).toBeGreaterThan(0)
          return route.fulfill({ status: 201, json: { version: {
            id: `${role}-saved`, documentId: room, byteSize: size,
            createdAt: '2026-11-20T00:00:00.000Z', createdBy: { userId: role, userName: role },
          } } })
        }
        lists++
        return route.fulfill({ json: { versions: [] } })
      })
      await page.route(`**/api/v1/documents/${room}/export/xlsx?*`, async route => {
        expect(new URL(route.request().url()).searchParams.get('exportTicket')).toMatch(/^[0-9a-f-]{36}$/u)
        exports++
        await gate
        await route.fulfill({ body: exported, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
      })
      if (role === 'owner') await seed(page)
      const header = page.locator('.sheet-page__header')
      const save = header.getByRole('button', { name: '保存', exact: true })
      const more = header.getByRole('button', { name: '更多操作', exact: true })
      if (mobile) await expect(more).toHaveCount(0)
      else await expect(more).toBeVisible()
      for (const name of ['一键防护', '查看版本', '导出 XLSX']) {
        await expect(header.getByRole('button', { name, exact: true })).toHaveCount(0)
      }
      if (mobile || role === 'viewer') {
        await expect(save).toHaveCount(0)
      } else {
        const saveBox = await save.boundingBox(), moreBox = await more.boundingBox()
        expect(saveBox && moreBox && saveBox.x + saveBox.width <= moreBox.x).toBe(true)
        expect(Math.abs(saveBox!.y - moreBox!.y)).toBeLessThan(2)
        await save.click()
        await expect.poll(() => saves).toBe(1)
        await expect(save).toBeEnabled()
      }
      if (mobile) {
        expect(saves).toBe(0)
        expect(lists).toBe(0)
        expect(exports).toBe(0)
        expect(client.errors).toEqual([])
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        continue
      }
      await openSpreadsheetMoreActions(page)
      await expect(page.getByRole('menuitem', { name: '一键防护', exact: true })).toHaveCount(role === 'owner' ? 1 : 0)
      await expect(page.getByRole('menuitem', { name: '查看版本', exact: true })).toBeEnabled()
      await expect(page.getByRole('menuitem', { name: '导出 XLSX', exact: true })).toBeEnabled()
      if (role === 'owner') {
        await page.getByRole('menuitem', { name: '一键防护', exact: true }).click()
        const dialog = page.getByRole('dialog', { name: '一键防护', exact: true })
        await expect(dialog).toBeVisible()
        await dialog.getByRole('button', { name: '关闭', exact: true }).click()
      } else {
        await more.click()
      }
      await openDetailVersions(page, 'spreadsheet')
      await expect(page.getByText('暂无已保存版本')).toBeVisible()
      expect(lists).toBe(1)
      await page.locator('.el-drawer__close-btn').click()
      const downloadPromise = page.waitForEvent('download')
      await openSpreadsheetMoreActions(page)
      await page.getByRole('menuitem', { name: '导出 XLSX', exact: true }).click()
      await expect.poll(() => exports).toBe(1)
      await openSpreadsheetMoreActions(page)
      await expect(page.getByRole('menuitem', { name: '导出中…', exact: true })).toBeDisabled()
      await expect(page.getByRole('menuitem', { name: '查看版本', exact: true })).toBeEnabled()
      await more.click()
      release()
      const download = await downloadPromise
      expect(download.suggestedFilename()).toBe('一键防护验收.xlsx')
      expect(await readFile((await download.path())!)).toEqual(exported)
      await openSpreadsheetMoreActions(page)
      await expect(page.getByRole('menuitem', { name: '导出 XLSX', exact: true })).toBeEnabled()
      await more.click()
      if (role === 'owner') {
        await page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.disconnect())
        await expect(page.getByTestId('collaboration-connection')).toHaveAttribute('data-status', 'disconnected')
        await openSpreadsheetMoreActions(page)
        await expect(page.getByRole('menuitem', { name: '一键防护', exact: true })).toBeDisabled()
        await more.click()
        await page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.reconnect())
        await expect(page.getByTestId('collaboration-connection')).toHaveAttribute('data-status', 'connected')
      }
      expect(saves).toBe(role === 'viewer' ? 0 : 1)
      expect(exports).toBe(1)
      expect(client.errors).toEqual([])
      await page.screenshot({ path: test.info().outputPath(`${role}.png`) })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
  } finally {
    for (const release of releases) release()
    for (const client of clients) await client.close()
  }
})

// Sample the empty right-hand interior of each cell, excluding text, borders and selection.
// Assert the actual canvas on both device modes rather than a facade/config getter.
const shadows = async (page: Page) => {
  // The E2E model can be ready before the reloaded editor canvas is attached.
  await expect(page.locator('canvas[id^="univer-sheet-main-canvas"]')).toBeVisible()
  return page.evaluate(() => {
    const d = window.__COLLABORATIVE_SHEET_E2E__!
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[id^="univer-sheet-main-canvas"]')
    const context = canvas?.getContext('2d')
    if (!canvas || !context) throw new Error('Missing sheet canvas')
    const bounds = canvas.getBoundingClientRect()
    const scaleX = canvas.width / bounds.width, scaleY = canvas.height / bounds.height
    return [[0, 2], [1, 2], [2, 2], [3, 2], [1, 1], [10, 2]].map(([row, column]) => {
      const rect = d.getCellRenderRect('sheet-1', row!, column!)
      const width = Math.floor(16 * scaleX), height = Math.floor((rect.height - 8) * scaleY)
      const x = Math.floor((rect.x + rect.width - 20) * scaleX), y = Math.floor((rect.y + 4) * scaleY)
      if (x < 0 || y < 0 || x + width > canvas.width || y + height > canvas.height || height < 1) throw new Error('Shadow sample is outside the visible cell')
      const { data } = context.getImageData(x, y, width, height)
      let ink = 0
      for (let i = 0; i < data.length; i += 4) {
        const onWhite = 255 - (255 - Math.min(data[i]!, data[i + 1]!, data[i + 2]!)) * data[i + 3]! / 255
        if (onWhite < 245) ink++
      }
      return ink / (width * height) > 0.05
    })
  })
}

for (const mobile of [false, true]) test(`native row masking, duplicate IDs, collaboration, reload and disable (mobile=${mobile})`, async ({ browser }) => {
  const room = `employee-${randomUUID()}`
  // The owner manages protection on desktop. Mobile collaborators still enforce it.
  const owner = await open(browser, room, 'owner', 'owner')
  let alice: Awaited<ReturnType<typeof open>> | undefined, bob: typeof alice
  try {
    await seed(owner.page)
    alice = await open(browser, room, 'A001', 'editor', mobile)
    bob = await open(browser, room, 'B002', 'editor', mobile)
    if (!mobile) {
      await openSpreadsheetMoreActions(alice.page)
      await expect(alice.page.getByRole('menuitem', { name: '一键防护', exact: true })).toHaveCount(0)
      await openSpreadsheetMoreActions(alice.page)
    }
    await enable(owner.page)
    await expect.poll(() => permissions(alice!.page)).toEqual([
      { view: true, edit: false }, { view: true, edit: true }, { view: false, edit: false },
      { view: true, edit: true }, { view: false, edit: false }, { view: false, edit: false },
    ])
    await expect.poll(() => permissions(bob!.page)).toEqual([
      { view: true, edit: false }, { view: false, edit: false }, { view: true, edit: true },
      { view: false, edit: false }, { view: false, edit: false }, { view: false, edit: false },
    ])
    expect(await permissions(owner.page)).toEqual(Array.from({ length: 6 }, () => ({ view: true, edit: true })))
    expect(await alice.page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getCellEditable('sheet-1', 1, 1))).toBe(false)
    await expect.poll(() => shadows(owner.page)).toEqual([false, false, false, false, false, false])
    await expect.poll(() => shadows(alice!.page)).toEqual([true, false, true, false, true, true])
    await expect.poll(() => shadows(bob!.page)).toEqual([true, true, false, true, true, true])
    if (mobile) {
      const page = alice.page
      const canvas = page.locator('canvas[id^="univer-sheet-main-canvas"]')
      const entry = page.getByRole('button', { name: '点击编辑所选单元格' })
      const bar = page.locator('[data-u-comp="mobile-formula-bar"]')
      // C3 belongs to B002. C2 belongs to the current user.
      for (const row of [2, 1]) {
        const cell = await page.evaluate(index =>
          window.__COLLABORATIVE_SHEET_E2E__!.getCellRenderRect('sheet-1', index, 2), row)
        await canvas.tap({ position: { x: cell.x + cell.width / 2, y: cell.y + cell.height / 2 } })
        await entry.tap()
        if (row === 2) await expect(bar).toHaveCount(0)
        else await bar.getByRole('button', { name: '取消', exact: true }).tap()
      }
    }
    await alice.page.evaluate(() => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.setCellValue('sheet-1', 1, 2, '甲修改'); d.setCellValue('sheet-1', 3, 2, '丙修改')
      d.setCellValue('sheet-1', 2, 2, '越权修改'); d.setCellValue('sheet-1', 1, 1, 'B002')
      d.setCellValue('sheet-1', 0, 1, '改表头')
    })
    await bob.page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.setCellValue('sheet-1', 2, 2, '乙修改'))
    await expect.poll(() => owner.page.evaluate(() => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      return [d.getCellValue('sheet-1', 1, 2), d.getCellValue('sheet-1', 2, 2), d.getCellValue('sheet-1', 3, 2), d.getCellValue('sheet-1', 1, 1), d.getCellValue('sheet-1', 0, 1)]
    })).toEqual(['甲修改', '乙修改', '丙修改', 'A001', '工号'])
    await alice.page.reload()
    await alice.page.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
    await expect.poll(() => permissions(alice!.page)).toEqual([
      { view: true, edit: false }, { view: true, edit: true }, { view: false, edit: false },
      { view: true, edit: true }, { view: false, edit: false }, { view: false, edit: false },
    ])
    await expect.poll(() => shadows(alice!.page)).toEqual([true, false, true, false, true, true])
    await owner.page.screenshot({ path: test.info().outputPath('owner.png') })
    await alice.page.screenshot({ path: test.info().outputPath('employee.png') })
    const dialog = await configure(owner.page)
    await expect(dialog).toContainText('已开启')
    await dialog.getByRole('button', { name: '关闭一键防护', exact: true }).click()
    await expect(dialog).toContainText('未开启')
    await expect.poll(() => permissions(alice!.page)).toEqual(Array.from({ length: 6 }, () => ({ view: true, edit: true })))
    await expect.poll(() => owner.page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getPermissionRules().length)).toBe(0)
    expect(owner.errors).toEqual([]); expect(alice.errors).toEqual([]); expect(bob.errors).toEqual([])
  } finally { await alice?.close(); await bob?.close(); await owner.close() }
})

test('first-row validation, unsafe merges, duplicates and safe horizontal merges use the actual dialog', async ({ browser }) => {
  const owner = await open(browser, `employee-validation-${randomUUID()}`, 'owner', 'owner')
  try {
    await seed(owner.page)
    await owner.page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.setCellValue('sheet-1', 0, 1, '  '))
    let dialog = await configure(owner.page)
    await expect(dialog.getByRole('alert')).toContainText('B1')
    await expect(dialog.getByRole('button', { name: '开启一键防护', exact: true })).toHaveCount(0)
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await owner.page.evaluate(() => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.setCellValue('sheet-1', 0, 1, '工号'); d.mergeCells('sheet-1', 1, 2, 2, 1)
    })
    dialog = await configure(owner.page)
    await expect(dialog.getByRole('alert')).toContainText('C2:C3')
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await owner.page.evaluate(() => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.unmergeCells('sheet-1', 1, 2, 2, 1); d.mergeCells('sheet-1', 1, 2, 1, 2)
    })
    await enable(owner.page)
    expect(await owner.page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getMergedRanges('sheet-1'))).toContainEqual({ startRow: 1, endRow: 1, startColumn: 2, endColumn: 3 })
    expect(owner.errors).toEqual([])
  } finally { await owner.close() }
})

test('owner structure and identity mutations, mixed paste and native rule deletion are blocked until disable; ordinary undo still works', async ({ browser }) => {
  const owner = await open(browser, `employee-guard-${randomUUID()}`, 'owner', 'owner')
  try {
    await seed(owner.page)
    await enable(owner.page)
    const outcome = await owner.page.evaluate(async () => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!, s = 'sheet-1'
      const before = d.getRowCount(s), columns = d.getColumnCount(s)
      d.insertRows(s, 1, 1); d.deleteRows(s, 1, 1); d.moveRows(s, 1, 1, 5)
      d.insertColumns(s, 1, 1); d.deleteColumns(s, 1, 1)
      let sortRejected = false
      try { d.sortRange(s, 1, 0, 4, 4, 1, true, false) } catch (error) {
        if (!(error instanceof Error) || error.message !== 'Spreadsheet range sort failed.') throw error
        sortRejected = true
      }
      d.setCellValue(s, 1, 1, 'CHANGED')
      d.mergeCells(s, 1, 2, 2, 1)
      const deleted = await d.deletePermissionRule(d.getPermissionRules()[0]!.permissionId)
      const paste = await d.copyRange(s, { startRow: 2, endRow: 2, startColumn: 0, endColumn: 2 }, s, { startRow: 1, endRow: 1, startColumn: 0, endColumn: 0 })
      return { before, after: d.getRowCount(s), columns, afterColumns: d.getColumnCount(s), deleted, paste, sortRejected,
        employee: d.getCellValue(s, 1, 1), rules: d.getPermissionRules().length, merges: d.getMergedRanges(s) }
    })
    expect(outcome.after).toBe(outcome.before); expect(outcome.afterColumns).toBe(outcome.columns)
    expect(outcome).toMatchObject({ employee: 'A001', deleted: false, paste: false, sortRejected: true, rules: 6, merges: [] })
    await owner.page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.setCellValue('sheet-1', 1, 2, '正常编辑'))
    await owner.page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.undoShared())
    await expect.poll(() => owner.page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue('sheet-1', 1, 2))).toBe('甲')
    const dialog = await configure(owner.page)
    await dialog.getByRole('button', { name: '关闭一键防护', exact: true }).click()
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await owner.page.evaluate(() => { const d = window.__COLLABORATIVE_SHEET_E2E__!; d.setCellValue('sheet-1', 1, 1, 'CHANGED'); d.insertRows('sheet-1', 1, 1) })
    expect(await owner.page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getRowCount('sheet-1'))).toBe(outcome.before + 1)
    expect(owner.errors).toEqual([])
  } finally { await owner.close() }
})

test('late viewer and unassigned editor get only their permitted content, not a role upgrade', async ({ browser }) => {
  const room = `employee-viewer-${randomUUID()}`, owner = await open(browser, room, 'owner', 'owner')
  let viewer: Awaited<ReturnType<typeof open>> | undefined, stranger: typeof viewer
  try {
    await seed(owner.page); await enable(owner.page)
    viewer = await open(browser, room, 'A001', 'viewer')
    stranger = await open(browser, room, 'stranger', 'editor')
    await expect.poll(() => permissions(viewer!.page)).toEqual([
      { view: true, edit: false }, { view: true, edit: false }, { view: false, edit: false },
      { view: true, edit: false }, { view: false, edit: false }, { view: false, edit: false },
    ])
    await expect.poll(() => permissions(stranger!.page)).toEqual([
      { view: true, edit: false }, ...Array.from({ length: 5 }, () => ({ view: false, edit: false })),
    ])
    expect(owner.errors).toEqual([]); expect(viewer.errors).toEqual([]); expect(stranger.errors).toEqual([])
  } finally { await viewer?.close(); await stranger?.close(); await owner.close() }
})

test('enable revalidates changed headers instead of trusting an old dropdown snapshot', async ({ browser }) => {
  const room = `employee-revalidate-${randomUUID()}`, owner = await open(browser, room, 'owner', 'owner')
  let second: Awaited<ReturnType<typeof open>> | undefined
  try {
    await seed(owner.page)
    second = await open(browser, room, 'owner', 'owner')
    const dialog = await configure(owner.page)
    await dialog.locator('.el-select__wrapper').click()
    await owner.page.getByRole('option', { name: '工号（第2列）', exact: true }).click()
    await second.page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.setCellValue('sheet-1', 0, 1, ''))
    await expect.poll(() => owner.page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue('sheet-1', 0, 1))).toBe('')
    await dialog.getByRole('button', { name: '开启一键防护', exact: true }).click()
    await expect(dialog.getByRole('alert')).toContainText('表头为空')
    expect(await owner.page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getPermissionRules())).toEqual([])
    expect(owner.errors).toEqual([]); expect(second.errors).toEqual([])
  } finally { await second?.close(); await owner.close() }
})

test('a protected worksheet does not block ordinary edits or row insertion in another worksheet', async ({ browser }) => {
  const owner = await open(browser, `employee-scope-${randomUUID()}`, 'owner', 'owner')
  try {
    await seed(owner.page)
    const otherId = await owner.page.evaluate(() => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!, id = d.insertSheet('普通工作表')
      d.setActiveSheet('sheet-1')
      return id
    })
    await enable(owner.page)
    const values = await owner.page.evaluate(otherId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.setActiveSheet(otherId)
      const count = d.getRowCount(otherId)
      d.setCellValue(otherId, 0, 0, '普通编辑'); d.insertRows(otherId, 0, 1)
      return { count, rows: d.getRowCount(otherId), value: d.getCellValue(otherId, 1, 0) }
    }, otherId)
    expect(values.rows).toBe(values.count + 1); expect(values.value).toBe('普通编辑')
    expect(owner.errors).toEqual([])
  } finally { await owner.close() }
})

test('hundreds of employee rules initialize in the native editor and synchronize to a late member', async ({ browser }) => {
  test.setTimeout(120_000)
  const room = `employee-batch-${randomUUID()}`, owner = await open(browser, room, 'owner', 'owner')
  let member: Awaited<ReturnType<typeof open>> | undefined
  try {
    await owner.page.evaluate(() => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.setCellValues('sheet-1', 0, 0, [['工号', '内容'], ...Array.from({ length: 300 }, (_, index) => [`U${index + 1}`, `数据${index + 1}`])])
    })
    const dialog = await configure(owner.page)
    await dialog.locator('.el-select__wrapper').click()
    await owner.page.getByRole('option', { name: '工号', exact: true }).click()
    const start = Date.now()
    await dialog.getByRole('button', { name: '开启一键防护', exact: true }).click()
    await expect(dialog).toContainText('已开启')
    await expect.poll(() => owner.page.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getPermissionRules().length)).toBe(602)
    const enabledMs = Date.now() - start
    member = await open(browser, room, 'U1', 'editor')
    await expect.poll(() => member!.page.evaluate(() => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      return [d.getCellViewable('sheet-1', 1, 1), d.getCellEditable('sheet-1', 1, 0), d.getCellViewable('sheet-1', 2, 1)]
    })).toEqual([true, false, false])
    console.log(`300 unique employees, 602 native rules: owner UI enable ${enabledMs} ms on this test machine.`)
    expect(owner.errors).toEqual([]); expect(member.errors).toEqual([])
  } finally { await member?.close(); await owner.close() }
})
