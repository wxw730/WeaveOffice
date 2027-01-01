import { Buffer } from 'node:buffer'
import XLSX, { type Range, type WorkBook } from '@e965/xlsx'
import * as codepages from '@e965/xlsx/dist/cpexcel.full.mjs'
import JSZip from 'jszip'
import { checkOfficeArchiveBudget } from '@weaveoffice/office-conversion'
import {
  DEFAULT_OFFICE_CONVERSION_LIMITS,
  hasXlsContainerSignature,
  OfficeConversionError,
  type OfficeConversionLimits,
} from '@weaveoffice/shared'
import { importXlsxWorkbook, SpreadsheetImportError, type ImportXlsxOptions, type SpreadsheetImportResult } from './xlsx-importer.js'

const COMPATIBILITY_WARNING = '旧版 XLS 已转换导入，导出为 XLSX；图片、图表、复杂样式、条件格式、数据验证、筛选条件及冻结设置等暂不能保证保留，请核对内容。'
const CELL_RECORDS = new Set([0x0006, 0x0201, 0x0203, 0x0204, 0x0205, 0x027e, 0x00fd])
// ESM does not automatically load legacy encodings such as CP936 for BIFF5.
XLSX.set_cptable(codepages)

function invalid(message = '无法解析该 XLS 文件，请确认文件未损坏或加密；仅支持 Excel 5.0/95、97—2003 二进制工作簿，不支持改名的 XLSX、HTML 或 XML。'): never {
  throw new OfficeConversionError('XLS_FILE_INVALID', message, 400)
}
function budget(ok: boolean, label: string): asserts ok {
  if (!ok) throw new OfficeConversionError('CONVERSION_RESOURCE_LIMIT', `XLS 导入超过资源限制：${label}。`, 413)
}

/** Check actual OLE streams and BIFF records before the workbook parser runs. */
function checkXlsContainer(data: Uint8Array, limits: OfficeConversionLimits): void {
  budget(data.byteLength <= limits.maxInputBytes, '原文件大小')
  if (!hasXlsContainerSignature(data)) invalid()
  // SheetJS declares CFB as any. Confine it to a typed boundary and validate the
  // untrusted result instead of propagating that type into application code.
  const cfb = XLSX.CFB as unknown as { read(bytes: Buffer, options: { type: 'buffer' }): unknown }
  const container = cfb.read(Buffer.from(data), { type: 'buffer' }) as {
    FileIndex?: Array<{ name?: string; type?: number; size?: number; content?: Uint8Array }>
    FullPaths?: string[]
  }
  if (!Array.isArray(container.FileIndex) || !Array.isArray(container.FullPaths)) invalid()
  budget(container.FileIndex.length <= limits.maxArchiveEntries, 'OLE 条目数量')
  let streamBytes = 0
  const streams = container.FileIndex.filter(entry => entry.type === 2)
  for (const entry of streams) {
    if (!(entry.content instanceof Uint8Array) || !Number.isSafeInteger(entry.size) || entry.size! < 0 || entry.content.byteLength < entry.size!) invalid()
    budget(entry.size! <= limits.maxEntryBytes, '单 OLE 流大小')
    streamBytes += entry.content.byteLength
    budget(streamBytes <= limits.maxInflatedBytes, 'OLE 流总字节数')
  }
  // Do not let SheetJS guess a DOC/PPT/EncryptedPackage as some other format.
  const workbooks = container.FileIndex.filter((entry, index) => entry.type === 2 &&
    /^(Workbook|Book)$/iu.test(entry.name ?? '') &&
    container.FullPaths![index]?.split('/').length === 2)
  if (workbooks.length !== 1) invalid()
  const stream = workbooks[0]!.content!
  const bytes = Buffer.from(stream.buffer, stream.byteOffset, workbooks[0]!.size)
  if (bytes.length < 8 || bytes.readUInt16LE(0) !== 0x0809 || ![0x0500, 0x0600].includes(bytes.readUInt16LE(4))) invalid()
  let sheets = 0, records = 0, cells = 0, styles = 0, mergedCells = 0, eof = false
  for (let offset = 0; offset < bytes.length;) {
    if (offset + 4 > bytes.length) invalid()
    const id = bytes.readUInt16LE(offset), length = bytes.readUInt16LE(offset + 2)
    // Some writers pad the end of the Workbook stream with zero bytes.
    if (id === 0 && length === 0 && eof && bytes.subarray(offset).every(byte => byte === 0)) break
    const start = offset + 4, end = start + length
    if (end > bytes.length) invalid()
    budget(++records <= limits.maxXmlElements, 'BIFF 记录数量')
    if (id === 0x002f) invalid('暂不支持加密的 XLS，请先在 Excel/WPS 中取消密码后保存再导入。')
    if (id === 0x0085) budget(++sheets <= limits.maxWorksheets, '工作表数量')
    if (id === 0x00e0) budget(++styles <= limits.maxStyleDefinitions, '样式定义数量')
    if (CELL_RECORDS.has(id) || id === 0x00bd || id === 0x00be) {
      if (length < 6) invalid()
      const row = bytes.readUInt16LE(start), column = bytes.readUInt16LE(start + 2)
      const lastColumn = id === 0x00bd || id === 0x00be ? bytes.readUInt16LE(end - 2) : column
      if (lastColumn < column || lastColumn >= 256) invalid()
      budget(row < limits.maxRows && lastColumn < limits.maxColumns, '实际单元格行列数')
      cells += lastColumn - column + 1
      budget(cells <= limits.maxStyledCells, '实际单元格记录数量')
    }
    if (id === 0x00e5) {
      if (length < 2 || length !== 2 + bytes.readUInt16LE(start) * 8) invalid()
      for (let position = start + 2; position < end; position += 8) {
        const top = bytes.readUInt16LE(position), bottom = bytes.readUInt16LE(position + 2)
        const left = bytes.readUInt16LE(position + 4), right = bytes.readUInt16LE(position + 6)
        if (bottom < top || right < left || right >= 256) invalid()
        budget(bottom < limits.maxRows && right < limits.maxColumns, '合并范围行列数')
        mergedCells += (bottom - top + 1) * (right - left + 1)
        budget(mergedCells <= limits.maxStyledCells, '合并区域覆盖数量')
      }
    }
    if (id === 0x000a) eof = true
    offset = end
  }
  if (!eof || sheets === 0) invalid()
}

function checkRange(range: Range, limits: OfficeConversionLimits): void {
  const { s, e } = range
  if (![s.r, s.c, e.r, e.c].every(Number.isSafeInteger) || s.r < 0 || s.c < 0 || e.r < s.r || e.c < s.c) invalid()
  budget(e.r < Math.min(limits.maxRows, 65_536) && e.c < Math.min(limits.maxColumns, 256), '工作表行列数')
}

/** Validate sparse coordinates; never loop over the !ref rectangular area. */
function checkParsedWorkbook(source: WorkBook, limits: OfficeConversionLimits): void {
  budget(source.SheetNames.length <= limits.maxWorksheets, '工作表数量')
  if (source.SheetNames.length === 0 || new Set(source.SheetNames).size !== source.SheetNames.length) invalid()
  let cells = 0, content = 0, mergedCells = 0
  for (const name of source.SheetNames) {
    if (!name || name.length > 31 || ['__proto__', 'constructor', 'prototype'].includes(name) || !Object.hasOwn(source.Sheets, name)) invalid()
    const sheet = source.Sheets[name]!
    if (sheet['!type'] && sheet['!type'] !== 'sheet') invalid('XLS 中包含不支持的图表工作表或宏工作表，请先另存为普通 XLSX。')
    if (sheet['!ref']) checkRange(XLSX.utils.decode_range(sheet['!ref']), limits)
    for (const key of Object.keys(sheet)) {
      if (key.startsWith('!')) continue
      if (!/^[A-Z]{1,2}[1-9][0-9]*$/u.test(key)) invalid()
      const position = XLSX.utils.decode_cell(key)
      checkRange({ s: position, e: position }, limits)
      budget(++cells <= limits.maxStyledCells, '单元格记录数量')
      const cell = sheet[key] as XLSX.CellObject
      if (cell.f || cell.v !== undefined && cell.v !== null) budget(++content <= limits.maxContentCells, '有内容的单元格数量')
    }
    for (const range of sheet['!merges'] ?? []) {
      checkRange(range, limits)
      mergedCells += (range.e.r - range.s.r + 1) * (range.e.c - range.s.c + 1)
      budget(mergedCells <= limits.maxStyledCells, '合并区域覆盖数量')
    }
    budget((sheet['!rows']?.length ?? 0) <= limits.maxRows, '行属性数量')
    budget((sheet['!cols']?.length ?? 0) <= Math.min(limits.maxColumns, 256), '列属性数量')
  }
}

/** XLS-only normalization. The original XLSX importer and Yjs encoder are reused. */
export async function importXlsWorkbook(data: Uint8Array, options: ImportXlsxOptions): Promise<SpreadsheetImportResult> {
  const limits = options.limits ?? DEFAULT_OFFICE_CONVERSION_LIMITS
  if (!options.fileName.toLowerCase().endsWith('.xls')) invalid('请选择 .xls 格式的 Excel 工作簿。')
  try {
    checkXlsContainer(data, limits)
    const source = XLSX.read(Buffer.from(data), {
      type: 'buffer', cellFormula: true, cellNF: true, cellStyles: true,
      cellDates: false, cellText: false, cellHTML: false, sheetStubs: true,
      bookVBA: false, WTF: true,
    })
    checkParsedWorkbook(source, limits)
    const warnings = [COMPATIBILITY_WARNING]
    if (source.Workbook?.Names?.length) warnings.push('XLS 的定义名称未接入协同模型，引用这些名称的公式可能无法计算。')
    // Do not carry VBA, external-link packages, embedded objects or arbitrary
    // original archive parts into the normalized OOXML. Only SheetJS data is used.
    const normalized: WorkBook = {
      SheetNames: source.SheetNames, Sheets: source.Sheets,
      Workbook: {
        Sheets: source.Workbook?.Sheets,
        WBProps: { date1904: source.Workbook?.WBProps?.date1904 === true },
      },
    }
    let intermediate = XLSX.write(normalized, { bookType: 'xlsx', type: 'buffer', compression: true, bookVBA: false }) as Buffer
    budget(intermediate.byteLength <= limits.maxInputBytes, '规范化 XLSX 大小')
    // SheetJS emits date1904="true"; ExcelJS only recognizes the equivalent
    // OOXML "1" spelling. Normalize this generated attribute, not original XLSX
    // imports, so the source epoch is applied before any Date conversion.
    const zip = await JSZip.loadAsync(intermediate)
    const properties = zip.file('xl/workbook.xml')
    if (!properties) invalid()
    zip.file('xl/workbook.xml', (await properties.async('string')).replace(/\bdate1904="(true|false)"/gu, (_, value: string) => `date1904="${value === 'true' ? '1' : '0'}"`))
    intermediate = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
    budget(intermediate.byteLength <= limits.maxInputBytes, '规范化 XLSX 大小')
    await checkOfficeArchiveBudget(intermediate, limits, 'xlsx')
    const result = await importXlsxWorkbook(intermediate, {
      ...options, fileName: options.fileName.replace(/\.xls$/iu, '.xlsx'), limits,
    })
    result.warnings.unshift(...warnings)
    result.stats.warningCount = result.warnings.length
    return result
  } catch (error) {
    if (error instanceof OfficeConversionError) {
      if (error.code === 'CONVERSION_ARCHIVE_INVALID') invalid()
      throw error
    }
    if (error instanceof SpreadsheetImportError && error.code.includes('TOO_LARGE')) budget(false, '工作簿内容数量')
    invalid()
  }
}
