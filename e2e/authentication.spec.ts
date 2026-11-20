import { expect, test, type Page } from '@playwright/test'
import { openDetailVersions, openSpreadsheetMoreActions } from './helpers/detail-actions'
import { cleanupDatabaseTestUsers } from '../scripts/test-database-fixtures.js'
import { randomUUID } from 'node:crypto'
import { loadEnvFile } from 'node:process'
import ExcelJS from 'exceljs'

import {
  createMySqlAuthenticationService,
  SESSION_COOKIE_NAME,
} from '@weaveoffice/auth'
import {
  createMySqlDatabase,
  readDatabaseConfig,
} from '@weaveoffice/database'
import { createDocxImporter } from '@weaveoffice/document-import'
import { createDocxFixture } from '../packages/document-import/test/docx-fixture'

test.skip(
  process.env.WEAVE_AUTH_E2E !== 'true',
  'Product authentication stack is verified by verify:browser:auth.',
)

async function createBrowserImportFile(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const worksheet = workbook.addWorksheet('导入数据')
  worksheet.addRow(['项目', '单价', '数量', '金额'])
  worksheet.addRow(['浏览器测试', 9, 3, { formula: 'B2*C2', result: 27 }])
  worksheet.getCell('D2').numFmt = '¥#,##0.00'
  const data = await workbook.xlsx.writeBuffer()
  return Buffer.from(data as unknown as ArrayBuffer)
}

async function followDocumentWindow(page: Page, action: () => Promise<unknown>): Promise<void> {
  const [detail] = await Promise.all([page.waitForEvent('popup'), action()])
  await detail.waitForURL(/\/collaborative-(?:sheet|document)\//u)
  await expect(page).toHaveURL(/\/$/u)
  const path = new URL(detail.url()).pathname
  await detail.close()
  // Keep this long editor/auth regression on its original fixture page after
  // separately asserting that the real list opened an independent document tab.
  await page.goto(path)
}

test('login cookie protects the document route and authenticates WebSocket access', async ({
  context,
  page,
}) => {
  test.setTimeout(150_000)
  await page.goto('/collaborative-sheet/demo')
  await expect(page).toHaveURL(/\/login\?redirect=/)
  await expect(page.getByRole('heading', { name: '登录' })).toBeVisible()
  const activeErrorMessage = page
    .locator('.el-message--error:not(.el-message-fade-leave-active)')
    .last()

  await page.getByRole('button', { name: '没有账号？创建一个' }).click()
  await page.getByRole('button', { name: '创建账号', exact: true }).click()
  await expect(activeErrorMessage).toContainText('请输入用户名')
  await page.getByLabel('用户名').fill('表单校验用户')
  await page.getByRole('button', { name: '创建账号', exact: true }).click()
  await expect(activeErrorMessage).toContainText('请输入工号')
  await page.getByLabel('工号').fill('invalid user')
  await page.getByRole('button', { name: '创建账号', exact: true }).click()
  await expect(activeErrorMessage).toContainText('工号格式不正确')
  await page.getByLabel('工号').fill('validation')
  await page.getByRole('button', { name: '创建账号', exact: true }).click()
  await expect(activeErrorMessage).toContainText('请输入密码')
  await page.getByLabel('密码').fill('short')
  await page.getByRole('button', { name: '创建账号', exact: true }).click()
  await expect(activeErrorMessage).toContainText('密码长度不足')
  await page.getByRole('button', { name: '已有账号？返回登录' }).click()

  await page.getByLabel('工号').fill('local')
  await page.getByLabel('密码').fill('wrong-password')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(activeErrorMessage).toContainText('登录失败')
  await expect(activeErrorMessage).toContainText(
    '工号或密码不正确，请重新输入。',
  )
  await page.getByLabel('密码').fill('weaveoffice-local')
  await page.getByRole('button', { name: '登录', exact: true }).click()

  await expect(page).toHaveURL(/\/collaborative-sheet\/demo$/)
  await expect(page.getByText('Local Developer')).toBeVisible()
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute(
    'data-status',
    'connected',
  )
  await expect(
    page
      .locator('.sheet-page__header')
      .getByTestId('collaboration-connection'),
  ).toBeVisible()
  await expect(
    page.locator('.standalone-spreadsheet > .presence-bar'),
  ).toHaveCount(0)
  await expect(page.locator('.sheet-page__document')).toHaveText(
    'CebOffice Demo',
  )

  await page
    .locator('.sheet-page__header')
    .getByRole('button', { name: '保存', exact: true })
    .click()
  await expect(page.locator('.el-message--success')).toContainText(
    '当前内容已保存为新版本',
  )
  await openDetailVersions(page, 'spreadsheet')
  const spreadsheetVersionDrawer = page.getByRole('dialog', {
    name: '文档版本',
    exact: true,
  })
  const newestSpreadsheetVersion = spreadsheetVersionDrawer
    .locator('.el-timeline-item')
    .first()
  await expect(newestSpreadsheetVersion).toContainText('Local Developer')
  await newestSpreadsheetVersion
    .getByRole('button', { name: '删除', exact: true })
    .click()
  await page
    .getByRole('dialog', { name: '删除文档版本' })
    .getByRole('button', { name: '确定删除', exact: true })
    .click()
  await expect(newestSpreadsheetVersion).toHaveCount(0)
  await page.keyboard.press('Escape')

  const secondPage = await context.newPage()
  const thirdPage = await context.newPage()
  await Promise.all([
    secondPage.goto('/collaborative-sheet/demo'),
    thirdPage.goto('/collaborative-sheet/demo'),
  ])
  await Promise.all(
    [secondPage, thirdPage].map(async (currentPage) => {
      await expect(
        currentPage.getByTestId('collaboration-connection'),
      ).toHaveAttribute('data-status', 'connected')
    }),
  )

  for (const currentPage of [page, secondPage, thirdPage]) {
    await expect(
      currentPage.getByTestId('collaboration-user-count'),
    ).toHaveText('1 人在线')
    await expect(
      currentPage.locator('.presence-bar__avatar').first(),
    ).toHaveAttribute('title', /3 个窗口/)
  }

  await secondPage.close()
  await thirdPage.close()

  await page.goto('/')
  await expect(page.getByRole('heading', { name: '我的文档' })).toBeVisible()
  await page.route(
    '**/api/v1/auth/me',
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 500))
      await route.continue()
    },
    { times: 1 },
  )
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.getByText('登录后使用文档工作台')).toHaveCount(0)
  await expect(page.locator('.workspace-initializing')).toBeVisible()
  await expect(page.getByRole('heading', { name: '我的文档' })).toBeVisible()
  const demoDocument = page
    .locator('.document-card')
    .filter({ has: page.getByRole('link', { name: 'CebOffice Demo' }) })
  await expect(demoDocument).toBeVisible()
  const demoDocumentId = await demoDocument
    .locator('[data-document-id]')
    .getAttribute('data-document-id')
  expect(demoDocumentId).toBeTruthy()
  const stableDemoDocument = page.locator('.document-card').filter({
    has: page.locator(`[data-document-id="${demoDocumentId}"]`),
  })

  let activeDocumentListRequests = 0
  const activeDocumentListPattern =
    '**/api/v1/documents?status=active'
  await page.route(activeDocumentListPattern, async (route) => {
    activeDocumentListRequests += 1
    await route.continue()
  })
  await page
    .getByRole('menuitem', { name: '我参与的', exact: true })
    .click()
  await expect.poll(() => activeDocumentListRequests).toBe(1)
  await page
    .getByRole('menuitem', { name: '我的文档', exact: true })
    .click()
  await expect.poll(() => activeDocumentListRequests).toBe(2)
  await page.unroute(activeDocumentListPattern)
  await expect(stableDemoDocument).toBeVisible()

  await page.route(
    activeDocumentListPattern,
    (route) => route.abort('failed'),
    { times: 1 },
  )
  await page
    .getByRole('menuitem', { name: '我的文档', exact: true })
    .click()
  const homeErrorMessage = page.locator('.el-message--error')
  await expect(homeErrorMessage).toContainText('服务连接失败')
  await followDocumentWindow(page, () => stableDemoDocument
    .getByRole('link', { name: 'CebOffice Demo' })
    .click())
  await expect(page).toHaveURL(/\/collaborative-sheet\/demo$/)
  await expect(homeErrorMessage).toHaveCount(0)
  await page.goto('/')
  await expect(stableDemoDocument).toBeVisible()

  await stableDemoDocument.getByRole('button', { name: '重命名' }).click()
  await stableDemoDocument
    .getByLabel('文档名称')
    .fill('WeaveOffice Browser Rename')
  await stableDemoDocument.getByRole('button', { name: '保存' }).click()
  await expect(
    stableDemoDocument.getByRole('link', {
      name: 'WeaveOffice Browser Rename',
    }),
  ).toBeVisible()
  await stableDemoDocument.getByRole('button', { name: '重命名' }).click()
  await stableDemoDocument.getByLabel('文档名称').fill('CebOffice Demo')
  await stableDemoDocument.getByRole('button', { name: '保存' }).click()
  await expect(
    stableDemoDocument.getByRole('link', { name: 'CebOffice Demo' }),
  ).toBeVisible()

  const importTitle = `浏览器导入-${randomUUID()}`
  await followDocumentWindow(page, async () => page.locator('input[type="file"][accept*=".xlsx"]').setInputFiles({
    name: `${importTitle}.xlsx`,
    mimeType:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: await createBrowserImportFile(),
  }))
  await expect(page).toHaveURL(/\/collaborative-sheet\/[0-9a-f-]{36}$/)
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute(
    'data-status',
    'connected',
  )
  await expect(page.locator('.sheet-page__document')).toHaveText(
    importTitle,
  )
  const importedSheetId = await page.evaluate(
    () => window.__COLLABORATIVE_SHEET_E2E__?.getActiveSheetId() ?? '',
  )
  expect(importedSheetId).toBeTruthy()
  await expect
    .poll(() =>
      page.evaluate(
        (sheetId) =>
          window.__COLLABORATIVE_SHEET_E2E__?.getCellValue(sheetId, 1, 1),
        importedSheetId,
      ),
    )
    .toBe(9)
  await expect
    .poll(() =>
      page.evaluate(
        (sheetId) =>
          window.__COLLABORATIVE_SHEET_E2E__?.getCellFormula(sheetId, 1, 3),
        importedSheetId,
      ),
    )
    .toBe('=B2*C2')

  const downloadPromise = page.waitForEvent('download')
  await openSpreadsheetMoreActions(page)
  const exportButton = page.getByRole('menuitem', { name: '导出 XLSX', exact: true })
  await expect(exportButton).toBeEnabled()
  await exportButton.click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe(`${importTitle}.xlsx`)
  const downloadStream = await download.createReadStream()
  if (!downloadStream) {
    throw new Error('The exported XLSX download stream is unavailable.')
  }
  const chunks: Buffer[] = []
  for await (const chunk of downloadStream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const downloadedWorkbook = new ExcelJS.Workbook()
  const downloadedBuffer = Buffer.concat(chunks)
  const downloadedArrayBuffer = new ArrayBuffer(downloadedBuffer.byteLength)
  new Uint8Array(downloadedArrayBuffer).set(downloadedBuffer)
  await downloadedWorkbook.xlsx.load(downloadedArrayBuffer)
  expect(downloadedWorkbook.worksheets[0]?.name).toBe('导入数据')
  expect(downloadedWorkbook.worksheets[0]?.getCell('B2').value).toBe(9)
  expect(downloadedWorkbook.worksheets[0]?.getCell('D2').formula).toBe(
    'B2*C2',
  )

  await page.goto('/')
  const importedDocument = page
    .locator('.document-card')
    .filter({ has: page.getByRole('link', { name: importTitle, exact: true }) })
  await expect(importedDocument).toBeVisible()
  await importedDocument.getByRole('button', { name: '移到回收站' }).click()
  await page
    .getByRole('dialog', { name: '移到回收站' })
    .getByRole('button', { name: '确定' })
    .click()
  await page.getByRole('menuitem', { name: '回收站', exact: true }).click()
  const trashedImportedDocument = page
    .locator('.document-card')
    .filter({ hasText: importTitle })
  await expect(trashedImportedDocument).toBeVisible()
  page.once('dialog', (dialog) => dialog.accept())
  await trashedImportedDocument
    .getByRole('button', { name: '永久删除' })
    .click()
  await expect(trashedImportedDocument).toHaveCount(0)
  await page.getByRole('menuitem', { name: '我的文档', exact: true }).click()

  const onlineDocumentTitle = `Browser Document ${randomUUID()}`
  await page.getByRole('button', { name: '新建文档', exact: true }).click()
  await page.getByLabel('新建在线文档').fill(onlineDocumentTitle)
  await followDocumentWindow(page, () => page.getByRole('button', { name: '新建并打开' }).click())
  await expect(page).toHaveURL(/\/collaborative-document\/[0-9a-f-]{36}$/)
  await expect(page.locator('.document-page__title')).toHaveText(
    onlineDocumentTitle,
  )
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute(
    'data-status',
    'connected',
  )
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__COLLABORATIVE_DOCUMENT_E2E__?.getDataStream() ?? '',
      ),
    )
    .toBe('\r\n')

  const onlineDocumentPath = new URL(page.url()).pathname
  const secondDocumentPage = await context.newPage()
  await secondDocumentPage.goto(onlineDocumentPath)
  await expect(
    secondDocumentPage.getByTestId('collaboration-connection'),
  ).toHaveAttribute('data-status', 'connected')
  await expect(page.getByTestId('collaboration-user-count')).toHaveText(
    '1 人在线',
  )

  await secondDocumentPage.evaluate(() => {
    window.dispatchEvent(
      new Event('weaveoffice:test-room-idle-timeout'),
    )
  })
  const documentIdleDialog = secondDocumentPage.getByRole('dialog', {
    name: '已自动退出协作',
  })
  await expect(documentIdleDialog).toContainText(
    '您已长时间未操作，已自动退出。',
  )
  await expect
    .poll(() =>
      secondDocumentPage.evaluate(
        () => window.__COLLABORATIVE_DOCUMENT_E2E__ !== undefined,
      ),
    )
    .toBe(false)
  await documentIdleDialog
    .getByRole('button', { name: '重新进入', exact: true })
    .click()
  await expect(
    secondDocumentPage.getByTestId('collaboration-connection'),
  ).toHaveAttribute('data-status', 'connected')
  await secondDocumentPage.waitForFunction(() =>
    Boolean(window.__COLLABORATIVE_DOCUMENT_E2E__),
  )

  await page.evaluate(() =>
    window.__COLLABORATIVE_DOCUMENT_E2E__?.appendText('窗口一'),
  )
  await expect
    .poll(() =>
      secondDocumentPage.evaluate(
        () => window.__COLLABORATIVE_DOCUMENT_E2E__?.getDataStream() ?? '',
      ),
    )
    .toBe('窗口一\r\n')
  await secondDocumentPage.evaluate(() =>
    window.__COLLABORATIVE_DOCUMENT_E2E__?.appendText('窗口二'),
  )
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__COLLABORATIVE_DOCUMENT_E2E__?.getDataStream() ?? '',
      ),
    )
    .toBe('窗口一窗口二\r\n')

  await page.keyboard.press('ControlOrMeta+z')
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__COLLABORATIVE_DOCUMENT_E2E__?.getDataStream() ?? '',
      ),
    )
    .toBe('窗口二\r\n')
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect
    .poll(() =>
      secondDocumentPage.evaluate(
        () => window.__COLLABORATIVE_DOCUMENT_E2E__?.getDataStream() ?? '',
      ),
    )
    .toBe('窗口一窗口二\r\n')

  await page.keyboard.press('ControlOrMeta+s')
  await expect(page.locator('.el-message--success')).toContainText(
    '当前内容已保存为新版本',
  )
  await secondDocumentPage.evaluate(() =>
    window.__COLLABORATIVE_DOCUMENT_E2E__?.appendText('版本外内容'),
  )
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__COLLABORATIVE_DOCUMENT_E2E__?.getDataStream() ?? '',
      ),
    )
    .toBe('窗口一窗口二版本外内容\r\n')

  await page
    .locator('.document-page__header')
    .getByRole('button', { name: '查看版本', exact: true })
    .click()
  const versionDrawer = page.getByRole('dialog', {
    name: '文档版本',
    exact: true,
  })
  await expect(versionDrawer).toContainText('Local Developer')
  await versionDrawer.getByRole('button', { name: '查看', exact: true }).click()
  const versionPreview = page.getByRole('dialog', { name: /版本预览/ })
  await expect(versionPreview.locator('.version-viewer')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(versionPreview).toHaveCount(0)

  await versionDrawer
    .getByRole('button', { name: '切换到此版本', exact: true })
    .click()
  await page
    .getByRole('dialog', { name: '切换文档版本' })
    .getByRole('button', { name: '确定切换', exact: true })
    .click()
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute(
    'data-status',
    'connected',
  )
  await expect(
    secondDocumentPage.getByTestId('collaboration-connection'),
  ).toHaveAttribute('data-status', 'connected')
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__COLLABORATIVE_DOCUMENT_E2E__?.getDataStream() ?? '',
      ),
    )
    .toBe('窗口一窗口二\r\n')
  await expect
    .poll(() =>
      secondDocumentPage.evaluate(
        () => window.__COLLABORATIVE_DOCUMENT_E2E__?.getDataStream() ?? '',
      ),
    )
    .toBe('窗口一窗口二\r\n')

  await page
    .locator('.document-page__header')
    .getByRole('button', { name: '查看版本', exact: true })
    .click()
  const restoredVersionDrawer = page.getByRole('dialog', {
    name: '文档版本',
    exact: true,
  })
  await restoredVersionDrawer
    .getByRole('button', { name: '删除', exact: true })
    .click()
  await page
    .getByRole('dialog', { name: '删除文档版本' })
    .getByRole('button', { name: '确定删除', exact: true })
    .click()
  await expect(restoredVersionDrawer).toContainText('暂无已保存版本')
  await secondDocumentPage.close()

  await page.reload()
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute(
    'data-status',
    'connected',
  )
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__COLLABORATIVE_DOCUMENT_E2E__?.getDataStream() ?? '',
      ),
    )
    .toBe('窗口一窗口二\r\n')

  const richTextPage = await context.newPage()
  await richTextPage.goto(onlineDocumentPath)
  await expect(
    richTextPage.getByTestId('collaboration-connection'),
  ).toHaveAttribute('data-status', 'connected')

  expect(
    await page.evaluate(() =>
      window.__COLLABORATIVE_DOCUMENT_E2E__?.applyBold(0, 3),
    ),
  ).toBe(true)
  await expect
    .poll(() =>
      richTextPage.evaluate(() =>
        Boolean(
          window.__COLLABORATIVE_DOCUMENT_E2E__
            ?.getTextRuns()
            .some(
              (run) => run.st === 0 && run.ed === 3 && run.ts?.bl === 1,
            ),
        ),
      ),
    )
    .toBe(true)

  expect(
    await page.evaluate(() =>
      window.__COLLABORATIVE_DOCUMENT_E2E__?.centerParagraph(0, 3),
    ),
  ).toBe(true)
  expect(
    await page.evaluate(() =>
      window.__COLLABORATIVE_DOCUMENT_E2E__?.applyHeading(0, 3, 'heading1'),
    ),
  ).toBe(true)
  expect(
    await page.evaluate(() =>
      window.__COLLABORATIVE_DOCUMENT_E2E__?.applyList(0, 3, 'bullet'),
    ),
  ).toBe(true)
  expect(
    await page.evaluate(async () => {
      const driver = window.__COLLABORATIVE_DOCUMENT_E2E__
      const alreadyBold = driver
        ?.getTextRuns()
        .some((run) => run.st === 0 && run.ed === 3 && run.ts?.bl === 1)
      return alreadyBold ? true : (await driver?.applyBold(0, 3))
    }),
  ).toBe(true)
  await expect
    .poll(() =>
      richTextPage.evaluate(() => {
        const paragraph = window.__COLLABORATIVE_DOCUMENT_E2E__
          ?.getParagraphs()
          .find((item) => item.startIndex === 6)
        return {
          align: paragraph?.paragraphStyle?.horizontalAlign ?? 0,
          hasBullet: Boolean(paragraph?.bullet),
          listType: paragraph?.bullet?.listType ?? '',
          namedStyle: paragraph?.paragraphStyle?.namedStyleType ?? 0,
        }
      }),
    )
    .toEqual({
      align: 2,
      hasBullet: true,
      listType: 'BULLET_LIST',
      namedStyle: 4,
    })
  await expect
    .poll(() =>
      richTextPage.evaluate(() =>
        Boolean(
          window.__COLLABORATIVE_DOCUMENT_E2E__
            ?.getTextRuns()
            .some(
              (run) => run.st === 0 && run.ed === 3 && run.ts?.bl === 1,
            ),
        ),
      ),
    )
    .toBe(true)

  await richTextPage.reload()
  await expect(
    richTextPage.getByTestId('collaboration-connection'),
  ).toHaveAttribute('data-status', 'connected')
  await expect
    .poll(() =>
      richTextPage.evaluate(() => ({
        paragraphs:
          window.__COLLABORATIVE_DOCUMENT_E2E__?.getParagraphs() ?? [],
        runs: window.__COLLABORATIVE_DOCUMENT_E2E__?.getTextRuns() ?? [],
      })),
    )
    .toMatchObject({
      paragraphs: [
        {
          bullet: { listType: 'BULLET_LIST', nestingLevel: 0 },
          paragraphStyle: { horizontalAlign: 2, namedStyleType: 4 },
          startIndex: 6,
        },
      ],
      runs: [{ ed: 3, st: 0, ts: { bl: 1 } }],
    })

  expect(
    await page.evaluate(() => {
      const driver = window.__COLLABORATIVE_DOCUMENT_E2E__
      const offset = Math.max(0, (driver?.getDataStream().length ?? 2) - 2)
      return driver?.createTable(offset, 2, 2)
    }),
  ).toBe(true)
  await expect
    .poll(() =>
      richTextPage.evaluate(() => {
        const anchors =
          window.__COLLABORATIVE_DOCUMENT_E2E__?.getTableAnchors() ?? []
        const sources = Object.values(
          window.__COLLABORATIVE_DOCUMENT_E2E__?.getTableSource() ?? {},
        )
        return {
          anchorCount: anchors.length,
          columnCount: sources[0]?.tableColumns.length ?? 0,
          rowCount: sources[0]?.tableRows.length ?? 0,
          tableIdMatches: anchors[0]?.tableId === sources[0]?.tableId,
        }
      }),
    )
    .toEqual({
      anchorCount: 1,
      columnCount: 2,
      rowCount: 2,
      tableIdMatches: true,
    })

  expect(
    await page.evaluate(async () => {
      const driver = window.__COLLABORATIVE_DOCUMENT_E2E__
      const tableStart = driver?.getTableAnchors()[0]?.startIndex
      if (!driver || tableStart === undefined) return false
      const cellOffset = tableStart + 3
      if (!(await driver.insertText(cellOffset, '单元格内容'))) return false
      if (!(await driver.insertTableRowBelow(cellOffset))) return false
      return driver.insertTableColumnRight(cellOffset)
    }),
  ).toBe(true)
  await expect
    .poll(() =>
      richTextPage.evaluate(() => {
        const source = Object.values(
          window.__COLLABORATIVE_DOCUMENT_E2E__?.getTableSource() ?? {},
        )[0]
        return {
          columns: source?.tableColumns.length ?? 0,
          hasCellText:
            window.__COLLABORATIVE_DOCUMENT_E2E__
              ?.getDataStream()
              .includes('单元格内容') ?? false,
          rows: source?.tableRows.length ?? 0,
        }
      }),
    )
    .toEqual({ columns: 3, hasCellText: true, rows: 3 })

  await richTextPage.reload()
  await expect(
    richTextPage.getByTestId('collaboration-connection'),
  ).toHaveAttribute('data-status', 'connected')
  await expect
    .poll(() =>
      richTextPage.evaluate(() => ({
        anchors:
          window.__COLLABORATIVE_DOCUMENT_E2E__?.getTableAnchors().length ?? 0,
        columns:
          Object.values(
            window.__COLLABORATIVE_DOCUMENT_E2E__?.getTableSource() ?? {},
          )[0]?.tableColumns.length ?? 0,
        hasCellText:
          window.__COLLABORATIVE_DOCUMENT_E2E__
            ?.getDataStream()
            .includes('单元格内容') ?? false,
        rows:
          Object.values(
            window.__COLLABORATIVE_DOCUMENT_E2E__?.getTableSource() ?? {},
          )[0]?.tableRows.length ?? 0,
        tables: Object.keys(
          window.__COLLABORATIVE_DOCUMENT_E2E__?.getTableSource() ?? {},
        ).length,
      })),
    )
    .toEqual({
      anchors: 1,
      columns: 3,
      hasCellText: true,
      rows: 3,
      tables: 1,
    })

  const wordImageId = await page.evaluate(() => {
    const driver = window.__COLLABORATIVE_DOCUMENT_E2E__
    const offset = Math.max(0, (driver?.getDataStream().length ?? 2) - 2)
    return driver?.insertImage(
      offset,
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAA' +
        'DUlEQVR42mNk+M/wHwAF/gL+Xh0QWQAAAABJRU5ErkJggg==',
      120,
      80,
    )
  })
  expect(wordImageId).toBeTruthy()
  await expect
    .poll(() =>
      page.evaluate(
        (drawingId) =>
          window.__COLLABORATIVE_DOCUMENT_E2E__?.isImageRendered(drawingId) ??
          false,
        wordImageId,
      ),
    )
    .toBe(true)
  await expect
    .poll(() =>
      richTextPage.evaluate((drawingId) => {
        const driver = window.__COLLABORATIVE_DOCUMENT_E2E__
        const drawing = driver?.getDrawings()[drawingId]
        return {
          blockId: driver?.getCustomBlocks()?.[0]?.blockId ?? '',
          height: drawing?.docTransform.size.height ?? 0,
          width: drawing?.docTransform.size.width ?? 0,
        }
      }, wordImageId),
    )
    .toEqual({ blockId: wordImageId, height: 80, width: 120 })
  await expect
    .poll(() =>
      richTextPage.evaluate(
        (drawingId) =>
          window.__COLLABORATIVE_DOCUMENT_E2E__?.isImageRendered(drawingId) ??
          false,
        wordImageId,
      ),
    )
    .toBe(true)

  expect(
    await page.evaluate(
      ({ drawingId }) =>
        window.__COLLABORATIVE_DOCUMENT_E2E__?.resizeImage(
          drawingId,
          240,
          160,
        ),
      { drawingId: wordImageId },
    ),
  ).toBe(true)
  await expect
    .poll(() =>
      richTextPage.evaluate((drawingId) => {
        const drawing =
          window.__COLLABORATIVE_DOCUMENT_E2E__?.getDrawings()[drawingId]
        return drawing?.docTransform.size ?? { width: 0, height: 0 }
      }, wordImageId),
    )
    .toEqual({ height: 160, width: 240 })

  await richTextPage.reload()
  await expect(
    richTextPage.getByTestId('collaboration-connection'),
  ).toHaveAttribute('data-status', 'connected')
  await expect
    .poll(() =>
      richTextPage.evaluate((drawingId) => {
        const driver = window.__COLLABORATIVE_DOCUMENT_E2E__
        const drawing = driver?.getDrawings()[drawingId]
        return {
          blockCount: driver?.getCustomBlocks()?.length ?? 0,
          height: drawing?.docTransform.size.height ?? 0,
          width: drawing?.docTransform.size.width ?? 0,
        }
      }, wordImageId),
    )
    .toEqual({ blockCount: 1, height: 160, width: 240 })
  await expect
    .poll(() =>
      richTextPage.evaluate(
        (drawingId) =>
          window.__COLLABORATIVE_DOCUMENT_E2E__?.isImageRegistered(
            drawingId,
          ) ?? false,
        wordImageId,
      ),
    )
    .toBe(true)
  await expect
    .poll(() =>
      richTextPage.evaluate(
        (drawingId) =>
          window.__COLLABORATIVE_DOCUMENT_E2E__?.isImageRendered(drawingId) ??
          false,
        wordImageId,
      ),
    )
    .toBe(true)
  await richTextPage.close()
  await page.goto('/')

  const onlineDocument = page.locator('.document-card').filter({
    has: page.getByRole('link', {
      name: onlineDocumentTitle,
      exact: true,
    }),
  })
  await expect(onlineDocument).toContainText('在线文档')
  const onlineDocumentLink = onlineDocument.getByRole('link', {
    name: onlineDocumentTitle,
    exact: true,
  })
  await expect(onlineDocumentLink).toHaveAttribute(
    'href',
    /\/collaborative-document\/[0-9a-f-]{36}$/,
  )

  await onlineDocument.getByRole('button', { name: '分享' }).click()
  const onlineDocumentShareDialog = page.getByRole('dialog', {
    name: `分享${onlineDocumentTitle}`,
  })
  await onlineDocumentShareDialog
    .getByRole('button', { name: '创建分享链接' })
    .click()
  const onlineDocumentViewerLink = await onlineDocumentShareDialog
    .getByLabel('新分享链接')
    .inputValue()
  const documentBrowser = context.browser()
  if (!documentBrowser) {
    throw new Error('The document share test requires a browser instance.')
  }
  const documentViewerContext = await documentBrowser.newContext()
  let documentViewerDatabase: ReturnType<typeof createMySqlDatabase> | undefined
  let documentViewerUserId: string | undefined

  try {
    loadEnvFile('.env')
    documentViewerDatabase = createMySqlDatabase(readDatabaseConfig())
    const documentViewerAuthentication = createMySqlAuthenticationService(
      documentViewerDatabase,
    )
    const documentViewerGrant = await documentViewerAuthentication.register({
      userName: 'Document Share Viewer',
      userId: `document-viewer-${randomUUID().slice(0, 8)}`,
      password: 'document-viewer-password',
    })
    documentViewerUserId = documentViewerGrant.user.userId
    await documentViewerContext.addCookies([
      {
        name: SESSION_COOKIE_NAME,
        value: documentViewerGrant.token,
        url: 'http://127.0.0.1:4273',
      },
    ])
    const documentViewerPage = await documentViewerContext.newPage()
    await documentViewerPage.goto(onlineDocumentViewerLink)
    await expect(documentViewerPage).toHaveURL(
      /\/collaborative-document\/[0-9a-f-]{36}\?share=/,
    )
    await expect(
      documentViewerPage.getByTestId('collaboration-connection'),
    ).toHaveAttribute('data-status', 'connected')
    await expect(
      documentViewerPage.getByTestId('collaboration-readonly'),
    ).toBeVisible()
    const readonlyDocumentValue = await documentViewerPage.evaluate(
      () => window.__COLLABORATIVE_DOCUMENT_E2E__?.getDataStream() ?? '',
    )
    const readonlyAppendResult = await documentViewerPage.evaluate(() =>
      window.__COLLABORATIVE_DOCUMENT_E2E__?.appendText('只读用户不能写入'),
    )
    expect(readonlyAppendResult).toBe(false)
    await expect
      .poll(() =>
        documentViewerPage.evaluate(
          () => window.__COLLABORATIVE_DOCUMENT_E2E__?.getDataStream() ?? '',
        ),
      )
      .toBe(readonlyDocumentValue)
  } finally {
    await documentViewerContext.close()

    if (documentViewerDatabase) {
      try {
        if (documentViewerUserId) {
          await cleanupDatabaseTestUsers(documentViewerDatabase, [
            documentViewerUserId,
          ])
        }
      } finally {
        await documentViewerDatabase.close()
      }
    }
  }
  await onlineDocumentShareDialog
    .getByRole('button', { name: '关闭分享窗口' })
    .click()

  await onlineDocument.getByRole('button', { name: '移到回收站' }).click()
  await page
    .getByRole('dialog', { name: '移到回收站' })
    .getByRole('button', { name: '确定' })
    .click()
  await page.getByRole('menuitem', { name: '回收站', exact: true }).click()
  const trashedOnlineDocument = page
    .locator('.document-card')
    .filter({ hasText: onlineDocumentTitle })
  await expect(trashedOnlineDocument).toBeVisible()
  page.once('dialog', (dialog) => dialog.accept())
  await trashedOnlineDocument
    .getByRole('button', { name: '永久删除' })
    .click()
  await expect(trashedOnlineDocument).toHaveCount(0)
  await page.getByRole('menuitem', { name: '我的文档', exact: true }).click()

  const lifecycleTitle = `Browser Lifecycle ${randomUUID()}`
  await page.getByRole('button', { name: '新建表格', exact: true }).click()
  await page.getByLabel('新建协作表格').fill(lifecycleTitle)
  await followDocumentWindow(page, () => page.getByRole('button', { name: '新建并打开' }).click())
  await expect(page).toHaveURL(/\/collaborative-sheet\/[0-9a-f-]{36}$/)
  const lifecyclePath = new URL(page.url()).pathname
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute(
    'data-status',
    'connected',
  )
  await expect(page.locator('.sheet-page__document')).toHaveText(
    lifecycleTitle,
  )
  const readonlySecondSheetId = await page.evaluate(
    () =>
      window.__COLLABORATIVE_SHEET_E2E__?.insertSheet('只读切换测试') ?? '',
  )
  expect(readonlySecondSheetId).toBeTruthy()
  await page.goto('/')

  const lifecycleDocument = page
    .locator('.document-card')
    .filter({ has: page.getByRole('link', { name: lifecycleTitle, exact: true }) })
  await expect(lifecycleDocument).toBeVisible()
  const lifecycleDocumentId = await lifecycleDocument
    .locator('[data-document-id]')
    .getAttribute('data-document-id')
  expect(lifecycleDocumentId).toBeTruthy()
  const stableLifecycleDocument = page.locator('.document-card').filter({
    has: page.locator(`[data-document-id="${lifecycleDocumentId}"]`),
  })

  loadEnvFile('.env')
  const memberDatabase = createMySqlDatabase(readDatabaseConfig())
  const memberAuthentication = createMySqlAuthenticationService(memberDatabase)
  const memberGrant = await memberAuthentication.register({
    userName: 'Browser Member',
    userId: `browser-member-${randomUUID().slice(0, 8)}`,
    password: 'browser-member-password',
  })
  const viewerGrant = await memberAuthentication.register({
    userName: 'Browser Viewer',
    userId: `browser-viewer-${randomUUID().slice(0, 8)}`,
    password: 'browser-viewer-password',
  })
  const browser = context.browser()

  if (!browser) {
    throw new Error('The member permission test requires a browser instance.')
  }

  const memberContext = await browser.newContext()

  try {
    await stableLifecycleDocument.getByRole('button', { name: '成员' }).click()
    const memberDialog = page.getByRole('dialog', { name: lifecycleTitle })
    await expect(memberDialog).toBeVisible()
    await memberDialog.getByRole('button', { name: '添加成员' }).click()
    await expect(activeErrorMessage).toContainText(
      '请输入成员工号',
    )
    await memberDialog
      .getByLabel('通过已注册工号添加成员')
      .fill('invalid user')
    await memberDialog.getByRole('button', { name: '添加成员' }).click()
    await expect(activeErrorMessage).toContainText(
      '工号格式不正确',
    )
    await memberDialog
      .getByLabel('通过已注册工号添加成员')
      .fill(`missing-${randomUUID().slice(0, 8)}`)
    await memberDialog.getByRole('button', { name: '添加成员' }).click()
    await expect(activeErrorMessage).toContainText(
      '未找到用户',
    )
    await expect(activeErrorMessage).toContainText(
      '请确认工号是否正确',
    )
    await memberDialog
      .getByLabel('通过已注册工号添加成员')
      .fill(memberGrant.user.userId)
    await memberDialog.getByLabel('新成员权限').selectOption('viewer')
    await memberDialog.getByRole('button', { name: '添加成员' }).click()

    const memberRow = memberDialog
      .locator('.member-row')
      .filter({ hasText: memberGrant.user.userId })
    await expect(memberRow).toContainText('Browser Member')
    await expect(
      memberRow.getByLabel('Browser Member的权限'),
    ).toHaveValue('viewer')
    await memberDialog
      .getByLabel('通过已注册工号添加成员')
      .fill(viewerGrant.user.userId)
    await memberDialog.getByLabel('新成员权限').selectOption('editor')
    await memberDialog.getByRole('button', { name: '添加成员' }).click()
    await expect(
      memberDialog.locator('.member-row').filter({
        hasText: viewerGrant.user.userId,
      }),
    ).toContainText('Browser Viewer')

    await memberContext.addCookies([
      {
        name: SESSION_COOKIE_NAME,
        value: memberGrant.token,
        url: 'http://127.0.0.1:4273',
      },
    ])
    const memberPage = await memberContext.newPage()
    await memberPage.goto('/')
    await memberPage.getByRole('menuitem', { name: '我参与的', exact: true }).click()
    await expect(memberPage.getByRole('heading', { name: '我参与的' })).toBeVisible()
    const memberDocument = memberPage.locator('.document-card').filter({
      has: memberPage.locator(`[data-document-id="${lifecycleDocumentId}"]`),
    })
    await expect(memberDocument).toContainText(lifecycleTitle)
    await expect(memberDocument).toContainText('只读')

    await memberDocument.getByRole('button', { name: '成员' }).click()
    const readonlyMemberDialog = memberPage.getByRole('dialog', {
      name: lifecycleTitle,
    })
    await expect(readonlyMemberDialog).toContainText(
      '只有文档所有者可以调整权限',
    )
    await expect(
      readonlyMemberDialog.getByRole('button', { name: '添加成员' }),
    ).toHaveCount(0)
    await readonlyMemberDialog
      .getByRole('button', { name: '关闭成员管理' })
      .click()

    await memberPage.route(
      '**/api/v1/documents/*/access',
      async (route) => {
        const response = await route.fetch()
        const legacyBody = (await response.json()) as {
          document?: unknown
          role: string
          user: unknown
        }
        delete legacyBody.document
        await route.fulfill({ response, json: legacyBody })
      },
      { times: 1 },
    )
    await memberDocument
      .getByRole('link', { name: lifecycleTitle, exact: true })
      .click()
    await expect(
      memberPage.getByTestId('collaboration-connection'),
    ).toHaveAttribute('data-status', 'connected')
    await expect(memberPage.locator('.sheet-page__document')).toHaveText(
      lifecycleTitle,
    )
    await expect(
      memberPage
        .locator('.sheet-page__header')
        .getByRole('button', { name: '保存', exact: true }),
    ).toHaveCount(0)
    await openSpreadsheetMoreActions(memberPage)
    await expect(memberPage.getByRole('menuitem', { name: '查看版本', exact: true })).toBeVisible()
    await openSpreadsheetMoreActions(memberPage)
    const connectionStatus = memberPage.getByTestId(
      'collaboration-connection',
    )
    const readonlyStatus = memberPage.getByTestId('collaboration-readonly')
    await expect(readonlyStatus).toBeVisible()
    const startTab = memberPage.getByText('开始', { exact: true })
    await expect(startTab).toBeVisible()
    await expect
      .poll(() =>
        startTab.evaluate((element) => {
          const tablist = element.closest('[role="tablist"]')
          return tablist ? getComputedStyle(tablist).backgroundColor : ''
        }),
      )
      .toBe('rgb(255, 255, 255)')
    await expect
      .poll(() =>
        startTab.evaluate(
          (element) => getComputedStyle(element).color !== 'rgba(0, 0, 0, 0)',
        ),
      )
      .toBe(true)
    await expect
      .poll(() =>
        memberPage.evaluate(
          () =>
            window.__COLLABORATIVE_SHEET_E2E__?.isSelectionDisabled() ?? false,
        ),
      )
      .toBe(true)
    await expect
      .poll(() =>
        memberPage.evaluate(
          () =>
            window.__COLLABORATIVE_SHEET_E2E__
              ?.getSelectionControlCount() ?? -1,
        ),
      )
      .toBe(0)

    await memberPage.getByRole('tab', { name: '只读切换测试' }).click()
    await expect
      .poll(() =>
        memberPage.evaluate(
          () => window.__COLLABORATIVE_SHEET_E2E__?.getActiveSheetId() ?? '',
        ),
      )
      .toBe(readonlySecondSheetId)
    await expect
      .poll(() =>
        memberPage.evaluate(
          () =>
            window.__COLLABORATIVE_SHEET_E2E__
              ?.getSelectionControlCount() ?? -1,
        ),
      )
      .toBe(0)

    const connectionBox = await connectionStatus.boundingBox()
    const readonlyBox = await readonlyStatus.boundingBox()
    expect(connectionBox).not.toBeNull()
    expect(readonlyBox).not.toBeNull()
    expect(readonlyBox!.x).toBeGreaterThan(
      connectionBox!.x + connectionBox!.width,
    )
    expect(Math.abs(readonlyBox!.y - connectionBox!.y)).toBeLessThan(8)

    const readOnlySheetId = await memberPage.evaluate(
      () => window.__COLLABORATIVE_SHEET_E2E__?.getActiveSheetId() ?? '',
    )
    const readOnlyStateVector = await memberPage.evaluate(
      () =>
        window.__COLLABORATIVE_SHEET_E2E__?.getCollaborationStateVector() ?? '',
    )
    const spreadsheetHost = memberPage.locator('.standalone-spreadsheet__host')
    const spreadsheetBox = await spreadsheetHost.boundingBox()
    expect(spreadsheetBox).not.toBeNull()

    await memberPage.mouse.move(
      spreadsheetBox!.x + spreadsheetBox!.width / 2,
      spreadsheetBox!.y + spreadsheetBox!.height / 2,
    )
    await memberPage.mouse.wheel(0, 700)
    await expect
      .poll(() =>
        memberPage.evaluate(
          (sheetId) =>
            window.__COLLABORATIVE_SHEET_E2E__?.getScrollPosition(sheetId)
              .sheetViewStartRow ?? 0,
          readOnlySheetId,
        ),
      )
      .toBeGreaterThan(0)

    const canvasBox = await spreadsheetHost.locator('canvas').evaluateAll(
      (canvases) =>
        canvases
          .map((canvas) => {
            const rect = canvas.getBoundingClientRect()
            return {
              height: rect.height,
              width: rect.width,
              x: rect.x,
              y: rect.y,
            }
          })
          .sort(
            (left, right) =>
              right.width * right.height - left.width * left.height,
          )[0] ?? null,
    )
    expect(canvasBox).not.toBeNull()
    await memberPage.mouse.move(
      canvasBox!.x + canvasBox!.width * 0.35,
      canvasBox!.y + canvasBox!.height - 8,
    )
    await memberPage.mouse.down()
    await memberPage.mouse.move(
      canvasBox!.x + canvasBox!.width * 0.65,
      canvasBox!.y + canvasBox!.height - 8,
      { steps: 8 },
    )
    await memberPage.mouse.up()
    await expect
      .poll(() =>
        memberPage.evaluate(
          (sheetId) =>
            window.__COLLABORATIVE_SHEET_E2E__?.getScrollPosition(sheetId)
              .sheetViewStartColumn ?? 0,
          readOnlySheetId,
        ),
      )
      .toBeGreaterThan(0)

    await memberPage.mouse.dblclick(
      spreadsheetBox!.x + 95,
      spreadsheetBox!.y + 135,
    )
    await memberPage.keyboard.type('viewer-must-not-edit')
    await memberPage.keyboard.press('Enter')
    await expect
      .poll(() =>
        memberPage.evaluate(
          () =>
            window.__COLLABORATIVE_SHEET_E2E__
              ?.getCollaborationStateVector() ?? '',
        ),
      )
      .toBe(readOnlyStateVector)

    // Permission refresh already reloads the affected client after its old
    // WebSocket is invalidated. Do not race that navigation with Page.reload.
    const roleChangeReload = memberPage.waitForEvent('domcontentloaded')
    await memberRow
      .getByLabel('Browser Member的权限')
      .selectOption('editor')
    await expect(memberDialog.getByRole('status')).toContainText(
      '设置为可编辑',
    )
    await roleChangeReload
    await expect(
      memberPage.getByTestId('collaboration-connection'),
    ).toHaveAttribute('data-status', 'connected')
    await expect(
      memberPage.getByTestId('collaboration-readonly'),
    ).toHaveCount(0)

    const ownerPermissionPage = await context.newPage()
    let permissionMemberListRequests = 0
    ownerPermissionPage.on('request', (request) => {
      const url = new URL(request.url())
      if (
        request.method() === 'GET' &&
        url.pathname === `/api/v1/documents/${lifecycleDocumentId}/members`
      ) {
        permissionMemberListRequests += 1
      }
    })
    try {
      await ownerPermissionPage.goto(lifecyclePath)
      await expect(
        ownerPermissionPage.getByTestId('collaboration-connection'),
      ).toHaveAttribute('data-status', 'connected')
      await ownerPermissionPage.waitForFunction(() =>
        Boolean(window.__COLLABORATIVE_SHEET_E2E__),
      )
      await ownerPermissionPage.waitForTimeout(500)
      await ownerPermissionPage.evaluate(async () => {
        const driver = window.__COLLABORATIVE_SHEET_E2E__
        if (!driver) throw new Error('Spreadsheet E2E driver is not ready.')
        await driver.openPermissionPanel()
      })
      await ownerPermissionPage
        .getByText('指定成员可以编辑', { exact: true })
        .click()
      await ownerPermissionPage
        .getByRole('button', { name: '添加人员' })
        .click()
      const permissionPicker = ownerPermissionPage.getByRole('dialog', {
        name: '添加编辑成员',
      })
      await expect(permissionPicker).toContainText('Browser Member')
      await expect(permissionPicker).toContainText('文档成员')
      expect(permissionMemberListRequests).toBe(1)
      await permissionPicker
        .locator('.el-tree-node')
        .filter({ hasText: 'Browser Viewer' })
        .last()
        .locator('.el-checkbox')
        .click()
      await permissionPicker
        .getByRole('button', { name: '确定', exact: true })
        .click()
      await ownerPermissionPage
        .getByText('指定成员可以查看', { exact: true })
        .click()
      await expect(
        ownerPermissionPage.getByText('因编辑权限自动可查看'),
      ).toBeVisible()
      await ownerPermissionPage
        .getByRole('button', { name: '添加人员' })
        .last()
        .click()
      const viewPermissionPicker = ownerPermissionPage.getByRole('dialog', {
        name: '添加查看成员',
      })
      const editorAsViewerNode = viewPermissionPicker
        .locator('.el-tree-node')
        .filter({ hasText: 'Browser Viewer' })
        .last()
      await expect(editorAsViewerNode.locator('.el-checkbox')).toHaveClass(
        /is-disabled/,
      )
      await viewPermissionPicker
        .locator('.el-tree-node')
        .filter({ hasText: 'Browser Member' })
        .last()
        .locator('.el-checkbox')
        .click()
      await viewPermissionPicker
        .getByRole('button', { name: '确定', exact: true })
        .click()
      await ownerPermissionPage
        .getByPlaceholder('请输入权限描述')
        .fill('指定成员保护')
      await ownerPermissionPage
        .getByRole('button', { name: '确认', exact: true })
        .click()

      await expect
        .poll(() =>
          ownerPermissionPage.evaluate(
            () => window.__COLLABORATIVE_SHEET_E2E__?.getPermissionRules()[0],
          ),
        )
        .toMatchObject({
          allowedUserIds: [viewerGrant.user.userId],
          description: '指定成员保护',
          unitType: 'range',
          viewMode: 'specified',
          viewUserIds: [memberGrant.user.userId],
        })
      const protectedSheetId = await ownerPermissionPage.evaluate(
        () =>
          window.__COLLABORATIVE_SHEET_E2E__?.getPermissionRules()[0]
            ?.sheetId ?? '',
      )
      let protectedPermissionId = await ownerPermissionPage.evaluate(
        () =>
          window.__COLLABORATIVE_SHEET_E2E__?.getPermissionRules()[0]
            ?.permissionId ?? '',
      )
      const protectedNativeRuleId = await ownerPermissionPage.evaluate(
        () =>
          window.__COLLABORATIVE_SHEET_E2E__?.getPermissionRules()[0]
            ?.nativeRuleId ?? '',
      )
      expect(protectedPermissionId).toBeTruthy()
      expect(protectedNativeRuleId).toBeTruthy()
      await expect
        .poll(() =>
          memberPage.evaluate(
            (sheetId) =>
              window.__COLLABORATIVE_SHEET_E2E__?.getCellEditable(
                sheetId,
                0,
                0,
              ),
            protectedSheetId,
          ),
        )
        .toBe(false)

      const protectedValue = `owner-protected-${randomUUID()}`
      await ownerPermissionPage.evaluate(
        ({ sheetId, value }) => {
          window.__COLLABORATIVE_SHEET_E2E__?.setCellValue(
            sheetId,
            0,
            0,
            value,
          )
        },
        { sheetId: protectedSheetId, value: protectedValue },
      )
      await expect
        .poll(() =>
          memberPage.evaluate(
            (sheetId) =>
              window.__COLLABORATIVE_SHEET_E2E__?.getCellValue(
                sheetId,
                0,
                0,
              ),
            protectedSheetId,
          ),
        )
        .toBe(protectedValue)
      await expect(
        memberPage.getByText(
          '该范围已被保护，目前无编辑权限。如需编辑，请联系创建者。',
          { exact: true },
        ),
      ).toHaveCount(0)

      await ownerPermissionPage.evaluate(async (permissionId) => {
        const driver = window.__COLLABORATIVE_SHEET_E2E__
        if (!driver || !(await driver.openPermissionRule(permissionId))) {
          throw new Error('Failed to open the existing permission rule.')
        }
      }, protectedPermissionId)
      await ownerPermissionPage
        .getByRole('button', { name: '添加人员' })
        .first()
        .click()
      const editGrantPicker = ownerPermissionPage.getByRole('dialog', {
        name: '添加编辑成员',
      })
      await editGrantPicker
        .locator('.el-tree-node')
        .filter({ hasText: 'Browser Member' })
        .last()
        .locator('.el-checkbox')
        .click()
      await editGrantPicker
        .getByRole('button', { name: '确定', exact: true })
        .click()
      await ownerPermissionPage
        .getByRole('button', { name: '确认', exact: true })
        .click()

      await expect
        .poll(() =>
          ownerPermissionPage.evaluate(
            ({ memberUserId, nativeRuleId }) => {
              const rule = window.__COLLABORATIVE_SHEET_E2E__
                ?.getPermissionRules()
                .find((item) => item.nativeRuleId === nativeRuleId)
              return Boolean(
                rule?.editUserIds.includes(memberUserId) &&
                  !rule.viewUserIds.includes(memberUserId),
              )
            },
            {
              memberUserId: memberGrant.user.userId,
              nativeRuleId: protectedNativeRuleId,
            },
          ),
        )
        .toBe(true)
      protectedPermissionId = await ownerPermissionPage.evaluate(
        (nativeRuleId) =>
          window.__COLLABORATIVE_SHEET_E2E__
            ?.getPermissionRules()
            .find((item) => item.nativeRuleId === nativeRuleId)?.permissionId ??
          '',
        protectedNativeRuleId,
      )
      expect(protectedPermissionId).toBeTruthy()
      await expect
        .poll(() =>
          memberPage.evaluate(
            ({ sheetId }) =>
              window.__COLLABORATIVE_SHEET_E2E__?.getCellEditable(
                sheetId,
                0,
                0,
              ),
            { sheetId: protectedSheetId },
          ),
        )
        .toBe(true)

      await ownerPermissionPage.evaluate(async (permissionId) => {
        const driver = window.__COLLABORATIVE_SHEET_E2E__
        if (!driver || !(await driver.openPermissionRule(permissionId))) {
          throw new Error('Failed to reopen the permission rule.')
        }
      }, protectedPermissionId)
      await ownerPermissionPage
        .getByRole('button', { name: '添加人员' })
        .first()
        .click()
      const editRevokePicker = ownerPermissionPage.getByRole('dialog', {
        name: '添加编辑成员',
      })
      await editRevokePicker
        .locator('.el-tree-node')
        .filter({ hasText: 'Browser Member' })
        .last()
        .locator('.el-checkbox')
        .click()
      await editRevokePicker
        .getByRole('button', { name: '确定', exact: true })
        .click()
      await ownerPermissionPage
        .getByRole('button', { name: '确认', exact: true })
        .click()

      await expect
        .poll(() =>
          ownerPermissionPage.evaluate(
            ({ memberUserId, nativeRuleId }) => {
              const rule = window.__COLLABORATIVE_SHEET_E2E__
                ?.getPermissionRules()
                .find((item) => item.nativeRuleId === nativeRuleId)
              return Boolean(
                !rule?.editUserIds.includes(memberUserId) &&
                  rule?.viewUserIds.includes(memberUserId),
              )
            },
            {
              memberUserId: memberGrant.user.userId,
              nativeRuleId: protectedNativeRuleId,
            },
          ),
        )
        .toBe(true)
      protectedPermissionId = await ownerPermissionPage.evaluate(
        (nativeRuleId) =>
          window.__COLLABORATIVE_SHEET_E2E__
            ?.getPermissionRules()
            .find((item) => item.nativeRuleId === nativeRuleId)?.permissionId ??
          '',
        protectedNativeRuleId,
      )
      expect(protectedPermissionId).toBeTruthy()
      await expect
        .poll(() =>
          memberPage.evaluate(
            ({ sheetId }) =>
              window.__COLLABORATIVE_SHEET_E2E__?.getCellEditable(
                sheetId,
                0,
                0,
              ),
            { sheetId: protectedSheetId },
          ),
        )
        .toBe(false)
      await expect
        .poll(() =>
          memberPage.evaluate(
            ({ sheetId }) =>
              window.__COLLABORATIVE_SHEET_E2E__?.getCellValue(
                sheetId,
                0,
                0,
              ),
            { sheetId: protectedSheetId },
          ),
        )
        .toBe(protectedValue)

      await ownerPermissionPage.evaluate(async (permissionId) => {
        const driver = window.__COLLABORATIVE_SHEET_E2E__
        if (!driver || !(await driver.openPermissionRule(permissionId))) {
          throw new Error('Failed to open the rule for view revocation.')
        }
      }, protectedPermissionId)
      await ownerPermissionPage
        .getByRole('button', { name: '添加人员' })
        .last()
        .click()
      const viewRevokePicker = ownerPermissionPage.getByRole('dialog', {
        name: '添加查看成员',
      })
      await viewRevokePicker
        .locator('.el-tree-node')
        .filter({ hasText: 'Browser Member' })
        .last()
        .locator('.el-checkbox')
        .click()
      await viewRevokePicker
        .getByRole('button', { name: '确定', exact: true })
        .click()
      await ownerPermissionPage
        .getByRole('button', { name: '确认', exact: true })
        .click()
      await expect
        .poll(() =>
          ownerPermissionPage.evaluate(
            ({ memberUserId, nativeRuleId }) => {
              const rule = window.__COLLABORATIVE_SHEET_E2E__
                ?.getPermissionRules()
                .find((item) => item.nativeRuleId === nativeRuleId)
              return Boolean(
                rule &&
                  !rule.editUserIds.includes(memberUserId) &&
                  !rule.viewUserIds.includes(memberUserId),
              )
            },
            {
              memberUserId: memberGrant.user.userId,
              nativeRuleId: protectedNativeRuleId,
            },
          ),
        )
        .toBe(true)
      await expect
        .poll(() =>
          memberPage.evaluate(
            ({ sheetId }) =>
              window.__COLLABORATIVE_SHEET_E2E__?.getCellViewable(
                sheetId,
                0,
                0,
              ),
            { sheetId: protectedSheetId },
          ),
        )
        .toBe(false)

      await ownerPermissionPage
        .locator('.sheet-page__header')
        .getByRole('button', { name: '保存', exact: true })
        .click()
      await expect(ownerPermissionPage.locator('.el-message--success')).toContainText(
        '当前内容已保存为新版本',
      )

      await ownerPermissionPage.evaluate(async (permissionId) => {
        const driver = window.__COLLABORATIVE_SHEET_E2E__
        if (!driver || !(await driver.deletePermissionRule(permissionId))) {
          throw new Error('Failed to delete the permission rule.')
        }
      }, protectedPermissionId)
      await expect
        .poll(() =>
          ownerPermissionPage.evaluate(
            (permissionId) =>
              window.__COLLABORATIVE_SHEET_E2E__
                ?.getPermissionRules()
                .some((item) => item.permissionId === permissionId),
            protectedPermissionId,
          ),
        )
        .toBe(false)
      await expect
        .poll(() =>
          memberPage.evaluate(
            ({ sheetId }) =>
              window.__COLLABORATIVE_SHEET_E2E__?.getCellEditable(
                sheetId,
                0,
                0,
              ),
            { sheetId: protectedSheetId },
          ),
        )
        .toBe(true)
      await expect
        .poll(() =>
          memberPage.evaluate(
            ({ sheetId }) =>
              window.__COLLABORATIVE_SHEET_E2E__?.getCellValue(
                sheetId,
                0,
                0,
              ),
            { sheetId: protectedSheetId },
          ),
        )
        .toBe(protectedValue)

      await openDetailVersions(memberPage, 'spreadsheet')
      const protectedVersionDrawer = memberPage.getByRole('dialog', {
        name: '文档版本',
        exact: true,
      })
      await protectedVersionDrawer
        .locator('.el-timeline-item')
        .first()
        .getByRole('button', { name: '查看', exact: true })
        .click()
      await memberPage.waitForFunction(() =>
        Boolean(window.__SPREADSHEET_VERSION_PREVIEW_E2E__),
      )
      await expect
        .poll(() =>
          memberPage.evaluate(
            ({ sheetId }) =>
              window.__SPREADSHEET_VERSION_PREVIEW_E2E__?.getCellViewable(
                sheetId,
                0,
                0,
              ),
            { sheetId: protectedSheetId },
          ),
        )
        .toBe(false)
      await memberPage.keyboard.press('Escape')
      await expect(
        memberPage.getByRole('dialog', { name: /版本预览/ }),
      ).toHaveCount(0)
      await memberPage.keyboard.press('Escape')
    } finally {
      await ownerPermissionPage.close()
    }

    page.once('dialog', (dialog) => dialog.accept())
    const removalReload = memberPage.waitForEvent('domcontentloaded')
    await memberRow.getByRole('button', { name: '移除' }).click()
    await expect(memberRow).toHaveCount(0)
    await removalReload
    // The access-change notification toast also has role=alert.
    const memberAccessError = memberPage.locator('.standalone-spreadsheet__error')
    await expect(memberAccessError).toContainText('无法打开文档')
    await expect(memberAccessError).toContainText(
      '文档已被删除、移入回收站，或你没有访问权限。',
    )
    await memberDialog
      .getByRole('button', { name: '关闭成员管理' })
      .click()
    await expect(memberDialog).toHaveCount(0)

    await stableLifecycleDocument.getByRole('button', { name: '分享' }).click()
    const shareDialog = page.getByRole('dialog', {
      name: `分享${lifecycleTitle}`,
    })
    await expect(shareDialog).toBeVisible()
    await expect(shareDialog.getByLabel('链接权限')).toHaveValue('viewer')
    await expect(shareDialog.getByLabel('有效期')).toHaveValue('7d')
    await expect(shareDialog.getByText('访问密码')).toHaveCount(0)
    await expect(shareDialog.getByRole('button', { name: '取消分享' })).toHaveCount(0)
    await shareDialog.getByRole('button', { name: '创建分享链接' }).click()
    const viewerShareLink = await shareDialog
      .getByLabel('新分享链接')
      .inputValue()
    expect(viewerShareLink).toContain('/share/')

    await memberPage.goto(viewerShareLink)
    await expect(memberPage).toHaveURL(/\/collaborative-sheet\/[0-9a-f-]{36}\?share=/)
    await expect(
      memberPage.getByTestId('collaboration-connection'),
    ).toHaveAttribute('data-status', 'connected')
    await expect(
      memberPage.getByTestId('collaboration-readonly'),
    ).toBeVisible()

    await shareDialog.getByLabel('链接权限').selectOption('editor')
    await shareDialog.getByLabel('有效期').selectOption('30d')
    await shareDialog.getByRole('button', { name: '创建分享链接' }).click()
    await expect
      .poll(() => shareDialog.getByLabel('新分享链接').inputValue())
      .not.toBe(viewerShareLink)
    const editorShareLink = await shareDialog
      .getByLabel('新分享链接')
      .inputValue()

    await memberPage.goto(editorShareLink)
    await expect(
      memberPage.getByTestId('collaboration-connection'),
    ).toHaveAttribute('data-status', 'connected')
    await expect(
      memberPage.getByTestId('collaboration-readonly'),
    ).toHaveCount(0)
    await shareDialog.getByRole('button', { name: '关闭分享窗口' }).click()
  } finally {
    await memberContext.close()
    await cleanupDatabaseTestUsers(memberDatabase, [
      memberGrant.user.userId,
    ])
    await cleanupDatabaseTestUsers(memberDatabase, [
      viewerGrant.user.userId,
    ])
    await memberDatabase.close()
  }

  await stableLifecycleDocument
    .getByRole('button', { name: '移到回收站' })
    .click()
  await page
    .getByRole('dialog', { name: '移到回收站' })
    .getByRole('button', { name: '确定' })
    .click()
  await expect(stableLifecycleDocument).toHaveCount(0)

  await page.goto(lifecyclePath)
  const accessError = page.getByRole('alert')
  await expect(accessError.locator('.el-result')).toBeVisible()
  await expect(accessError).toContainText('无法打开文档')
  await expect(accessError).toContainText(
    '文档已被删除、移入回收站，或你没有访问权限。',
  )
  await expect(accessError).not.toContainText(
    'You do not have access to this document.',
  )
  await accessError.getByRole('link', { name: '返回文档列表' }).click()
  await page.getByRole('menuitem', { name: '回收站', exact: true }).click()
  await expect(page.getByRole('heading', { name: '回收站' })).toBeVisible()
  await expect(stableLifecycleDocument).toContainText(lifecycleTitle)
  await stableLifecycleDocument.getByRole('button', { name: '恢复' }).click()
  await expect(stableLifecycleDocument).toHaveCount(0)

  await page.getByRole('menuitem', { name: '我的文档', exact: true }).click()
  await expect(stableLifecycleDocument).toContainText(lifecycleTitle)
  await stableLifecycleDocument
    .getByRole('button', { name: '移到回收站' })
    .click()
  await page
    .getByRole('dialog', { name: '移到回收站' })
    .getByRole('button', { name: '确定' })
    .click()
  await page.getByRole('menuitem', { name: '回收站', exact: true }).click()
  await expect(stableLifecycleDocument).toContainText(lifecycleTitle)
  page.once('dialog', (dialog) => dialog.accept())
  await stableLifecycleDocument
    .getByRole('button', { name: '永久删除' })
    .click()
  await expect(stableLifecycleDocument).toHaveCount(0)

  await page.getByRole('button', { name: '退出登录', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  await page.goto('/collaborative-sheet/demo')
  await expect(page).toHaveURL(/\/login\?redirect=/)
})

test('imports DOCX into the collaborative Word model and survives refresh', async ({
  page,
}) => {
  await page.goto('/login')
  await page.getByLabel('工号').fill('local')
  await page.getByLabel('密码').fill('weaveoffice-local')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/$/)

  const docxImportTitle = `Word导入-${randomUUID()}`
  await followDocumentWindow(page, async () => page.locator('input[type="file"][accept*=".docx"]').setInputFiles({
    name: `${docxImportTitle}.docx`,
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: await createDocxFixture(),
  }))
  await expect(page).toHaveURL(/\/collaborative-document\/[0-9a-f-]{36}$/)
  await expect(page.locator('.document-page__title')).toHaveText(
    docxImportTitle,
  )
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute(
    'data-status',
    'connected',
  )
  await expect
    .poll(() =>
      page.evaluate(() => {
        const driver = window.__COLLABORATIVE_DOCUMENT_E2E__
        return {
          hasHeading: driver?.getDataStream().includes('导入标题') ?? false,
          imageCount: Object.keys(driver?.getDrawings() ?? {}).length,
          listCount: Object.keys(driver?.getLists() ?? {}).length,
          tableCount: Object.keys(driver?.getTableSource() ?? {}).length,
        }
      }),
    )
    .toEqual({
      hasHeading: true,
      imageCount: 1,
      listCount: 1,
      tableCount: 1,
    })

  await page.reload()
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute(
    'data-status',
    'connected',
  )
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__COLLABORATIVE_DOCUMENT_E2E__
            ?.getDataStream()
            .includes('张三') ?? false,
      ),
    )
    .toBe(true)

  const downloadPromise = page.waitForEvent('download')
  const exportButton = page.getByRole('button', { name: '导出 DOCX' })
  await expect(exportButton).toHaveClass(/el-button/u)
  await exportButton.click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe(`${docxImportTitle}.docx`)
  const downloadStream = await download.createReadStream()
  if (!downloadStream) {
    throw new Error('The exported DOCX download stream is unavailable.')
  }
  const chunks: Buffer[] = []
  for await (const chunk of downloadStream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const exportedDocument = await createDocxImporter().importDocx(
    Buffer.concat(chunks),
    { fileName: '浏览器导出.docx' },
  )
  expect(exportedDocument.document.body?.dataStream).toContain('导入标题')
  expect(exportedDocument.stats.tableCount).toBe(1)
  expect(exportedDocument.stats.imageCount).toBe(1)

  await page.goto('/')
  const importedWordDocument = page.locator('.document-card').filter({
    has: page.getByRole('link', { name: docxImportTitle, exact: true }),
  })
  await importedWordDocument.getByRole('button', { name: '移到回收站' }).click()
  await page
    .getByRole('dialog', { name: '移到回收站' })
    .getByRole('button', { name: '确定' })
    .click()
  await page.getByRole('menuitem', { name: '回收站', exact: true }).click()
  const trashedImportedWordDocument = page
    .locator('.document-card')
    .filter({ hasText: docxImportTitle })
  page.once('dialog', (dialog) => dialog.accept())
  await trashedImportedWordDocument
    .getByRole('button', { name: '永久删除' })
    .click()
  await expect(trashedImportedWordDocument).toHaveCount(0)
})
