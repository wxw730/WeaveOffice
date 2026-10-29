import assert from 'node:assert/strict'

import type { IWorkbookData, LocaleType } from '@univerjs/core'
import {
  SESSION_COOKIE_NAME,
  type AuthenticationService,
  type DocumentMemberRole,
} from '@weaveoffice/auth'
import type { FileService } from '@weaveoffice/files'
import {
  readSpreadsheetDimensionOrder,
  XLSX_MIME_TYPE,
  type CollaborativeSpreadsheetPermissionRule,
} from '@weaveoffice/shared'
import { createSpreadsheetExporter } from '@weaveoffice/spreadsheet-export'
import { encodeInitialWorkbookUpdate } from '@weaveoffice/spreadsheet-import'
import ExcelJS from 'exceljs'
import * as Y from 'yjs'

import { createApiServer, type ApiServer } from '../src/routes/index.js'

const privateValue = 'PRIVATE_PERMISSION_TEST'
const imageId = '12345678-1234-4123-8123-123456789abc'
const shareToken = 's'.repeat(32)
const workbook: IWorkbookData = {
  id: 'permission-export-test',
  name: '导出权限测试',
  appVersion: '0.1.0',
  locale: 'zhCN' as LocaleType,
  styles: {},
  sheetOrder: ['main', 'hidden'],
  sheets: {
    main: {
      id: 'main',
      name: '公开工作表',
      rowCount: 8,
      columnCount: 8,
      cellData: {
        0: { 0: { v: 'public', t: 1 } },
        1: { 1: { v: privateValue, t: 1 } },
        2: { 0: { v: 10, t: 2 }, 1: { f: '=A3*2' } },
      },
    },
    hidden: {
      id: 'hidden',
      name: '隐藏工作表',
      hidden: 1,
      rowCount: 8,
      columnCount: 8,
      cellData: { 0: { 0: { v: privateValue, t: 1 } } },
    },
  },
}

type RuleInput = Partial<CollaborativeSpreadsheetPermissionRule> & {
  sheetId?: string
  row?: number
  column?: number
}

function sheetRoot(document: Y.Doc, sheetId = 'main'): Y.Map<unknown> {
  const root = document.getMap<Y.Map<unknown>>('sheets').get(sheetId)
  assert(root instanceof Y.Map)
  return root
}

function childMap(root: Y.Map<unknown>, key: string): Y.Map<unknown> {
  const value = root.get(key)
  assert(value instanceof Y.Map)
  return value
}

function createSnapshot(
  inputs: RuleInput[] = [],
  mutate?: (document: Y.Doc) => void,
): Uint8Array {
  const document = new Y.Doc()
  try {
    Y.applyUpdate(document, encodeInitialWorkbookUpdate(workbook))
    for (const [index, input] of inputs.entries()) {
      const root = sheetRoot(document, input.sheetId)
      const rows = readSpreadsheetDimensionOrder(root, 'row')
      const columns = readSpreadsheetDimensionOrder(root, 'column')
      const unitType = input.unitType ?? 'range'
      const rowId = rows[input.row ?? 1]!
      const columnId = columns[input.column ?? 1]!
      const permissionId = `permission-${index}`
      const rule: CollaborativeSpreadsheetPermissionRule = {
        createdBy: input.createdBy ?? 'owner',
        description: 'permission-test',
        editSubjects: input.editSubjects ?? [],
        editState: input.editState ?? 'onlyMe',
        nativeRuleId: permissionId,
        permissionId,
        ranges: input.ranges ?? (unitType === 'worksheet' ? [] : [{
          startRowId: rowId,
          endRowId: rowId,
          startColumnId: columnId,
          endColumnId: columnId,
        }]),
        strategies: [],
        unitType,
        viewMode: input.viewMode ?? 'ownerOnly',
        viewSubjects: input.viewSubjects ?? [],
      }
      childMap(root, 'permissionRules').set(
        permissionId,
        new Y.Map<unknown>(Object.entries(rule)),
      )
    }
    mutate?.(document)
    return Y.encodeStateAsUpdate(document)
  } finally {
    document.destroy()
  }
}

async function verify(): Promise<void> {
  const snapshots = new Map<string, Uint8Array>([
    ['open', createSnapshot()],
    ['restricted', createSnapshot([{}])],
    ['edit-only', createSnapshot([{ viewMode: 'allMembers' }])],
    ['specified-view', createSnapshot([{
      viewMode: 'specified', viewSubjects: [{ id: 'viewer', type: 'user' }],
    }])],
    ['specified-edit', createSnapshot([{
      viewMode: 'specified', editState: 'designedUserCanEdit',
      editSubjects: [{ id: 'editor', type: 'user' }],
    }])],
    ['mixed-rules', createSnapshot([
      { viewMode: 'allMembers' },
      { row: 2, column: 2 },
    ])],
    ['whole-sheet', createSnapshot([{ unitType: 'worksheet' }])],
    ['whole-sheet-readable', createSnapshot([{
      unitType: 'worksheet', viewMode: 'allMembers',
    }])],
    ['hidden-restricted', createSnapshot([{ sheetId: 'hidden' }])],
    ['hidden-sheet-restricted', createSnapshot([{
      sheetId: 'hidden', unitType: 'worksheet',
    }])],
    ['blank-restricted', createSnapshot([{ row: 7, column: 7 }])],
    ['previous-owner', createSnapshot([{ createdBy: 'viewer' }])],
    ['shared-specified', createSnapshot([{
      viewMode: 'specified', viewSubjects: [{ id: 'shared', type: 'user' }],
    }])],
    ['group-not-user', createSnapshot([{
      viewMode: 'specified', viewSubjects: [{ id: 'viewer', type: 'group' }],
    }])],
    ['orphan-range', createSnapshot([{
      ranges: [{
        startRowId: 'deleted-row', endRowId: 'deleted-row',
        startColumnId: 'deleted-column', endColumnId: 'deleted-column',
      }],
    }])],
    ['fallback-sheet', createSnapshot([{ sheetId: 'hidden' }], (document) => {
      document.getArray<string>('sheetOrder').delete(1)
    })],
    ['corrupt-rule', createSnapshot([], (document) => {
      childMap(sheetRoot(document), 'permissionRules').set('broken', 'invalid')
    })],
    ['corrupt-view-mode', createSnapshot([{}], (document) => {
      const rule = childMap(sheetRoot(document), 'permissionRules').get('permission-0')
      assert(rule instanceof Y.Map)
      rule.set('viewMode', 'unknown')
    })],
    ['missing-rules', createSnapshot([], (document) => {
      sheetRoot(document).delete('permissionRules')
    })],
    ['legacy-open', createSnapshot([], (document) => {
      document.getMap('collaborationMeta').set('schemaVersion', 5)
      sheetRoot(document).delete('permissionRules')
      sheetRoot(document, 'hidden').delete('permissionRules')
    })],
  ])
  for (const [key, rangeType] of [['row-restricted', 1], ['column-restricted', 2]] as const) {
    snapshots.set(key, createSnapshot([{}], (document) => {
      const root = sheetRoot(document)
      const rows = readSpreadsheetDimensionOrder(root, 'row')
      const columns = readSpreadsheetDimensionOrder(root, 'column')
      const rule = childMap(root, 'permissionRules').get('permission-0')
      assert(rule instanceof Y.Map)
      rule.set('ranges', [{
        startRowId: rows[rangeType === 1 ? 1 : 0],
        endRowId: rows[rangeType === 1 ? 1 : 7],
        startColumnId: columns[rangeType === 2 ? 1 : 0],
        endColumnId: columns[rangeType === 2 ? 1 : 7],
        rangeType,
      }])
    }))
  }
  snapshots.set('restricted-image', createSnapshot([{}], (document) => {
    childMap(sheetRoot(document), 'drawings').set('image', {
      drawingId: 'image', drawingType: 0, imageSourceType: 'UUID',
      source: `weaveoffice-file://${imageId}/image.png`,
      transform: { width: 80, height: 60 },
      sheetTransform: {
        from: { row: 1, column: 1, rowOffset: 0, columnOffset: 0 },
        to: { row: 3, column: 3, rowOffset: 0, columnOffset: 0 },
      },
    })
  }))

  const roles: Record<string, DocumentMemberRole> = {
    owner: 'owner', editor: 'editor', viewer: 'viewer', shared: 'viewer',
  }
  const authentication: AuthenticationService = {
    async authenticate(token) {
      return roles[token] || token === 'outsider'
        ? { userId: token, userName: token }
        : null
    },
    async authorizeDocument(token, collaborationKey, suppliedShareToken) {
      const role = roles[token]
      if (
        !role ||
        (!snapshots.has(collaborationKey) && collaborationKey !== 'word') ||
        (token === 'shared' && suppliedShareToken !== shareToken)
      ) return null
      return {
        document: {
          id: collaborationKey, collaborationGeneration: 1,
          title: '导出权限测试',
          type: collaborationKey === 'word' ? 'document' : 'spreadsheet',
        },
        role, user: { userId: token, userName: token },
      }
    },
    async login() { return null },
    async logout() {},
    async register() { throw new Error('Not used by export test.') },
  }
  let loadCount = 0
  const spreadsheetExporter = createSpreadsheetExporter({
    async load(key) {
      loadCount += 1
      return snapshots.get(key) ?? null
    },
  })
  let imageReadCount = 0
  const files: FileService = {
    async prepareDocumentDownload() { throw new Error('Not used by export test.') },
    async download(fileId, documentId) {
      imageReadCount += 1
      assert.equal(fileId, imageId)
      const body = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+4QZJXwAAAABJRU5ErkJggg==',
        'base64',
      )
      return {
        body,
        file: {
          id: fileId, documentId, ownerId: 'owner', purpose: 'image',
          bucket: 'test', objectKey: 'image.png', originalName: 'image.png',
          contentType: 'image/png', byteSize: body.byteLength, sha256: '0'.repeat(64),
          etag: 'test', status: 'ready', createdAt: new Date(), updatedAt: new Date(),
          deletedAt: null,
        },
      }
    },
    async remove() {},
    async upload() { throw new Error('Not used by export test.') },
  }
  const server = createApiServer({ authentication, spreadsheetExporter })
  const imageServer = createApiServer({ authentication, spreadsheetExporter, files })
  let caseCount = 0

  async function exportAs(
    key: string,
    user: string,
    status: number,
    target: ApiServer = server,
    query = user === 'shared' ? `?shareToken=${shareToken}` : '',
    errorCode = 'XLSX_EXPORT_VIEW_ACCESS_DENIED',
  ) {
    const initialLoads = loadCount
    const response = await target.inject({
      method: 'GET', url: `/api/v1/documents/${key}/export/xlsx${query}`,
      headers: user ? { cookie: `${SESSION_COOKIE_NAME}=${user}` } : {},
    })
    assert.equal(response.statusCode, status, `${key}/${user}: ${response.body}`)
    if (status === 200) {
      assert.equal(response.headers['content-type'], XLSX_MIME_TYPE)
      assert.match(String(response.headers['content-disposition']), /attachment/u)
    } else {
      assert.equal(response.headers['content-disposition'], undefined)
      assert(!response.body.includes(privateValue))
      if (status === 403 || status === 409) {
        assert.equal(response.json().error.code, errorCode)
      }
    }
    assert.equal(loadCount - initialLoads, status === 401 || status === 400 || (
      errorCode === 'DOCUMENT_ACCESS_DENIED' || errorCode === 'DOCUMENT_EXPORT_TYPE_MISMATCH'
    ) ? 0 : 1, 'Check and conversion must share one persistence load.')
    caseCount += 1
    return response
  }

  try {
    await exportAs('restricted', '', 401)
    await exportAs('restricted', 'outsider', 403, server, '', 'DOCUMENT_ACCESS_DENIED')
    await exportAs('restricted', 'viewer', 403)
    await exportAs('restricted', 'editor', 403)
    const ownerExport = await exportAs('restricted', 'owner', 200)
    const exported = new ExcelJS.Workbook()
    await exported.xlsx.load(new Uint8Array(ownerExport.rawPayload).buffer)
    assert.equal(exported.getWorksheet('公开工作表')?.getCell('B2').value, privateValue)
    assert.equal(exported.getWorksheet('隐藏工作表')?.state, 'hidden')
    assert.equal(exported.getWorksheet('隐藏工作表')?.getCell('A1').value, privateValue)
    assert.equal(exported.getWorksheet('公开工作表')?.getCell('B3').formula, 'A3*2')

    for (const key of ['open', 'edit-only', 'whole-sheet-readable', 'orphan-range', 'legacy-open']) {
      await exportAs(key, 'viewer', 200)
    }
    await exportAs('edit-only', 'editor', 200)
    await exportAs('specified-view', 'viewer', 200)
    await exportAs('specified-view', 'editor', 403)
    await exportAs('specified-edit', 'editor', 200)
    await exportAs('specified-edit', 'viewer', 403)

    for (const key of [
      'mixed-rules', 'whole-sheet', 'hidden-restricted', 'hidden-sheet-restricted',
      'blank-restricted', 'row-restricted', 'column-restricted', 'previous-owner',
      'group-not-user', 'fallback-sheet',
    ]) {
      await exportAs(key, 'viewer', 403)
      await exportAs(key, 'owner', 200)
    }
    await exportAs('open', 'shared', 200)
    await exportAs('restricted', 'shared', 403)
    await exportAs('shared-specified', 'shared', 200)
    await exportAs('open', 'shared', 403, server, '', 'DOCUMENT_ACCESS_DENIED')
    await exportAs('restricted', 'viewer', 400, server, '?isOwner=true')
    await exportAs('word', 'owner', 409, server, '', 'DOCUMENT_EXPORT_TYPE_MISMATCH')

    for (const key of ['corrupt-rule', 'corrupt-view-mode', 'missing-rules']) {
      await exportAs(key, 'viewer', 500)
    }
    await exportAs('restricted-image', 'viewer', 403, imageServer)
    assert.equal(imageReadCount, 0, 'Denied export must not download stored images.')
    const ownerImageExport = await exportAs('restricted-image', 'owner', 200, imageServer)
    assert.equal(imageReadCount, 1)
    const imageWorkbook = new ExcelJS.Workbook()
    await imageWorkbook.xlsx.load(new Uint8Array(ownerImageExport.rawPayload).buffer)
    assert.equal(imageWorkbook.getWorksheet('公开工作表')?.getImages().length, 1)

    // Changes to persisted rules are observed on every request, without caching.
    snapshots.set('restricted', createSnapshot([{ viewMode: 'allMembers' }]))
    await exportAs('restricted', 'viewer', 200)
    snapshots.set('restricted', createSnapshot([{}]))
    await exportAs('restricted', 'viewer', 403)
    snapshots.set('restricted', createSnapshot())
    await exportAs('restricted', 'viewer', 200)
  } finally {
    await Promise.all([server.close(), imageServer.close()])
  }
  console.log(`XLSX export permission verification passed: ${caseCount} HTTP cases; full-view gating, hidden/blank ranges, role/share policy, fail-closed rules, single-load conversion and image read ordering.`)
}

await verify()
