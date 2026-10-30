import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

const sheetId = 'sheet-1'

async function mount(page: Page, room: string, readOnly = false): Promise<void> {
  await page.goto('/login')
  await page.evaluate(async ({ room, readOnly }) => {
    const dataPath = '/src/features/collaborative-sheet/data/blank-workbook.ts'
    const lifecyclePath = '/src/features/collaborative-sheet/services/create-collaborative-spreadsheet-lifecycle.ts'
    const connectionPath = '/src/features/collaborative-sheet/collaboration/websocket-collaboration-session.ts'
    const editorPath = '/src/features/collaborative-sheet/services/create-standalone-spreadsheet.ts'
    const data = await import(dataPath) as typeof import('../apps/web/src/features/collaborative-sheet/data/blank-workbook')
    const lifecycle = await import(lifecyclePath) as typeof import('../apps/web/src/features/collaborative-sheet/services/create-collaborative-spreadsheet-lifecycle')
    const connection = await import(connectionPath) as typeof import('../apps/web/src/features/collaborative-sheet/collaboration/websocket-collaboration-session')
    const editor = await import(editorPath) as typeof import('../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet')
    await import('/src/features/collaborative-sheet/styles/univer.css')
    const host = document.createElement('div')
    host.style.position = 'fixed'; host.style.inset = '0'
    document.body.replaceChildren(host)
    const session = await lifecycle.createCollaborativeSpreadsheetLifecycle({
      container: host, documentId: room, initialWorkbookData: data.createBlankWorkbook(room),
      readOnly, canManagePermissions: !readOnly,
      user: { id: readOnly ? 'viewer' : 'editor', name: readOnly ? 'Viewer' : 'Editor' },
      onAwarenessChange() {},
      factories: {
        createCollaborationSession: connection.createWebsocketCollaborationSession,
        createSpreadsheetSession: editor.createStandaloneSpreadsheet,
      },
    })
    window.__COLLABORATIVE_SHEET_E2E__ = session.testDriver
    window.addEventListener('pagehide', () => session.dispose(), { once: true })
  }, { room, readOnly })
}

async function imageSize(page: Page, drawingId: string) {
  return page.evaluate(({ sheetId, drawingId }) => {
    const layout = window.__COLLABORATIVE_SHEET_E2E__!.getFloatingImageLayout(sheetId, drawingId)
    return layout && {
      model: { width: layout.model.width, height: layout.model.height },
      rendered: layout.rendered && { width: layout.rendered.width, height: layout.rendered.height },
    }
  }, { sheetId, drawingId })
}

const permissionMessage = '该范围已被保护，目前无编辑权限。如需编辑，请联系创建者。'

test('existing image edit panel keeps anchor controls without the new transparency feature', async ({ page }) => {
  await mount(page, `drawing-panel-${randomUUID()}`)
  const id = await page.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!
    .insertFloatingImage(sheetId, 3, 3, 240, 120), sheetId)
  await expect.poll(() => imageSize(page, id)).toEqual({
    model: { width: 240, height: 120 }, rendered: { width: 240, height: 120 },
  })
  const image = await page.evaluate(({ sheetId, id }) => window.__COLLABORATIVE_SHEET_E2E__!
    .getFloatingImageLayout(sheetId, id)?.rendered, { sheetId, id })
  expect(image).toBeTruthy()
  const canvas = await page.locator('canvas[id^="univer-sheet-main-canvas_"]').boundingBox()
  expect(canvas).toBeTruthy()
  // The native image popup first opens a dropdown, whose Edit item is a
  // menuitem, not a standalone button. Wait for render-stage UI registration.
  const trigger = page.locator('[data-u-comp="rect-popup"] [data-slot="dropdown-menu-trigger"]')
  await expect.poll(async () => {
    await page.mouse.click(canvas!.x + 100, canvas!.y + 40)
    await page.mouse.click(canvas!.x + image!.left + 80, canvas!.y + image!.top + 40)
    return trigger.count()
  }, { timeout: 10_000 }).toBeGreaterThan(0)
  await trigger.click({ timeout: 5000 })
  await page.getByRole('menuitem', { name: '编辑', exact: true }).click({ timeout: 5000 })
  await expect(page.getByText('编辑图片', { exact: true })).toBeVisible()
  await expect(page.getByText('锚点属性', { exact: true })).toBeVisible()
  await expect(page.getByText('透明度', { exact: true })).toHaveCount(0)
})

test('viewer replays floating image insert/move/remove and row/column sizes without edit permission dialogs', async ({ browser }) => {
  const editor = await browser.newPage(); const viewer = await browser.newPage()
  const errors: string[] = []
  viewer.on('pageerror', error => errors.push(error.message))
  const room = `drawing-viewer-${randomUUID()}`
  try {
    await mount(editor, room); await mount(viewer, room, true)
    const id = await editor.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.insertFloatingImage(sheetId, 3, 3, 240, 120), sheetId)
    await expect.poll(() => viewer.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getFloatingImages(sheetId), sheetId))
      .toEqual([{ drawingId: id, width: 240, height: 120 }])
    await expect(viewer.getByText(permissionMessage, { exact: true })).toHaveCount(0)
    await editor.evaluate(({ sheetId, id }) => window.__COLLABORATIVE_SHEET_E2E__!.moveFloatingImage(sheetId, id, 5, 5), { sheetId, id })
    await expect.poll(() => viewer.evaluate(({ sheetId, id }) => window.__COLLABORATIVE_SHEET_E2E__!.getFloatingImageLayout(sheetId, id)?.model, { sheetId, id }))
      .toEqual(await editor.evaluate(({ sheetId, id }) => window.__COLLABORATIVE_SHEET_E2E__!.getFloatingImageLayout(sheetId, id)?.model, { sheetId, id }))
    await expect(viewer.getByText(permissionMessage, { exact: true })).toHaveCount(0)
    expect(await viewer.evaluate(({ sheetId, id }) => window.__COLLABORATIVE_SHEET_E2E__!.setFloatingImageSize(sheetId, id, 500, 500), { sheetId, id })).toBe(false)
    // The rejection above is a real local write attempt; dismiss its expected dialog.
    const dismiss = viewer.getByRole('button', { name: /^(确认|确定)$/ }).last()
    if (await dismiss.isVisible()) await dismiss.click()
    await editor.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.setRowHeight(sheetId, 6, 90); d.setColumnWidth(sheetId, 6, 190)
    }, sheetId)
    await expect.poll(() => viewer.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      return [d.getRowHeight(sheetId, 6), d.getColumnWidth(sheetId, 6)]
    }, sheetId)).toEqual([90, 190])
    await expect(viewer.getByText(permissionMessage, { exact: true })).toHaveCount(0)
    await editor.evaluate(({ sheetId, id }) => window.__COLLABORATIVE_SHEET_E2E__!.removeFloatingImage(sheetId, id), { sheetId, id })
    await expect.poll(() => viewer.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getFloatingImages(sheetId), sheetId)).toEqual([])
    await expect(viewer.getByText(permissionMessage, { exact: true })).toHaveCount(0)
    expect(errors).toEqual([])
    // Local viewer writes remain forbidden; the remote replay fix must not relax permissions.
    await viewer.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.setCellValue(sheetId, 20, 20, 'viewer-write')
    }, sheetId)
    expect(await viewer.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      return [d.getRowHeight(sheetId, 6), d.getColumnWidth(sheetId, 6), d.getCellValue(sheetId, 20, 20)]
    }, sheetId)).toEqual([90, 190, null])
  } finally { await editor.close(); await viewer.close() }
})

test('floating images keep model and canvas dimensions across cell resizing, sheet activation, refresh and explicit image resizing', async ({ browser }) => {
  const editor = await browser.newPage(); const peer = await browser.newPage()
  const room = `drawing-size-${randomUUID()}`
  try {
    await mount(editor, room); await mount(peer, room)
    const id = await editor.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.insertFloatingImage(sheetId, 3, 3, 240, 120), sheetId)
    const expected = { model: { width: 240, height: 120 }, rendered: { width: 240, height: 120 } }
    for (const page of [editor, peer]) await expect.poll(() => imageSize(page, id)).toEqual(expected)
    // Automatic row height is a derived mutation (no user resize command).
    await editor.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.setCellValue(sheetId, 4, 0, '自动行高验证：换行文字不应该让覆盖这一行的浮动图片随之伸缩。'.repeat(8))
      d.setCellWrap(sheetId, 4, 0, true)
    }, sheetId)
    await expect.poll(() => editor.evaluate(sheetId => window.__COLLABORATIVE_SHEET_E2E__!.getRowHeight(sheetId, 4), sheetId)).toBeGreaterThan(50)
    for (const page of [editor, peer]) await expect.poll(() => imageSize(page, id)).toEqual(expected)
    for (const [row, column, height, width] of [[4, 4, 150, 220], [3, 3, 100, 200], [0, 0, 60, 120], [4, 4, 20, 50]]) {
      await editor.evaluate(({ sheetId, row, column, height, width }) => {
        const d = window.__COLLABORATIVE_SHEET_E2E__!
        d.setRowHeight(sheetId, row!, height!); d.setColumnWidth(sheetId, column!, width!)
      }, { sheetId, row, column, height, width })
      for (const page of [editor, peer]) await expect.poll(() => imageSize(page, id)).toEqual(expected)
    }
    // A range resize covers the entire image, not only one anchor cell.
    await editor.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.setRowHeight(sheetId, 0, 40, 12); d.setColumnWidth(sheetId, 0, 90, 10)
    }, sheetId)
    for (const page of [editor, peer]) await expect.poll(() => imageSize(page, id)).toEqual(expected)
    const second = await editor.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.insertSheet('Other'))
    await expect.poll(() => peer.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.getSheetIds())).toContain(second)
    for (const page of [editor, peer]) {
      await page.evaluate(({ sheetId, second }) => {
        const d = window.__COLLABORATIVE_SHEET_E2E__!; d.setActiveSheet(second); d.setActiveSheet(sheetId)
      }, { sheetId, second })
      await expect.poll(() => imageSize(page, id)).toEqual(expected)
    }
    await mount(peer, room)
    await expect.poll(() => imageSize(peer, id)).toEqual(expected)
    // 1.2.0 initializes and refreshes images through native placement. Hidden
    // anchor rows/columns must not turn fixed pixel dimensions into cell sizes.
    await editor.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.stopUndoCapturing(); d.hideRows(sheetId, 3, 1); d.stopUndoCapturing()
    }, sheetId)
    for (const page of [editor, peer]) await expect.poll(() => imageSize(page, id)).toEqual(expected)
    await editor.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.undoShared())
    await editor.evaluate(sheetId => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!
      d.stopUndoCapturing(); d.hideColumns(sheetId, 3, 1); d.stopUndoCapturing()
    }, sheetId)
    for (const page of [editor, peer]) await expect.poll(() => imageSize(page, id)).toEqual(expected)
    await mount(peer, room)
    await expect.poll(() => imageSize(peer, id)).toEqual(expected)
    await editor.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.undoShared())
    await editor.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.stopUndoCapturing())
    await peer.evaluate(({ sheetId, id }) => window.__COLLABORATIVE_SHEET_E2E__!.setFloatingImageSize(sheetId, id, 360, 180), { sheetId, id })
    for (const page of [editor, peer]) await expect.poll(() => imageSize(page, id))
      .toEqual({ model: { width: 360, height: 180 }, rendered: { width: 360, height: 180 } })
    await editor.evaluate(({ sheetId, id }) => {
      const d = window.__COLLABORATIVE_SHEET_E2E__!; d.stopUndoCapturing()
      d.removeFloatingImage(sheetId, id); d.stopUndoCapturing(); d.undoShared()
    }, { sheetId, id })
    for (const page of [editor, peer]) await expect.poll(() => imageSize(page, id))
      .toEqual({ model: { width: 360, height: 180 }, rendered: { width: 360, height: 180 } })
  } finally { await editor.close(); await peer.close() }
})
