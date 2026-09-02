import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import ExcelJS from 'exceljs'
import * as Y from 'yjs'

import {
  createPostgresAuthenticationService,
  SESSION_COOKIE_NAME,
} from '@weaveoffice/auth'
import {
  createPostgresDatabase,
  readDatabaseConfig,
} from '@weaveoffice/database'
import { createPostgresDocumentService } from '@weaveoffice/documents'
import {
  createDocxImporter,
  DOCX_MIME_TYPE,
} from '@weaveoffice/document-import'
import { createPostgresCollaborationPersistence } from '@weaveoffice/collaboration-core'
import { createSpreadsheetExporter } from '@weaveoffice/spreadsheet-export'
import {
  createSpreadsheetImporter,
  XLSX_MIME_TYPE,
} from '@weaveoffice/spreadsheet-import'
import { createApiServer } from '../src/routes/index.js'
import { createDocxFixture } from '../../../packages/document-import/test/docx-fixture.js'

interface UpdateRow {
  sequence: string
  update: Buffer
}

async function createXlsx(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const worksheet = workbook.addWorksheet('报价')
  worksheet.addRow(['项目', '单价', '数量', '金额'])
  worksheet.addRow(['设计', 9, 3, { formula: 'B2*C2', result: 27 }])
  worksheet.getCell('D2').numFmt = '¥#,##0.00'

  const data = await workbook.xlsx.writeBuffer()
  return Buffer.from(data as unknown as ArrayBuffer)
}

async function verify(): Promise<void> {
  const database = createPostgresDatabase(readDatabaseConfig())
  const authentication = createPostgresAuthenticationService(database)
  const documents = createPostgresDocumentService(database)
  const exportPersistence = createPostgresCollaborationPersistence(database, {
    closeDatabaseOnClose: false,
  })
  const server = createApiServer({
    authentication,
    documents,
    documentImporter: createDocxImporter(),
    spreadsheetImporter: createSpreadsheetImporter(),
    spreadsheetExporter: createSpreadsheetExporter(exportPersistence),
  })
  const suffix = randomUUID()
  let userId: string | undefined

  try {
    const owner = await authentication.register({
      displayName: 'Import Owner',
      email: `import-owner-${suffix}@example.test`,
      password: 'verification-password',
    })
    userId = owner.user.id
    const cookie = `${SESSION_COOKIE_NAME}=${owner.token}`
    const xlsx = await createXlsx()
    const docx = await createDocxFixture()

    const unauthenticated = await server.inject({
      method: 'POST',
      url: '/api/v1/imports/xlsx?fileName=unauthenticated.xlsx',
      headers: { 'content-type': XLSX_MIME_TYPE },
      payload: xlsx,
    })
    assert.equal(unauthenticated.statusCode, 401)

    const invalid = await server.inject({
      method: 'POST',
      url: '/api/v1/imports/xlsx?fileName=invalid.xlsx',
      headers: { cookie, 'content-type': XLSX_MIME_TYPE },
      payload: Buffer.from([1, 2, 3]),
    })
    assert.equal(invalid.statusCode, 400)
    assert.equal(invalid.json().error.code, 'XLSX_FILE_INVALID')

    const unauthenticatedDocx = await server.inject({
      method: 'POST',
      url: '/api/v1/imports/docx?fileName=unauthenticated.docx',
      headers: { 'content-type': DOCX_MIME_TYPE },
      payload: docx,
    })
    assert.equal(unauthenticatedDocx.statusCode, 401)

    const invalidDocx = await server.inject({
      method: 'POST',
      url: '/api/v1/imports/docx?fileName=invalid.docx',
      headers: { cookie, 'content-type': DOCX_MIME_TYPE },
      payload: Buffer.from([1, 2, 3]),
    })
    assert.equal(invalidDocx.statusCode, 400)
    assert.equal(invalidDocx.json().error.code, 'DOCX_FILE_INVALID')

    const imported = await server.inject({
      method: 'POST',
      url: '/api/v1/imports/xlsx?fileName=%E6%B5%8B%E8%AF%95%E6%8A%A5%E4%BB%B7.xlsx',
      headers: { cookie, 'content-type': XLSX_MIME_TYPE },
      payload: xlsx,
    })
    assert.equal(imported.statusCode, 201, imported.body)
    assert.equal(imported.json().document.title, '测试报价')
    assert.equal(imported.json().document.role, 'owner')
    assert.equal(imported.json().import.sheetCount, 1)
    assert.equal(imported.json().import.populatedCellCount, 8)
    assert.deepEqual(imported.json().import.warnings, [])

    const documentId = imported.json().document.id as string
    const persisted = await database.pool.query<UpdateRow>(
      `select sequence::text as sequence, update
       from yjs_document_updates
       where document_id = $1`,
      [documentId],
    )
    assert.equal(persisted.rows.length, 1)
    assert.equal(persisted.rows[0]?.sequence, '1')

    const documentRow = await database.pool.query<{
      collaboration_sequence: string
    }>(
      `select collaboration_sequence::text
       from documents
       where id = $1`,
      [documentId],
    )
    assert.equal(documentRow.rows[0]?.collaboration_sequence, '1')

    const update = persisted.rows[0]?.update
    assert(update)
    const yDocument = new Y.Doc()
    Y.applyUpdate(yDocument, update)
    assert.equal(yDocument.getMap('workbookMeta').get('name'), '测试报价')

    const sheetId = yDocument.getArray<string>('sheetOrder').get(0)
    assert(sheetId)
    const sheet = yDocument.getMap<Y.Map<unknown>>('sheets').get(sheetId)
    assert(sheet)
    assert.equal((sheet.get('meta') as Y.Map<unknown>).get('name'), '报价')

    const rowOrder = sheet.get('rowOrder') as Y.Array<string>
    const columnOrder = sheet.get('columnOrder') as Y.Array<string>
    const cells = sheet.get('cells') as Y.Map<{ f?: string; v?: unknown }>
    const b2Key = `${rowOrder.get(1)}:${columnOrder.get(1)}`
    const d2Key = `${rowOrder.get(1)}:${columnOrder.get(3)}`
    assert.equal(cells.get(b2Key)?.v, 9)
    assert.equal(cells.get(d2Key)?.f, '=B2*C2')
    assert.equal(cells.get(d2Key)?.v, undefined)
    yDocument.destroy()

    const importedDocx = await server.inject({
      method: 'POST',
      url: '/api/v1/imports/docx?fileName=%E9%A1%B9%E7%9B%AE%E8%AF%B4%E6%98%8E.docx',
      headers: { cookie, 'content-type': DOCX_MIME_TYPE },
      payload: docx,
    })
    assert.equal(importedDocx.statusCode, 201, importedDocx.body)
    assert.equal(importedDocx.json().document.title, '项目说明')
    assert.equal(importedDocx.json().document.type, 'document')
    assert.equal(importedDocx.json().document.role, 'owner')
    assert.equal(importedDocx.json().import.tableCount, 1)
    assert.equal(importedDocx.json().import.imageCount, 1)
    assert.equal(importedDocx.json().import.warningCount, 0)

    const importedDocxId = importedDocx.json().document.id as string
    const persistedDocx = await database.pool.query<UpdateRow>(
      `select sequence::text as sequence, update
       from yjs_document_updates
       where document_id = $1`,
      [importedDocxId],
    )
    assert.equal(persistedDocx.rows.length, 1)
    assert.equal(persistedDocx.rows[0]?.sequence, '1')
    const docxUpdate = persistedDocx.rows[0]?.update
    assert(docxUpdate)
    const yDocxDocument = new Y.Doc()
    Y.applyUpdate(yDocxDocument, docxUpdate)
    assert.equal(yDocxDocument.getMap('documentMeta').get('kind'), 'document')
    assert.match(
      yDocxDocument.getText('documentContent').toString(),
      /导入标题/u,
    )
    assert.equal(yDocxDocument.getMap('documentTables').size, 1)
    assert.equal(yDocxDocument.getMap('documentDrawings').size, 1)
    yDocxDocument.destroy()

    const unauthenticatedExport = await server.inject({
      method: 'GET',
      url: `/api/v1/documents/${documentId}/export/xlsx`,
    })
    assert.equal(unauthenticatedExport.statusCode, 401)

    const exportedResponse = await server.inject({
      method: 'GET',
      url: `/api/v1/documents/${documentId}/export/xlsx`,
      headers: { cookie },
    })
    assert.equal(exportedResponse.statusCode, 200, exportedResponse.body)
    assert.equal(exportedResponse.headers['content-type'], XLSX_MIME_TYPE)
    assert.match(
      exportedResponse.headers['content-disposition'] ?? '',
      /filename\*=UTF-8''/u,
    )
    const exportedWorkbook = new ExcelJS.Workbook()
    const exportedBuffer = exportedResponse.rawPayload
    const exportedArrayBuffer = new ArrayBuffer(exportedBuffer.byteLength)
    new Uint8Array(exportedArrayBuffer).set(exportedBuffer)
    await exportedWorkbook.xlsx.load(exportedArrayBuffer)
    assert.equal(exportedWorkbook.worksheets[0]?.name, '报价')
    assert.equal(exportedWorkbook.worksheets[0]?.getCell('B2').value, 9)
    assert.equal(exportedWorkbook.worksheets[0]?.getCell('D2').formula, 'B2*C2')
    assert.equal(
      exportedWorkbook.worksheets[0]?.getCell('D2').numFmt,
      '¥#,##0.00',
    )

    console.log(
      'Document import/export API verification passed: XLSX and DOCX authentication, validation, atomic Yjs persistence, and downloadable XLSX content.',
    )
  } finally {
    await server.close()
    if (userId) {
      await database.pool.query('delete from documents where owner_id = $1', [
        userId,
      ])
      await database.pool.query('delete from users where id = $1', [userId])
    }
    await database.close()
  }
}

await verify()
