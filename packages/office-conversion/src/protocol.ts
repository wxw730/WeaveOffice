import { OFFICE_CONVERSION_PROTOCOL_VERSION, OfficeConversionError } from '@weaveoffice/shared'

const MAX_MANIFEST_BYTES = 1024 * 1024
export const CONVERSION_CONTENT_TYPE = 'application/vnd.weaveoffice.conversion'
export interface ConversionFrame { metadata: Record<string, unknown>; parts: Uint8Array[] }
function invalid(): never { throw new OfficeConversionError('CONVERSION_PROTOCOL_INVALID', '转换服务返回了无效数据。', 502) }
export function packFrame(metadata: Record<string, unknown>, parts: readonly Uint8Array[]): Buffer {
  const manifest = Buffer.from(JSON.stringify({ version: OFFICE_CONVERSION_PROTOCOL_VERSION, metadata, lengths: parts.map(part => part.byteLength) }))
  if (manifest.byteLength > MAX_MANIFEST_BYTES) invalid()
  const header = Buffer.alloc(4)
  header.writeUInt32BE(manifest.byteLength)
  return Buffer.concat([header, manifest, ...parts])
}
export function unpackFrame(bytes: Uint8Array): ConversionFrame {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (data.length < 4) invalid()
  const length = data.readUInt32BE(0)
  if (length > MAX_MANIFEST_BYTES || data.length < 4 + length) invalid()
  let manifest: unknown
  try { manifest = JSON.parse(data.subarray(4, 4 + length).toString('utf8')) } catch { invalid() }
  if (!manifest || typeof manifest !== 'object') invalid()
  const { version, metadata, lengths } = manifest as Record<string, unknown>
  if (version !== OFFICE_CONVERSION_PROTOCOL_VERSION || !metadata || typeof metadata !== 'object' || Array.isArray(metadata) || !Array.isArray(lengths) || lengths.length > 10_001) invalid()
  let offset = 4 + length
  const parts = lengths.map((size: unknown) => {
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || size > data.length - offset) invalid()
    const part = data.subarray(offset, offset + size)
    offset += size
    return part
  })
  if (offset !== data.length) invalid()
  return { metadata: metadata as Record<string, unknown>, parts }
}
export async function readBoundedBody(body: AsyncIterable<Uint8Array>, maximum: number): Promise<Buffer> {
  let size = 0
  const chunks: Uint8Array[] = []
  for await (const chunk of body) {
    size += chunk.byteLength
    if (size > maximum) throw new OfficeConversionError('CONVERSION_RESOURCE_LIMIT', '文件或转换结果超过配置的大小限制。', 413)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}
