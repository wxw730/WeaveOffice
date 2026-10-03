import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import * as Y from 'yjs'
import JSZip from 'jszip'
import { createCollaborationServer } from '../apps/collaboration/src/main.js'
import type { CollaborationPersistence } from '../packages/collaboration-core/src/index.js'
import { encodeInitialWorkbookUpdate, importXlsxWorkbook } from '../packages/spreadsheet-import/src/index.js'
import { decodeCollaborativeWorkbookUpdateWithFeatures, exportWorkbookToXlsxWithFeatures } from '../packages/spreadsheet-export/src/index.js'
import { createDateSystemFixture, fixtureDateSerial } from '../packages/spreadsheet-import/test/date-system-fixture.js'

async function display(page: Page, sheetId: string, row: number, column: number): Promise<string> {
  return page.evaluate(({ sheetId, row, column }) =>
    window.__COLLABORATIVE_SHEET_E2E__!.getCellDisplayValue(sheetId, row, column), { sheetId, row, column })
}

async function value(page: Page, sheetId: string, row: number, column: number) {
  return page.evaluate(({ sheetId, row, column }) =>
    window.__COLLABORATIVE_SHEET_E2E__!.getCellValue(sheetId, row, column), { sheetId, row, column })
}

for (const date1904 of [false, true]) {
  test(`XLSX ${date1904 ? '1904' : '1900'} dates: native keyboard edit, formulas, validation, two peers, refresh and export`, async ({ browser }) => {
    const room = `dates-${randomUUID()}`
    const imported = await importXlsxWorkbook(await createDateSystemFixture(date1904), {
      fileName: 'dates.xlsx', workbookId: room,
    })
    const sheetId = imported.workbook.sheetOrder[0]!
    const serial = fixtureDateSerial(date1904)
    const durable = new Y.Doc()
    Y.applyUpdate(durable, encodeInitialWorkbookUpdate(imported.workbook, imported.features))
    const persistence: CollaborationPersistence = {
      async load() { return Y.encodeStateAsUpdate(durable) },
      async save(_id, update) { Y.applyUpdate(durable, update) },
      async compact() {}, async replace() { return 1 }, async close() {},
    }
    const server = createCollaborationServer({ host: '127.0.0.1', port: 0, persistence, compactAfterUpdates: 0 })
    const address = await server.listen()
    const contexts = await Promise.all([browser.newContext(), browser.newContext()])
    const errors: string[] = []
    const open = async (page: Page): Promise<void> => {
      await page.goto(`/collaborative-sheet/${room}`)
      await page.waitForFunction(() => Boolean(window.__COLLABORATIVE_SHEET_E2E__))
      await expect(page.getByTestId('collaboration-connection')).toHaveAttribute('data-status', 'connected')
    }
    try {
      for (const context of contexts) await context.route('**/runtime-config.json', route => route.fulfill({ json: {
        collaboration: { webSocketUrl: `ws://127.0.0.1:${address.port}/collaboration`, roomIdleTimeoutMinutes: 3 },
      } }))
      const a = await contexts[0]!.newPage(), b = await contexts[1]!.newPage()
      for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
      await open(a); await open(b)
      for (const page of [a, b]) {
        await expect.poll(() => display(page, sheetId, 0, 0)).toBe('2026-10-03')
        await expect.poll(() => display(page, sheetId, 0, 1)).toBe('2026-10-03 12:30:00')
        await expect.poll(() => display(page, sheetId, 1, 1)).toBe('2026-10-03')
        // Facade getValue() returns formatted dates; the persisted numeric
        // serial is checked separately below, without changing our E2E driver.
        await expect.poll(() => value(page, sheetId, 1, 1)).toBe('2026-10-03')
        await expect.poll(() => value(page, sheetId, 2, 1)).toBe(2026)
        await expect.poll(() => value(page, sheetId, 4, 1)).toBe(2)
        expect(await value(page, sheetId, 1, 0)).toBe(44836)
        expect(await value(page, sheetId, 2, 0)).toBe('2026-10-03')
        expect(await display(page, sheetId, 3, 0)).toBe('12:00:00')
        expect(await display(page, sheetId, 4, 0)).toBe('60:00')
        expect(await page.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getDataValidation(sheetId, 5, 0), sheetId))
          .toMatchObject({ type: 'date', formula1: String(serial - 2), formula2: String(serial + 28) })
      }

      // Native date editing, not a direct Yjs/numeric write: enter and leave
      // edit mode unchanged, then type a different date through the keyboard.
      const nameBox = a.locator('[data-u-comp="defined-name"] input')
      await nameBox.fill('A1'); await a.keyboard.press('Enter'); await a.keyboard.press('Escape')
      await a.keyboard.press('F2'); await a.keyboard.press('Enter')
      for (const page of [a, b]) await expect.poll(() => value(page, sheetId, 0, 0)).toBe('2026-10-03')
      await nameBox.fill('A1'); await a.keyboard.press('Enter'); await a.keyboard.press('Escape')
      await a.keyboard.type('2026-10-04'); await a.keyboard.press('Enter')
      for (const page of [a, b]) {
        await expect.poll(() => value(page, sheetId, 0, 0)).toBe('2026-10-04')
        await expect.poll(() => display(page, sheetId, 3, 1)).toBe('2026-10-05')
        await expect.poll(() => value(page, sheetId, 4, 1)).toBe(3)
      }
      // Native formula entry still calculates with the retained date system.
      await b.locator('[data-u-comp="defined-name"] input').fill('B2')
      await b.keyboard.press('Enter'); await b.keyboard.press('Escape')
      await b.keyboard.type('=DATE(2026,10,6)'); await b.keyboard.press('Enter')
      for (const page of [a, b]) {
        await expect.poll(() => display(page, sheetId, 1, 1)).toBe('2026-10-06')
        await expect.poll(() => value(page, sheetId, 1, 1)).toBe('2026-10-06')
      }

      // Real date validation accepts an in-range date and rejects an outside
      // date in either epoch; checking only stored thresholds is insufficient.
      await nameBox.fill('A6'); await a.keyboard.press('Enter'); await a.keyboard.press('Escape')
      await a.keyboard.type('2026-10-12'); await a.keyboard.press('Enter')
      for (const page of [a, b]) await expect.poll(() => display(page, sheetId, 5, 0)).toBe('2026-10-12')
      await nameBox.fill('A6'); await a.keyboard.press('Enter'); await a.keyboard.press('Escape')
      await a.keyboard.type('2026-11-01'); await a.keyboard.press('Enter')
      const rejection = a.getByRole('dialog')
      await expect(rejection).toBeVisible()
      await rejection.getByRole('button', { name: '确定', exact: true }).click()
      await a.keyboard.press('Escape')
      for (const page of [a, b]) await expect.poll(() => display(page, sheetId, 5, 0)).toBe('2026-10-12')
      await b.reload(); await b.waitForFunction(() => Boolean(window.__COLLABORATIVE_SHEET_E2E__))
      await expect.poll(() => display(b, sheetId, 0, 0)).toBe('2026-10-04')
      await expect.poll(() => display(b, sheetId, 1, 1)).toBe('2026-10-06')
      await expect.poll(() => durable.getMap('workbookMeta').get('dateSystem')).toBe(date1904 ? 'date1904' : 'date1900')
      await expect.poll(() => decodeCollaborativeWorkbookUpdateWithFeatures(Y.encodeStateAsUpdate(durable))
        .workbook.sheets[sheetId]?.cellData?.[0]?.[0]?.v).toBe(serial + 1)

      const decoded = decodeCollaborativeWorkbookUpdateWithFeatures(Y.encodeStateAsUpdate(durable))
      const result = await exportWorkbookToXlsxWithFeatures(decoded.workbook, decoded.features)
      expect(result.warnings).toEqual([])
      const zip = await JSZip.loadAsync(result.data)
      const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string')
      expect(xml).toContain(`<formula1>${serial - 2}</formula1>`)
      const reimported = await importXlsxWorkbook(result.data, { fileName: 'export.xlsx' })
      const reimportedId = reimported.workbook.sheetOrder[0]!
      expect(reimported.workbook.dateSystem).toBe(date1904 ? 'date1904' : 'date1900')
      expect(reimported.workbook.sheets[reimportedId]?.cellData?.[0]?.[0]?.v).toBe(serial + 1)
      expect(reimported.workbook.sheets[reimportedId]?.cellData?.[1]?.[1]?.f).toBe('=DATE(2026,10,6)')
      expect(errors).toEqual([])
    } finally {
      for (const context of contexts) await context.close()
      await server.close()
      durable.destroy()
    }
  })
}
