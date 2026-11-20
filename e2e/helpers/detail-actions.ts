import type { Page } from '@playwright/test'

export async function openSpreadsheetMoreActions(page: Page): Promise<void> {
  await page.getByRole('button', { name: '更多操作', exact: true }).click()
}

export async function openDetailVersions(page: Page, type: 'spreadsheet' | 'document'): Promise<void> {
  if (type === 'spreadsheet') {
    await openSpreadsheetMoreActions(page)
    await page.getByRole('menuitem', { name: '查看版本', exact: true }).click()
  } else {
    await page.getByRole('button', { name: '查看版本', exact: true }).click()
  }
}

export async function clickDetailExport(page: Page, type: 'spreadsheet' | 'document'): Promise<void> {
  if (type === 'spreadsheet') {
    await openSpreadsheetMoreActions(page)
    await page.getByRole('menuitem', { name: '导出 XLSX', exact: true }).click()
  } else {
    await page.getByRole('button', { name: '导出 DOCX', exact: true }).click()
  }
}
