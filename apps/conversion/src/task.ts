import { createDocxImporter, encodeInitialDocumentUpdate } from '@weaveoffice/document-import'
import { decodeCollaborativeDocumentUpdate, exportDocumentToDocx } from '@weaveoffice/document-export'
import { importXlsWorkbook, importXlsxWorkbook, encodeInitialWorkbookUpdate } from '@weaveoffice/spreadsheet-import'
import { decodeCollaborativeWorkbookUpdateWithFeatures, exportWorkbookToXlsxWithFeatures } from '@weaveoffice/spreadsheet-export'
import { OfficeConversionError, parseDocumentFileSource, type OfficeConversionOperation } from '@weaveoffice/shared'
import { checkOfficeArchiveBudget, packFrame, unpackFrame, readBoundedBody, type ConversionConfig } from '@weaveoffice/office-conversion'
import { checkDocumentBudget, checkWorkbookBudget } from './model-budget.js'
import type { TaskProgress } from './diagnostics.js'

export async function executeConversion(input: Uint8Array, operation: OfficeConversionOperation, config: ConversionConfig,
  report: (progress: TaskProgress) => void = () => {}): Promise<Buffer> {
  report({ stage: 'unpack' })
  const { metadata, parts } = unpackFrame(input)
  const body = parts[0]
  if (!body || parts.length !== 1) throw new OfficeConversionError('CONVERSION_PROTOCOL_INVALID', '转换请求无效。', 400)
  report({ stage: 'validateInput', payloadBytes: body.byteLength })
  if (body.byteLength > (operation.startsWith('import-') ? config.limits.maxInputBytes : config.maxOutputBytes)) throw new OfficeConversionError('CONVERSION_RESOURCE_LIMIT', '输入超过配置的大小限制。', 413)
  if (operation.startsWith('import-')) {
    if (typeof metadata.fileName !== 'string' || metadata.fileName.length > 255) throw new OfficeConversionError('CONVERSION_PROTOCOL_INVALID', '文件名无效。', 400)
    try {
      if (operation !== 'import-xls') {
        report({ stage: 'archiveCheck' })
        await checkOfficeArchiveBudget(body, config.limits, operation === 'import-xlsx' ? 'xlsx' : 'docx')
      }
    } catch (error) {
      if (error instanceof OfficeConversionError && error.code === 'CONVERSION_ARCHIVE_INVALID') throw new OfficeConversionError(operation === 'import-xlsx' ? 'XLSX_FILE_INVALID' : 'DOCX_FILE_INVALID', '文件结构损坏、加密或使用了不支持的 ZIP 结构。', 400)
      throw error
    }
    report({ stage: 'import' })
    const imported = operation === 'import-xls'
      ? await importXlsWorkbook(body, { fileName: metadata.fileName, limits: config.limits })
      : operation === 'import-xlsx'
      ? await importXlsxWorkbook(body, { fileName: metadata.fileName, limits: config.limits })
      : await createDocxImporter(config.limits).importDocx(body, { fileName: metadata.fileName })
    report({ stage: 'encode' })
    const initialUpdate = 'workbook' in imported
      ? encodeInitialWorkbookUpdate(imported.workbook, imported.features)
      : encodeInitialDocumentUpdate(imported.document)
    report({ stage: 'pack' })
    const title = 'workbook' in imported ? imported.workbook.name : imported.document.title
    return packFrame({ title, stats: imported.stats, warnings: imported.warnings, images: imported.imageFiles.map(({ body: _body, ...image }) => image) }, [initialUpdate, ...imported.imageFiles.map(image => image.body)])
  }
  report({ stage: 'decode' })
  let imageCount = 0, imageBytes = 0
  let imageError: unknown
  let imageFailureReported = false
  const fetchImage = async (source: string, context: { status?: number }) => {
    const reference = parseDocumentFileSource(source)
    if (!reference) return undefined
    if (++imageCount > config.limits.maxImages) throw new OfficeConversionError('CONVERSION_RESOURCE_LIMIT', '导出图片数量超过配置限制。', 413)
    if (typeof metadata.imageJobId !== 'string' || metadata.imageJobId.length > 1024 || !/^[A-Za-z0-9_.-]+$/u.test(metadata.imageJobId)) throw new OfficeConversionError('CONVERSION_IMAGE_UNAVAILABLE', '图片读取上下文无效。', 409)
    const response = await fetch(`${config.apiInternalUrl}/internal/conversion/images/${metadata.imageJobId}/${reference.fileId}`, {
      headers: { authorization: `Bearer ${config.token}` }, signal: AbortSignal.timeout(config.taskTimeoutMs),
    })
    context.status = response.status
    if (!response.ok || !response.body) throw new OfficeConversionError('CONVERSION_IMAGE_UNAVAILABLE', '无法读取当前文档的图片，请检查权限及对象存储。', 409)
    const frame = unpackFrame(await readBoundedBody(response.body, config.limits.maxImageBytes + 1024 * 1024))
    if (typeof frame.metadata.contentType !== 'string' || frame.parts.length !== 1 || !frame.parts[0]) throw new OfficeConversionError('CONVERSION_PROTOCOL_INVALID', '图片返回数据无效。', 502)
    imageBytes += frame.parts[0].byteLength
    if (frame.parts[0].byteLength > config.limits.maxImageBytes || imageBytes > config.limits.maxImageTotalBytes) throw new OfficeConversionError('CONVERSION_RESOURCE_LIMIT', '导出图片大小超过配置限制。', 413)
    return { bytes: frame.parts[0], contentType: frame.metadata.contentType }
  }
  // Native DOCX export resolves drawings with Promise.all. Bound network reads
  // here so a document cannot start hundreds of S3 downloads in the API at once.
  let imageFetches = 0
  const imageWaiters: Array<() => void> = []
  const imageCache = new Map<string, ReturnType<typeof fetchImage>>()
  const resolveImage = (source: string): ReturnType<typeof fetchImage> => {
    const key = parseDocumentFileSource(source)?.fileId ?? source
    const cached = imageCache.get(key)
    if (cached) return cached
    const result = (async () => {
      if (imageFetches >= config.maxImageFetches) await new Promise<void>(resolve => imageWaiters.push(resolve))
      else imageFetches++
      const started = performance.now()
      const context: { status?: number } = {}
      try {
        return await fetchImage(source, context)
      } catch (error) {
        if (!imageFailureReported) {
          report({ stage: 'fetchImage', imageHttpStatus: context.status, imageElapsedMs: Math.round(performance.now() - started) })
          imageFailureReported = true
        }
        throw error
      } finally {
        const next = imageWaiters.shift()
        if (next) next()
        else imageFetches--
      }
    })()
    imageCache.set(key, result)
    return result
  }
  if (operation === 'export-xlsx') {
    const readAccess = metadata.readAccess
    if (!readAccess || typeof readAccess !== 'object' || typeof (readAccess as Record<string, unknown>).currentUserId !== 'string' || typeof (readAccess as Record<string, unknown>).isOwner !== 'boolean') throw new OfficeConversionError('CONVERSION_PROTOCOL_INVALID', '缺少可信的导出权限上下文。', 400)
    const decoded = decodeCollaborativeWorkbookUpdateWithFeatures(body, readAccess as { currentUserId: string; isOwner: boolean })
    report({ stage: 'modelCheck' })
    checkWorkbookBudget(decoded.workbook, config.limits)
    report({ stage: 'export' })
    const result = await exportWorkbookToXlsxWithFeatures(decoded.workbook, decoded.features, { resolveImage })
    report({ stage: 'pack' })
    return packFrame({ warnings: result.warnings }, [result.data])
  }
  try {
    const document = decodeCollaborativeDocumentUpdate(body)
    report({ stage: 'modelCheck' })
    checkDocumentBudget(document, config.limits)
    report({ stage: 'export' })
    const data = await exportDocumentToDocx(document, {
      async resolveImage(source) {
        try { return await resolveImage(source) } catch (error) { imageError = error; throw error }
      },
    })
    report({ stage: 'pack' })
    return packFrame({}, [data])
  } catch (error) { throw imageError ?? error }
}
