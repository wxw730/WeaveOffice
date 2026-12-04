import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

const sheetId = 'budget-sheet'

declare global {
  interface Window {
    __SHEET_RESIZE_PAINT_DIAGNOSTIC__?: {
      blankSamples: number
      samples: number
      observer: ResizeObserver
    }
  }
}

async function ready(page: Page, path: string): Promise<void> {
  await page.goto(path)
  await page.waitForFunction(() => Boolean(window.__COLLABORATIVE_SHEET_E2E__))
}

async function expectCanvasFits(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[id^="univer-sheet-main-canvas_"]')
    const parent = canvas?.parentElement
    if (!canvas || !parent) return false
    const canvasRect = canvas.getBoundingClientRect()
    const parentRect = parent.getBoundingClientRect()
    return Math.abs(canvasRect.width - parentRect.width) < 1 && Math.abs(canvasRect.height - parentRect.height) < 1
  })).toBe(true)
}

async function expectIdleAvailable(page: Page): Promise<void> {
  // A continuous formula/filter cycle starves this callback in the regression.
  expect(await page.evaluate(() => new Promise<boolean>(resolve => {
    requestIdleCallback(deadline => resolve(!deadline.didTimeout), { timeout: 3000 })
  }))).toBe(true)
}

test('formula columns with a filter settle and resize repeatedly without reload', async ({ page }) => {
  await ready(page, `/collaborative-sheet/filter-resize-${randomUUID()}`)
  await page.evaluate(sheetId => {
    const driver = window.__COLLABORATIVE_SHEET_E2E__!
    const rows = Array.from({ length: 75 }, (_, index) => [index + 1, `=A${index + 2}*2`, `=B${index + 2}-A${index + 2}`])
    driver.setCellValues(sheetId, 1, 0, rows)
    driver.createSharedFilter(sheetId, 0, 0, 76, 4)
  }, sheetId)
  await expect.poll(() => page.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getCellValue(sheetId, 75, 2), sheetId)).toBe(75)
  await expectIdleAvailable(page)
  for (const [width, height] of [[1000, 800], [800, 700], [1440, 960], [1000, 800]]) {
    await page.setViewportSize({ width: width!, height: height! })
    await expectCanvasFits(page)
  }
  const canvas = await page.locator('canvas[id^="univer-sheet-main-canvas_"]').boundingBox()
  expect(canvas).toBeTruthy()
  await page.mouse.move(canvas!.x + canvas!.width / 2, canvas!.y + canvas!.height / 2)
  await page.mouse.wheel(600, 0)
  await expect.poll(() => page.evaluate(sheetId => {
    const scroll = window.__COLLABORATIVE_SHEET_E2E__!.getScrollPosition(sheetId)
    return scroll.offsetX > 0 || scroll.sheetViewStartColumn > 0
  }, sheetId)).toBe(true)
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__COLLABORATIVE_SHEET_E2E__))
  await expectCanvasFits(page)
  await expectIdleAvailable(page)
})

test('formula-based shared/personal filters and SUBTOTAL follow remote edits and undo/redo', async ({ browser }) => {
  const first = await browser.newPage()
  const second = await browser.newPage()
  const path = `/collaborative-sheet/filter-formula-${randomUUID()}`
  const state = (page: Page) => page.evaluate(sheetId => {
    const driver = window.__COLLABORATIVE_SHEET_E2E__!
    return { rows: driver.getFilteredOutRows(sheetId).sort((a, b) => a - b), total: driver.getCellValue(sheetId, 0, 5) }
  }, sheetId)
  try {
    await ready(first, path)
    await ready(second, path)
    await first.evaluate(sheetId => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__!
      driver.setCellValues(sheetId, 0, 0, [['Input'], [1], [2], [3]])
      // The demo's B column has a currency number format. Use plain E so
      // native value-filter criteria are "2"/"6", not formatted currency.
      driver.setCellValues(sheetId, 0, 4, [['Calculated'], ['=A2*2'], ['=A3*2'], ['=A4*2']])
      driver.setCellValue(sheetId, 0, 5, '=SUBTOTAL(9,E2:E4)')
      driver.createSharedFilter(sheetId, 0, 0, 4, 5)
      driver.setSharedFilterValues(sheetId, 4, ['2', '6'])
    }, sheetId)
    for (const page of [first, second]) await expect.poll(() => state(page)).toEqual({ rows: [2], total: 8 })
    await second.evaluate(sheetId => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__!
      driver.stopUndoCapturing()
      driver.setCellValue(sheetId, 2, 0, 3)
      driver.stopUndoCapturing()
    }, sheetId)
    for (const page of [first, second]) await expect.poll(() => state(page)).toEqual({ rows: [], total: 14 })
    await second.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.undoShared())
    for (const page of [first, second]) await expect.poll(() => state(page)).toEqual({ rows: [2], total: 8 })
    await second.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.redoShared())
    for (const page of [first, second]) await expect.poll(() => state(page)).toEqual({ rows: [], total: 14 })
    await first.evaluate(sheetId => {
      const driver = window.__COLLABORATIVE_SHEET_E2E__!
      driver.setSharedFilterMode(false)
      driver.setSharedFilterValues(sheetId, 4, ['2'])
    }, sheetId)
    await expect.poll(() => state(first)).toEqual({ rows: [2, 3], total: 2 })
    await expect.poll(() => state(second)).toEqual({ rows: [], total: 14 })
    await second.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.setCellValue(sheetId, 1, 0, 2), sheetId)
    await expect.poll(() => state(first)).toEqual({ rows: [1, 2, 3], total: 0 })
    await expect.poll(() => state(second)).toEqual({ rows: [1], total: 12 })
    await first.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.setSharedFilterMode(true))
    await expect.poll(() => state(first)).toEqual({ rows: [1], total: 12 })
    for (const page of [first, second]) await expectIdleAvailable(page)
  } finally {
    await first.close()
    await second.close()
  }
})

test('continuous resizing uses native sizing without blank prepaint canvas samples', async ({ page }) => {
  await ready(page, `/collaborative-sheet/resize-paint-${randomUUID()}`)
  await expectCanvasFits(page)
  await expect.poll(() => page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[id^="univer-sheet-main-canvas_"]')
    return canvas?.getContext('2d')?.getImageData(12, 12, 1, 1).data[3] ?? 0
  })).toBeGreaterThan(0)
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[id^="univer-sheet-main-canvas_"]')!
    const context = canvas.getContext('2d')!
    const state = {
      blankSamples: 0,
      samples: 0,
      // ResizeObserver delivers after animation callbacks, before paint. This
      // catches clearing the canvas after Univer has already drawn that frame.
      observer: new ResizeObserver(() => {
        state.samples += 1
        const blank = [[12, 12], [150, 80], [500, 150]].every(([x, y]) =>
          context.getImageData(Math.min(x!, canvas.width - 1), Math.min(y!, canvas.height - 1), 1, 1).data[3] === 0,
        )
        if (blank) state.blankSamples += 1
      }),
    }
    window.__SHEET_RESIZE_PAINT_DIAGNOSTIC__ = state
    state.observer.observe(canvas)
  })
  try {
    for (let index = 0; index < 24; index += 1) {
      await page.setViewportSize({ width: 1440 - index * 20, height: 960 - index * 5 })
      await page.waitForTimeout(24)
    }
    await expectCanvasFits(page)
    const samples = await page.evaluate(() => {
      const state = window.__SHEET_RESIZE_PAINT_DIAGNOSTIC__!
      return { samples: state.samples, blankSamples: state.blankSamples }
    })
    expect(samples.samples).toBeGreaterThanOrEqual(2)
    expect(samples.blankSamples).toBe(0)
  } finally {
    await page.evaluate(() => {
      window.__SHEET_RESIZE_PAINT_DIAGNOSTIC__?.observer.disconnect()
      delete window.__SHEET_RESIZE_PAINT_DIAGNOSTIC__
    })
  }
})
