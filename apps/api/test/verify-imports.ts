import assert from 'node:assert/strict'
import { cleanupDatabaseTestUsers } from '../../../scripts/test-database-fixtures.js'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import type { ICellData } from '@univerjs/core'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import * as Y from 'yjs'
import {
  DOCUMENT_DRAWING_FIELD_PREFIX,
  parseDocumentFileSource,
  XLS_MIME_TYPE,
} from '@weaveoffice/shared'

import {
  createMySqlAuthenticationService,
  SESSION_COOKIE_NAME,
} from '@weaveoffice/auth'
import {
  createMySqlDatabase,
  readDatabaseConfig,
} from '@weaveoffice/database'
import { createMySqlDocumentService } from '@weaveoffice/documents'
import { createDocumentExporter } from '@weaveoffice/document-export'
import {
  createDocxImporter,
  DOCX_MIME_TYPE,
} from '@weaveoffice/document-import'
import {
  createMySqlCollaborationPersistence,
  createObjectStorageCollaborationSnapshotStore,
} from '@weaveoffice/collaboration-core'
import {
  createFileService,
  createMySqlUploadedFileMetadataService,
  FileServiceError,
  type FileService,
} from '@weaveoffice/files'
import {
  createS3ObjectStorage,
  readOptionalObjectStorageConfig,
} from '@weaveoffice/object-storage'
import { createSpreadsheetExporter, decodeCollaborativeWorkbookUpdateWithFeatures } from '@weaveoffice/spreadsheet-export'
import {
  createSpreadsheetImporter,
  XLSX_MIME_TYPE,
} from '@weaveoffice/spreadsheet-import'
import { createApiServer } from '../src/routes/index.js'
import { createDocxFixture } from '../../../packages/document-import/test/docx-fixture.js'
import { createNativeCellImageDocument } from '../../../packages/spreadsheet-export/test/cell-image-fixture.js'
import { createXlsFixture } from '../../../packages/spreadsheet-import/test/xls-fixture.js'

interface ImportedFileRow {
  content_type: string
  id: string
  object_key: string
  original_name: string
  purpose: string
  status: string
}

async function createXlsx(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const worksheet = workbook.addWorksheet('报价')
  worksheet.addRow(['项目', '单价', '数量', '金额'])
  worksheet.addRow(['设计', 9, 3, { formula: 'B2*C2', result: 27 }])
  worksheet.getCell('D2').numFmt = '¥#,##0.00'
  const imageId = workbook.addImage({
    base64:
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+4QZJXwAAAABJRU5ErkJggg==',
    extension: 'png',
  })
  worksheet.addImage(imageId, {
    tl: { col: 4, row: 1 },
    ext: { width: 96, height: 64 },
  })

  const data = await workbook.xlsx.writeBuffer()
  return Buffer.from(data as unknown as ArrayBuffer)
}

async function verify(): Promise<void> {
  const objectStorageConfig = readOptionalObjectStorageConfig()
  if (!objectStorageConfig) {
    throw new Error(
      'OBJECT_STORAGE_ENABLED=true is required for the import integration test.',
    )
  }
  const database = createMySqlDatabase(readDatabaseConfig())
  const objectStorage = createS3ObjectStorage(objectStorageConfig)
  const authentication = createMySqlAuthenticationService(database)
  const snapshots = createObjectStorageCollaborationSnapshotStore(objectStorage)
  const snapshotKeys = new Set<string>()
  const documents = createMySqlDocumentService(database, {
    ...snapshots,
    async save(input) {
      const result = await snapshots.save(input)
      snapshotKeys.add(result.objectKey)
      return result
    },
  })
  const files = createFileService({
    bucket: objectStorageConfig.bucket,
    metadata: createMySqlUploadedFileMetadataService(database),
    storage: objectStorage,
  })
  const exportPersistence = createMySqlCollaborationPersistence(database, {
    closeDatabaseOnClose: false,
    snapshots,
  })
  async function initialSnapshot(documentId: string) {
    const rows = await database.queryRows<{
      revision_no: string; collaboration_sequence: string; updates: string
      object_key: string; byte_size: string; sha256: string; etag: string | null
    }>(
      `select s.*, d.collaboration_sequence,
              (select count(*) from yjs_document_updates u where u.document_id = d.id) as updates
       from documents d join yjs_document_snapshots s on s.document_id = d.id where d.id = ?`,
      [documentId],
    )
    assert.equal(rows.length, 1)
    const row = rows[0]!
    assert.equal(Number(row.updates), 0)
    assert.equal(Number(row.collaboration_sequence), 1)
    assert.equal(Number(row.revision_no), 1)
    assert.ok(row.object_key.startsWith(`documents/${documentId}/collaboration-snapshots/1-`))
    assert.ok(row.etag)
    return snapshots.load({
      objectKey: row.object_key, byteSize: Number(row.byte_size), sha256: row.sha256, etag: row.etag,
    })
  }
  const server = createApiServer({
    authentication,
    documents,
    documentImporter: createDocxImporter(),
    documentExporter: createDocumentExporter(exportPersistence),
    files,
    spreadsheetImporter: createSpreadsheetImporter(),
    spreadsheetExporter: createSpreadsheetExporter(exportPersistence),
  })
  const suffix = randomUUID().slice(0, 8)
  let userId: string | undefined

  try {
    const owner = await authentication.register({
      userName: 'Import Owner',
      userId: `import-owner-${suffix}`,
      password: 'verification-password',
    })
    userId = owner.user.userId
    const cookie = `${SESSION_COOKIE_NAME}=${owner.token}`
    const xlsx = await createXlsx()
    const docx = await createDocxFixture()
    const xls = createXlsFixture(true)
    const sendXls = (fileName: string, payload = xls, authenticated = true) => server.inject({
      method: 'POST', url: `/api/v1/imports/xls?fileName=${encodeURIComponent(fileName)}`,
      headers: { 'content-type': XLS_MIME_TYPE, ...(authenticated ? { cookie } : {}) }, payload,
    })
    assert.equal((await sendXls('未登录.xls', xls, false)).statusCode, 401)
    assert.equal((await sendXls('文件名不符.xlsx')).statusCode, 400)
    const badXls = await sendXls('错误.xls', xlsx)
    assert.equal(badXls.statusCode, 400)
    assert.equal(badXls.json().error.code, 'XLS_FILE_INVALID')
    const importedXls = await sendXls('旧版报价.XLS')
    assert.equal(importedXls.statusCode, 201, importedXls.body)
    assert.equal(importedXls.json().document.title, '旧版报价')
    assert.equal(importedXls.json().document.role, 'owner')
    assert.equal(importedXls.json().import.sheetCount, 2)
    assert.match(importedXls.json().import.warnings[0], /旧版 XLS/)
    const legacyId = importedXls.json().document.id as string
    const legacyFiles = await database.queryRows<ImportedFileRow>('select * from uploaded_files where document_id = ?', [legacyId])
    assert.equal(legacyFiles.length, 1)
    assert.equal(legacyFiles[0]!.content_type, XLS_MIME_TYPE)
    assert.equal(legacyFiles[0]!.original_name, '旧版报价.XLS')
    assert.deepEqual((await objectStorage.getObject(legacyFiles[0]!.object_key)).body, new Uint8Array(xls))
    const legacyModel = decodeCollaborativeWorkbookUpdateWithFeatures(await initialSnapshot(legacyId), { currentUserId: userId, isOwner: true })
    const legacySheet = legacyModel.workbook.sheets[legacyModel.workbook.sheetOrder[0]!]!
    assert.equal(legacyModel.workbook.dateSystem, 'date1904')
    assert.equal(legacySheet.cellData?.[1]?.[0]?.v, '00123')
    assert.equal(legacySheet.cellData?.[1]?.[3]?.f, '=$B$2*$C$2')
    assert.equal((await documents.listMembers(userId, legacyId)).length, 1)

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
    const importedXlsxFiles = await database.queryRows<ImportedFileRow>(
      `select id, object_key, original_name, content_type, purpose, status
       from uploaded_files
       where document_id = ?`,
      [documentId],
    )
    assert.equal(importedXlsxFiles.length, 2)
    const importedXlsxFile = importedXlsxFiles.find(
      (file) => file.purpose === 'import',
    )
    const importedImageFile = importedXlsxFiles.find(
      (file) => file.purpose === 'image',
    )
    assert(importedXlsxFile)
    assert(importedImageFile)
    assert.equal(importedXlsxFile.original_name, '测试报价.xlsx')
    assert.equal(importedXlsxFile.status, 'ready')
    assert.equal(importedXlsxFile.content_type, XLSX_MIME_TYPE)
    assert.equal(importedImageFile.status, 'ready')
    assert.equal(importedImageFile.content_type, 'image/png')
    assert.deepEqual(
      (await objectStorage.getObject(importedXlsxFile.object_key)).body,
      new Uint8Array(xlsx),
    )
    assert.ok(
      (await objectStorage.getObject(importedImageFile.object_key)).body
        .byteLength > 0,
    )
    const update = await initialSnapshot(documentId)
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
    const cells = sheet.get('cells') as Y.Map<ICellData>
    const b2Key = `${rowOrder.get(1)}:${columnOrder.get(1)}`
    const d2Key = `${rowOrder.get(1)}:${columnOrder.get(3)}`
    assert.equal(cells.get(b2Key)?.v, 9)
    assert.equal(cells.get(d2Key)?.f, '=B2*C2')
    assert.equal(cells.get(d2Key)?.v, undefined)
    const drawings = sheet.get('drawings') as Y.Map<{
      imageSourceType?: string
      source?: string
    }>
    assert.equal(drawings.size, 1)
    const importedDrawing = [...drawings.values()][0]
    assert.equal(importedDrawing?.imageSourceType, 'UUID')
    assert.equal(
      parseDocumentFileSource(importedDrawing?.source ?? '')?.fileId,
      importedImageFile.id,
    )
    // Simulate a native in-cell insertion reusing this test document's stored
    // image. Verify the real authenticated API, initial snapshot, and S3 download.
    assert(importedDrawing?.source)
    const beforeCellImage = Y.encodeStateVector(yDocument)
    const imageRowId = rowOrder.get(2)
    const imageColumnId = columnOrder.get(0)
    assert(imageRowId)
    assert(imageColumnId)
    cells.set(`${imageRowId}:${imageColumnId}`, {
      p: createNativeCellImageDocument(importedDrawing.source),
      t: 1,
    })
    await exportPersistence.save(documentId, Y.encodeStateAsUpdate(yDocument, beforeCellImage))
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
    assert.equal(importedDocx.json().import.warningCount, 1)

    const importedDocxId = importedDocx.json().document.id as string
    const importedDocxFiles = await database.queryRows<ImportedFileRow>(
      `select id, object_key, original_name, content_type, purpose, status
       from uploaded_files
       where document_id = ?`,
      [importedDocxId],
    )
    assert.equal(importedDocxFiles.length, 2)
    const importedDocxFile = importedDocxFiles.find(
      (file) => file.purpose === 'import',
    )
    const importedDocxImageFile = importedDocxFiles.find(
      (file) => file.purpose === 'image',
    )
    assert(importedDocxFile)
    assert(importedDocxImageFile)
    assert.equal(importedDocxFile.original_name, '项目说明.docx')
    assert.equal(importedDocxFile.status, 'ready')
    assert.equal(importedDocxFile.content_type, DOCX_MIME_TYPE)
    assert.equal(importedDocxImageFile.original_name, 'image1.png')
    assert.equal(importedDocxImageFile.status, 'ready')
    assert.equal(importedDocxImageFile.content_type, 'image/png')
    assert.deepEqual(
      (await objectStorage.getObject(importedDocxFile.object_key)).body,
      new Uint8Array(docx),
    )
    assert.ok(
      (await objectStorage.getObject(importedDocxImageFile.object_key)).body
        .byteLength > 0,
    )
    const docxUpdate = await initialSnapshot(importedDocxId)
    const yDocxDocument = new Y.Doc()
    Y.applyUpdate(yDocxDocument, docxUpdate)
    assert.equal(yDocxDocument.getMap('documentMeta').get('kind'), 'document')
    assert.match(
      yDocxDocument.getText('documentContent').toString(),
      /导入标题/u,
    )
    assert.equal(yDocxDocument.getMap('documentTables').size, 1)
    const docxDrawings = yDocxDocument.getMap<Y.Map<unknown>>(
      'documentDrawings',
    )
    assert.equal(docxDrawings.size, 1)
    const importedDocxDrawing = [...docxDrawings.values()][0]
    const imageSourceType = importedDocxDrawing?.get(
      `${DOCUMENT_DRAWING_FIELD_PREFIX}imageSourceType`,
    )
    const imageSource = importedDocxDrawing?.get(
      `${DOCUMENT_DRAWING_FIELD_PREFIX}source`,
    )
    assert.equal(
      typeof imageSourceType === 'string'
        ? JSON.parse(imageSourceType)
        : undefined,
      'UUID',
    )
    assert.equal(
      parseDocumentFileSource(
        typeof imageSource === 'string' ? JSON.parse(imageSource) : '',
      )?.fileId,
      importedDocxImageFile.id,
    )
    yDocxDocument.destroy()

    const unauthenticatedDocxExport = await server.inject({
      method: 'GET',
      url: `/api/v1/documents/${importedDocxId}/export/docx`,
    })
    assert.equal(unauthenticatedDocxExport.statusCode, 401)

    const wrongDocxExport = await server.inject({
      method: 'GET',
      url: `/api/v1/documents/${documentId}/export/docx`,
      headers: { cookie },
    })
    assert.equal(wrongDocxExport.statusCode, 409)
    assert.equal(
      wrongDocxExport.json().error.code,
      'DOCUMENT_EXPORT_TYPE_MISMATCH',
    )

    const exportedDocxResponse = await server.inject({
      method: 'GET',
      url: `/api/v1/documents/${importedDocxId}/export/docx`,
      headers: { cookie },
    })
    assert.equal(exportedDocxResponse.statusCode, 200, exportedDocxResponse.body)
    assert.equal(exportedDocxResponse.headers['content-type'], DOCX_MIME_TYPE)
    assert.match(
      exportedDocxResponse.headers['content-disposition'] ?? '',
      /%E9%A1%B9%E7%9B%AE%E8%AF%B4%E6%98%8E\.docx/u,
    )
    const exportedDocx = await createDocxImporter().importDocx(
      exportedDocxResponse.rawPayload,
      { fileName: '导出文.docx' },
    )
    assert.match(exportedDocx.document.body?.dataStream ?? '', /导入标题/u)
    assert.equal(exportedDocx.stats.tableCount, 1)
    assert.equal(exportedDocx.stats.imageCount, 1)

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
    assert.equal(exportedWorkbook.worksheets[0]?.getImages().length, 2)
    assert.equal(exportedWorkbook.worksheets[0]?.getCell('A3').value, null)
    const exportedWarnings: unknown = JSON.parse(decodeURIComponent(
      exportedResponse.headers['x-weaveoffice-export-warnings'] ?? '[]',
    ))
    assert(Array.isArray(exportedWarnings))
    assert.equal(exportedWarnings.some((warning: unknown) =>
      typeof warning === 'string' && /单元格图片.*浮动图片/u.test(warning),
    ), true)
    const exportedZip = await JSZip.loadAsync(exportedBuffer)
    const exportedMedia = exportedZip.file(/^xl\/media\/[^/]+$/u)
    assert.equal(exportedMedia.length, 1, 'The floating and cell placements must share embedded media.')
    assert(exportedMedia[0])
    assert.deepEqual(
      new Uint8Array(await exportedMedia[0].async('uint8array')),
      (await objectStorage.getObject(importedImageFile.object_key)).body,
    )
    assert.equal(
      exportedWorkbook.worksheets[0]?.getCell('D2').numFmt,
      '¥#,##0.00',
    )

    const wpsBytes = await readFile(new URL('../../../excel-demo/内嵌图片.xlsx', import.meta.url))
    const wpsImport = await server.inject({
      method: 'POST', url: `/api/v1/imports/xlsx?fileName=${encodeURIComponent('内嵌图片.xlsx')}`,
      headers: { cookie, 'content-type': XLSX_MIME_TYPE }, payload: wpsBytes,
    })
    assert.equal(wpsImport.statusCode, 201, wpsImport.body)
    const wpsId = wpsImport.json<{ document: { id: string } }>().document.id
    const wpsFiles = await database.queryRows<ImportedFileRow>(
      'select id, object_key, original_name, content_type, purpose, status from uploaded_files where document_id = ?', [wpsId],
    )
    assert.equal(wpsFiles.length, 2, 'Keep the original XLSX and one extracted WPS image')
    const wpsImage = wpsFiles.find(file => file.purpose === 'image')
    assert.ok(wpsImage)
    assert.equal(wpsImage.status, 'ready')
    const wpsWorkbook = decodeCollaborativeWorkbookUpdateWithFeatures(await initialSnapshot(wpsId), { currentUserId: owner.user.userId, isOwner: true }).workbook
    const wpsCell = wpsWorkbook.sheets[wpsWorkbook.sheetOrder[0]!]!.cellData?.[0]?.[0]
    assert.equal(wpsCell?.f, undefined)
    const wpsDrawing = Object.values(wpsCell?.p?.drawings ?? {})[0] as { source?: string } | undefined
    assert.equal(parseDocumentFileSource(wpsDrawing?.source ?? '')?.fileId, wpsImage.id)
    const imageResponse = await server.inject({ method: 'GET', url: `/api/v1/documents/${wpsId}/files/${wpsImage.id}` })
    assert.equal(imageResponse.statusCode, 200)
    assert.deepEqual(new Uint8Array(imageResponse.rawPayload), (await objectStorage.getObject(wpsImage.object_key)).body)
    const wpsExport = await server.inject({ method: 'GET', url: `/api/v1/documents/${wpsId}/export/xlsx`, headers: { cookie } })
    assert.equal(wpsExport.statusCode, 200, wpsExport.body)
    const wpsExportedZip = await JSZip.loadAsync(wpsExport.rawPayload)
    assert.equal(wpsExportedZip.file(/^xl\/media\/[^/]+$/u).length, 1)
    const wpsSheetXml = await wpsExportedZip.file('xl/worksheets/sheet1.xml')!.async('string')
    assert.ok(!wpsSheetXml.includes('DISPIMG') && !wpsSheetXml.includes('#NAME?'))

    const beforeFailures = new Set(snapshotKeys)
    const failingFiles: FileService = {
      async prepareDocumentDownload() {
        throw new Error('Download is not used by this test.')
      },
      async download() {
        throw new Error('Download is not used by this test.')
      },
      async remove() {},
      async upload() {
        throw new FileServiceError(
          'FILE_CONTENT_UNAVAILABLE',
          'Injected object storage failure.',
        )
      },
    }
    const failureServer = createApiServer({
      authentication,
      documents,
      files: failingFiles,
      spreadsheetImporter: createSpreadsheetImporter(),
    })
    const beforeFailureRows = await database.queryRows<{ count: string }>(
      'select count(*) as count from documents where owner_id = ?',
      [userId],
    )
    try {
      for (const [kind, bytes, contentType] of [['xlsx', xlsx, XLSX_MIME_TYPE], ['xls', xls, XLS_MIME_TYPE]] as const) {
        const failedImport = await failureServer.inject({
          method: 'POST',
          url: `/api/v1/imports/${kind}?fileName=storage-failure.${kind}`,
          headers: { cookie, 'content-type': contentType },
          payload: bytes,
        })
        assert.equal(failedImport.statusCode, 503)
        assert.equal(
          failedImport.json().error.code,
          'FILE_CONTENT_UNAVAILABLE',
        )
      }
    } finally {
      await failureServer.close()
    }
    const compensatedKeys = [...snapshotKeys].filter(key => !beforeFailures.has(key))
    assert.equal(compensatedKeys.length, 2)
    for (const key of compensatedKeys) assert.equal(await objectStorage.headObject(key), null)
    const unavailable = createApiServer({
      authentication, files, spreadsheetImporter: createSpreadsheetImporter(),
      documents: createMySqlDocumentService(database, {
        ...snapshots, async save() { throw new Error('Injected snapshot upload failure') },
      }),
    })
    try {
      const failed = await unavailable.inject({
        method: 'POST', url: '/api/v1/imports/xlsx?fileName=failed.xlsx',
        headers: { cookie, 'content-type': XLSX_MIME_TYPE }, payload: xlsx,
      })
      assert.equal(failed.statusCode, 503)
      assert.equal(failed.json().error.code, 'FILE_CONTENT_UNAVAILABLE')
    } finally { await unavailable.close() }
    const afterFailureRows = await database.queryRows<{ count: string }>(
      'select count(*) as count from documents where owner_id = ?',
      [userId],
    )
    assert.equal(afterFailureRows[0]?.count, beforeFailureRows[0]?.count)

    console.log(
      'Document import/export API verification passed: XLS/XLSX/DOCX authentication, validation, atomic Yjs persistence, original XLS storage and compensation, type safety, WPS/native cell and floating images embedded from object storage, and downloadable content.',
    )
  } finally {
    await server.close()
    if (userId) {
      const filesToDelete = await database.queryRows<{ object_key: string }>(
        'select object_key from uploaded_files where owner_id = ?',
        [userId],
      )
      await Promise.all(
        filesToDelete.map((file) =>
          objectStorage.deleteObject(file.object_key),
        ),
      )
      await cleanupDatabaseTestUsers(database, [userId])
    }
    await exportPersistence.close()
    await Promise.all([...snapshotKeys].map(key => objectStorage.deleteObject(key)))
    await objectStorage.close()
    await database.close()
  }
}

await verify()
