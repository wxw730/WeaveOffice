import { createInflateRaw } from 'node:zlib'
import { Readable } from 'node:stream'
import { SaxesParser } from 'saxes'
import { OfficeConversionError, type OfficeConversionLimits } from '@weaveoffice/shared'
import { createXmlStreamDecoder } from './xml-stream-decoder.js'

function limit(ok: boolean, label: string): asserts ok {
  if (!ok) throw new OfficeConversionError('CONVERSION_RESOURCE_LIMIT', `导入文件超过资源限制：${label}；请调整文件或联系管理员。`, 413)
}
function invalid(): never { throw new OfficeConversionError('CONVERSION_ARCHIVE_INVALID', '压缩文件损坏、加密或使用了不支持的 ZIP 结构。', 400) }
interface Entry {
  name: string
  method: number
  compressed: number
  inflated: number
  offset: number
  category: string
  byteLimit: number
}

// Use the same bound for ZIP metadata and streamed bytes. Never put an
// untrusted archive path or a sheet name in a client error or log.
function entryBudget(name: string, limits: OfficeConversionLimits, excel: boolean) {
  if (excel && /^xl\/worksheets\/sheet\d+\.xml$/u.test(name)) {
    return { category: 'Excel 工作表 XML', byteLimit: limits.maxSpreadsheetXmlBytes }
  }
  if (excel && name === 'xl/sharedStrings.xml') {
    return { category: 'Excel 共享字符串 XML', byteLimit: limits.maxSpreadsheetXmlBytes }
  }
  const xml = /\.(xml|rels)$/iu.test(name)
  const byteLimit = xml ? Math.min(limits.maxEntryBytes, limits.maxXmlBytes) : limits.maxEntryBytes
  if (/^(xl|word)\/media\//u.test(name)) {
    return { category: '图片或媒体', byteLimit: Math.min(byteLimit, limits.maxImageBytes) }
  }
  return { category: xml ? '普通 XML 或关系文件' : '其他 ZIP 条目', byteLimit }
}

function checkEntrySize(entry: Entry, size: number): void {
  if (size > entry.byteLimit) {
    limit(false, `${entry.category} 单项解压大小 ${size} 字节，上限 ${entry.byteLimit} 字节`)
  }
}

function entries(data: Buffer, limits: OfficeConversionLimits, excel: boolean): Entry[] {
  limit(data.length <= limits.maxInputBytes, '原文件大小')
  let end = data.length - 22
  for (; end >= Math.max(0, data.length - 65_557); end--) {
    if (data.readUInt32LE(end) === 0x06054b50 && end + 22 + data.readUInt16LE(end + 20) === data.length) break
  }
  if (end < 0 || end < data.length - 65_557) invalid()
  const count = data.readUInt16LE(end + 10)
  const start = data.readUInt32LE(end + 16)
  if (data.readUInt16LE(end + 4) || data.readUInt16LE(end + 6) || count === 0xffff || start === 0xffffffff || data.readUInt16LE(end + 8) !== count) invalid()
  limit(count <= limits.maxArchiveEntries, 'ZIP 条目数量')
  let offset = start
  const result: Entry[] = []
  const names = new Set<string>()
  let total = 0
  for (let index = 0; index < count; index++) {
    if (offset + 46 > end || data.readUInt32LE(offset) !== 0x02014b50) invalid()
    const nameLength = data.readUInt16LE(offset + 28)
    const extraLength = data.readUInt16LE(offset + 30)
    const commentLength = data.readUInt16LE(offset + 32)
    const next = offset + 46 + nameLength + extraLength + commentLength
    if (next > end) invalid()
    const name = data.subarray(offset + 46, offset + 46 + nameLength).toString('utf8')
    const entry = {
      name, ...entryBudget(name, limits, excel),
      method: data.readUInt16LE(offset + 10),
      compressed: data.readUInt32LE(offset + 20),
      inflated: data.readUInt32LE(offset + 24),
      offset: data.readUInt32LE(offset + 42),
    }
    if (data.readUInt16LE(offset + 8) & 1 || ![0, 8].includes(entry.method) || name.includes('\\') || name.startsWith('/') || name.split('/').includes('..') || names.has(name) || entry.offset + 30 > start || entry.compressed === 0xffffffff || entry.inflated === 0xffffffff) invalid()
    names.add(name)
    checkEntrySize(entry, entry.inflated)
    total += entry.inflated
    limit(total <= limits.maxInflatedBytes, '累计解压大小')
    result.push(entry)
    offset = next
  }
  if (offset !== start + data.readUInt32LE(end + 12)) invalid()
  return result
}
/** Validate real inflated bytes before ExcelJS/JSZip materialize full entries. No cropping. */
export async function checkOfficeArchiveBudget(
  bytes: Uint8Array, limits: OfficeConversionLimits, format?: 'xlsx' | 'docx',
): Promise<void> {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (data.length < 22) invalid()
  const files = entries(data, limits, format === 'xlsx')
  let inflatedTotal = 0, xmlTotal = 0, mediaTotal = 0, images = 0, elements = 0, cells = 0, mergedCells = 0, styles = 0, worksheets = 0
  for (const entry of files) {
    const local = entry.offset
    if (data.readUInt32LE(local) !== 0x04034b50 || data.readUInt16LE(local + 8) !== entry.method || data.readUInt16LE(local + 6) & 1) invalid()
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28)
    if (start + entry.compressed > data.length) invalid()
    const xml = /\.(xml|rels)$/iu.test(entry.name)
    const media = /^(xl|word)\/media\//u.test(entry.name) && !entry.name.endsWith('/')
    const worksheet = /^xl\/worksheets\/[^/]+\.xml$/u.test(entry.name)
    if (worksheet) limit(++worksheets <= limits.maxWorksheets, '工作表数量')
    if (media) limit(++images <= limits.maxImages, '媒体数量')
    let size = 0, depth = 0
    const tables: Array<{ rows: number; columns: number; currentColumns: number; inRow: boolean }> = []
    const parser = xml ? new SaxesParser({ xmlns: true }) : undefined
    parser?.on('doctype', () => invalid())
    parser?.on('opentag', tag => {
      limit(++depth <= limits.maxXmlDepth, 'XML 嵌套深度')
      limit(++elements <= limits.maxXmlElements, 'XML 元素数量')
      const attr = (name: string): string | undefined => Object.values(tag.attributes).find(a => a.local === name)?.value
      const position = (reference: string) => {
        const match = /^\$?([a-z]{1,3})\$?([1-9][0-9]*)$/iu.exec(reference)
        if (!match) invalid()
        const column = [...match[1]!.toUpperCase()].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0)
        const row = Number(match[2])
        limit(Number.isSafeInteger(row) && row <= limits.maxRows && column <= limits.maxColumns, '实际单元格/合并范围的行列数')
        return { row, column }
      }
      if (worksheet && tag.local === 'c') {
        limit(++cells <= limits.maxStyledCells, '实际单元格记录（含空白样式）数量')
        if (attr('r')) position(attr('r')!)
      }
      if (worksheet && tag.local === 'row' && attr('r')) limit(Number.isSafeInteger(Number(attr('r'))) && Number(attr('r')) > 0 && Number(attr('r')) <= limits.maxRows, '实际行记录数量/位置')
      if (worksheet && tag.local === 'col' && attr('max')) limit(Number.isSafeInteger(Number(attr('max'))) && Number(attr('max')) > 0 && Number(attr('max')) <= 16_384, 'Excel 格式列数')
      if (worksheet && tag.local === 'mergeCell') {
        const refs = (attr('ref') ?? '').split(':')
        if (refs.length !== 2) invalid()
        const from = position(refs[0]!), to = position(refs[1]!)
        if (to.row < from.row || to.column < from.column) invalid()
        mergedCells += (to.row - from.row + 1) * (to.column - from.column + 1)
        // ExcelJS expands merge coverage during load, before the ordinary mapper.
        limit(mergedCells <= limits.maxStyledCells, '合并区域覆盖的逻辑单元格数量')
      }
      if (entry.name === 'xl/styles.xml' && tag.local === 'xf') limit(++styles <= limits.maxStyleDefinitions, '样式定义数量')
      if (/^word\/.+\.xml$/u.test(entry.name)) {
        if (tag.local === 'tbl') tables.push({ rows: 0, columns: 0, currentColumns: 0, inRow: false })
        const table = tables.at(-1)
        if (table) {
          if (tag.local === 'tr') { limit(++table.rows <= limits.maxDocTableRows, 'Word 表格行数'); table.currentColumns = 0; table.inRow = true }
          if (tag.local === 'tc' && table.inRow) table.currentColumns++
          if (['gridSpan', 'gridBefore', 'gridAfter'].includes(tag.local)) {
            const value = Number(attr('val') ?? 1)
            limit(Number.isSafeInteger(value) && value >= 0 && value <= limits.maxDocTableColumns, 'Word 表格跨度')
            table.currentColumns += tag.local === 'gridSpan' ? Math.max(0, value - 1) : value
          }
          if (tag.local === 'gridCol') table.columns++
          limit(table.currentColumns <= limits.maxDocTableColumns && table.columns <= limits.maxDocTableColumns, 'Word 表格逻辑列数')
        }
      }
    })
    parser?.on('closetag', tag => {
      depth--
      const table = tables.at(-1)
      if (tag.local === 'tr' && table) { table.columns = Math.max(table.columns, table.currentColumns); table.inRow = false; limit(table.rows * table.columns <= limits.maxDocTableCells, 'Word 表格逻辑单元格数量') }
      if (tag.local === 'tbl' && table) tables.pop()
    })
    const decoder = xml ? createXmlStreamDecoder() : undefined
    const compressed = data.subarray(start, start + entry.compressed)
    const source = Readable.from((function* () { for (let offset = 0; offset < compressed.length; offset += 64 * 1024) yield compressed.subarray(offset, offset + 64 * 1024) })())
    const stream = entry.method === 8 ? source.pipe(createInflateRaw()) : source
    try {
      for await (const value of stream) {
        const chunk = value as Buffer
        size += chunk.length
        inflatedTotal += chunk.length
        checkEntrySize(entry, size)
        limit(inflatedTotal <= limits.maxInflatedBytes, '累计实际解压大小')
        if (xml) {
          xmlTotal += chunk.length
          limit(xmlTotal <= limits.maxXmlTotalBytes, '累计 XML 字节大小')
          parser!.write(decoder!.decode(chunk))
        }
        if (media) { mediaTotal += chunk.length; limit(mediaTotal <= limits.maxImageTotalBytes, '累计媒体字节大小') }
      }
      if (parser && decoder) parser.write(decoder.finish()).close()
      if (size !== entry.inflated) invalid()
    } catch (error) {
      if (error instanceof OfficeConversionError) throw error
      invalid()
    } finally { stream.destroy(); source.destroy() }
  }
}
