import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { OfficeConversionError, createDocumentFileSource, type OfficeConversionOperation } from '@weaveoffice/shared'
import { packFrame, unpackFrame, readBoundedBody, CONVERSION_CONTENT_TYPE } from './protocol.js'
import { readInternalHttpUrl } from './config.js'

export interface ConversionImage { body: Uint8Array; contentType: string; fileId: string; originalName: string }
export interface ConvertedImport {
  title: string
  initialUpdate: Uint8Array
  imageFiles: ConversionImage[]
  stats: Record<string, number>
  warnings: string[]
}
export interface ImageResolver { (source: string): Promise<{ bytes: Uint8Array; contentType: string } | undefined> }
export interface ConversionExportOptions { documentId?: string; signal?: AbortSignal; readAccess?: { currentUserId: string; isOwner: boolean }; resolveImage?: ImageResolver }
export function createOfficeConversionClient(options: { baseUrl: string; token: string; timeoutMs?: number; maxResponseBytes?: number; imageSigningToken?: string; resolveJobImage?: (documentId: string, fileId: string) => Promise<{ bytes: Uint8Array; contentType: string } | undefined> }) {
  const baseUrl = readInternalHttpUrl(options.baseUrl)
  const resolvers = new Map<string, ImageResolver>()
  const sign = (payload: string) => createHmac('sha256', options.imageSigningToken ?? options.token).update(payload).digest('base64url')
  async function request(operation: OfficeConversionOperation, metadata: Record<string, unknown>, input: Uint8Array, signal?: AbortSignal) {
    try {
      const response = await fetch(`${baseUrl}/internal/convert/${operation}`, {
        method: 'POST', headers: { authorization: `Bearer ${options.token}`, 'content-type': CONVERSION_CONTENT_TYPE },
        body: new Uint8Array(packFrame(metadata, [input])).buffer, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs ?? 70_000)]) : AbortSignal.timeout(options.timeoutMs ?? 70_000),
      })
      if (!response.body) throw new OfficeConversionError('CONVERSION_PROTOCOL_INVALID', '转换返回为空。', 502)
      const body = await readBoundedBody(response.body, response.ok ? options.maxResponseBytes ?? 128 * 1024 * 1024 : 64 * 1024)
      if (!response.ok) {
        let error: { code?: unknown; message?: unknown } = {}
        try { error = (JSON.parse(body.toString('utf8')) as { error: typeof error }).error ?? {} } catch { /* classify invalid upstream */ }
        throw new OfficeConversionError(typeof error.code === 'string' ? error.code : 'CONVERSION_UNAVAILABLE', typeof error.message === 'string' ? error.message : '转换服务不可用，请稍后重试。', response.status)
      }
      if (response.headers.get('content-type') !== CONVERSION_CONTENT_TYPE) throw new OfficeConversionError('CONVERSION_PROTOCOL_INVALID', '转换服务协议不匹配。', 502)
      return unpackFrame(body)
    } catch (error) {
      if (error instanceof OfficeConversionError) throw error
      throw new OfficeConversionError(error instanceof Error && error.name === 'TimeoutError' ? 'CONVERSION_TIMEOUT' : 'CONVERSION_UNAVAILABLE', '转换服务连接失败或超时，请稍后重试。')
    }
  }
  return {
    async importOffice(kind: 'xls' | 'xlsx' | 'docx', bytes: Uint8Array, fileName: string, signal?: AbortSignal): Promise<ConvertedImport> {
      const frame = await request(`import-${kind}`, { fileName }, bytes, signal)
      const { title, stats, warnings, images } = frame.metadata
      if (typeof title !== 'string' || !stats || typeof stats !== 'object' || Array.isArray(stats) || !Object.values(stats).every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0) || !Array.isArray(warnings) || !warnings.every(value => typeof value === 'string') || !Array.isArray(images) || frame.parts.length !== images.length + 1 || !frame.parts[0]?.byteLength) throw new OfficeConversionError('CONVERSION_PROTOCOL_INVALID', '导入结果不完整。', 502)
      const imageFiles = images.map((image: unknown, index): ConversionImage => {
        if (!image || typeof image !== 'object') throw new OfficeConversionError('CONVERSION_PROTOCOL_INVALID', '图片结果无效。', 502)
        const entry = image as Record<string, unknown>
        if (typeof entry.contentType !== 'string' || typeof entry.fileId !== 'string' || typeof entry.originalName !== 'string') throw new OfficeConversionError('CONVERSION_PROTOCOL_INVALID', '图片元数据无效。', 502)
        try { createDocumentFileSource(entry.fileId, 'png') } catch { throw new OfficeConversionError('CONVERSION_PROTOCOL_INVALID', '图片标识无效。', 502) }
        return { body: frame.parts[index + 1]!, contentType: entry.contentType, fileId: entry.fileId, originalName: entry.originalName }
      })
      return { title, initialUpdate: frame.parts[0], imageFiles, stats: stats as Record<string, number>, warnings }
    },
    async exportOffice(kind: 'xlsx' | 'docx', snapshot: Uint8Array, exportOptions: ConversionExportOptions = {}) {
      const payload = exportOptions.documentId && options.resolveJobImage
        ? Buffer.from(JSON.stringify({ documentId: exportOptions.documentId, nonce: randomUUID(), expiresAt: Date.now() + (options.timeoutMs ?? 70_000) })).toString('base64url')
        : undefined
      const imageJobId = payload ? `${payload}.${sign(payload)}` : randomUUID()
      if (!payload && exportOptions.resolveImage) resolvers.set(imageJobId, exportOptions.resolveImage)
      try {
        const frame = await request(`export-${kind}`, { readAccess: exportOptions.readAccess, imageJobId }, snapshot, exportOptions.signal)
        if (frame.parts.length !== 1 || !frame.parts[0]?.byteLength) throw new OfficeConversionError('CONVERSION_PROTOCOL_INVALID', '导出文件无效。', 502)
        const warnings = frame.metadata.warnings ?? []
        if (!Array.isArray(warnings) || !warnings.every(value => typeof value === 'string')) throw new OfficeConversionError('CONVERSION_PROTOCOL_INVALID', '导出警告无效。', 502)
        return { data: frame.parts[0], warnings: warnings as string[] }
      } finally { resolvers.delete(imageJobId) }
    },
    async resolveImage(authorization: string | undefined, jobId: string, fileId: string) {
      const a = Buffer.from(authorization ?? ''), b = Buffer.from(`Bearer ${options.token}`)
      if (a.length !== b.length || !timingSafeEqual(a, b)) return undefined
      const resolver = resolvers.get(jobId)
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(fileId)) return undefined
      if (resolver) return resolver(createDocumentFileSource(fileId, 'png'))
      // Stateless, document-bound callback proof works across API replicas.
      // The signing key remains in API; the converter only sees a short-lived proof.
      if (!options.resolveJobImage || jobId.length > 1024) return undefined
      const [payload, signature, extra] = jobId.split('.')
      if (!payload || !signature || extra) return undefined
      const expected = Buffer.from(sign(payload)), supplied = Buffer.from(signature)
      if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return undefined
      let context: unknown
      try { context = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) } catch { return undefined }
      if (!context || typeof context !== 'object') return undefined
      const { documentId, expiresAt } = context as Record<string, unknown>
      if (typeof documentId !== 'string' || documentId.length > 128 || typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return undefined
      return options.resolveJobImage(documentId, fileId)
    },
  }
}
export type OfficeConversionClient = ReturnType<typeof createOfficeConversionClient>
