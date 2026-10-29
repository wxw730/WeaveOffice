import { posix } from 'node:path'
import { Readable } from 'node:stream'

import type JSZip from 'jszip'
import { SaxesParser, type SaxesTagNS } from 'saxes'
import { OfficeConversionError, type OfficeConversionLimits } from '@weaveoffice/shared'

const RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const SHEET_DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'
const OFFICE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const EMUS_PER_PIXEL = 9525

export interface WpsCellImageReference {
  path: string
  width: number
  height: number
}

interface Relationship { id: string; type: string; target: string; external: boolean }
interface Picture { name?: string; relationshipId?: string; width?: number; height?: number }

function limit(ok: boolean, label: string): void {
  if (!ok) throw new OfficeConversionError('CONVERSION_RESOURCE_LIMIT', `导入文件超过资源限制：${label}。`, 413)
}

function attribute(tag: SaxesTagNS, local: string, uri = ''): string | undefined {
  return Object.values(tag.attributes).find(value => value.local === local && value.uri === uri)?.value
}

/** Only resolve archive-local OPC targets; never use URL or fetch external relationships. */
function archiveTarget(source: string, target: string): string | undefined {
  let decoded: string
  try { decoded = decodeURIComponent(target) } catch { return undefined }
  if (/^[a-z][a-z0-9+.-]*:|^\/\/|[\\?#\u0000-\u001f]/iu.test(decoded)) return undefined
  const path = decoded.startsWith('/')
    ? posix.normalize(decoded.slice(1))
    : posix.normalize(posix.join(posix.dirname(source), decoded))
  return path.startsWith('xl/') ? path : undefined
}

async function readXml(zip: JSZip, path: string, limits: Readonly<OfficeConversionLimits>): Promise<string | undefined> {
  const file = zip.file(path)
  if (!file) return undefined
  // Stop the additional XML inflation at the configured entry/XML limit, even
  // when this importer is called directly without the conversion preflight.
  const maximum = Math.min(limits.maxEntryBytes, limits.maxXmlBytes)
  // JSZip's public nodeStream uses an older readable-stream implementation;
  // wrap it in Node's Readable instead of assuming it has an async iterator.
  const stream = new Readable({ read() {} }).wrap(file.nodeStream('nodebuffer'))
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for await (const value of stream) {
      const chunk = value as Buffer
      size += chunk.byteLength
      limit(size <= maximum, 'WPS 图片元数据 XML 字节大小')
      chunks.push(chunk)
    }
  } finally { stream.destroy() }
  const bytes = Buffer.concat(chunks, size)
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

function parseXml(
  xml: string,
  limits: Readonly<OfficeConversionLimits>,
  open: (tag: SaxesTagNS) => void,
  close: (tag: SaxesTagNS) => void = () => undefined,
): void {
  const parser = new SaxesParser({ xmlns: true })
  let depth = 0, elements = 0
  parser.on('doctype', () => { throw new Error('WPS image XML must not contain a DOCTYPE') })
  parser.on('opentag', tag => {
    limit(++depth <= limits.maxXmlDepth && ++elements <= limits.maxXmlElements, 'WPS 图片 XML 结构')
    open(tag)
  })
  parser.on('closetag', tag => { close(tag); depth-- })
  parser.write(xml).close()
}

function relationships(xml: string, limits: Readonly<OfficeConversionLimits>): Relationship[] {
  const result: Relationship[] = []
  const seen = new Set<string>()
  parseXml(xml, limits, tag => {
    if (tag.local !== 'Relationship' || tag.uri !== RELATIONSHIPS) return
    const id = attribute(tag, 'Id'), type = attribute(tag, 'Type'), target = attribute(tag, 'Target')
    if (!id || !type || !target || seen.has(id)) throw new Error('Invalid or ambiguous WPS image relationship')
    seen.add(id)
    const mode = attribute(tag, 'TargetMode')
    result.push({ id, type, target, external: mode !== undefined && mode !== 'Internal' })
  })
  return result
}

function pictures(xml: string, limits: Readonly<OfficeConversionLimits>): Picture[] {
  const result: Picture[] = []
  let current: Picture | undefined
  parseXml(xml, limits, tag => {
    if (tag.local === 'cellImage') {
      if (current) throw new Error('Nested WPS cellImage metadata')
      current = {}
    } else if (current && tag.local === 'cNvPr' && tag.uri === SHEET_DRAWING) {
      current.name = attribute(tag, 'name')
    } else if (current && tag.local === 'blip' && tag.uri === DRAWING) {
      current.relationshipId = attribute(tag, 'embed', OFFICE_RELATIONSHIPS)
    } else if (current && tag.local === 'ext' && tag.uri === DRAWING) {
      const width = Number(attribute(tag, 'cx')) / EMUS_PER_PIXEL
      const height = Number(attribute(tag, 'cy')) / EMUS_PER_PIXEL
      if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
        current.width = width
        current.height = height
      }
    }
  }, tag => {
    if (tag.local === 'cellImage' && current) { result.push(current); current = undefined }
  })
  return result
}

export async function readWpsCellImages(
  zip: JSZip,
  limits: Readonly<OfficeConversionLimits>,
): Promise<{ images: Map<string, WpsCellImageReference>; warnings: string[] }> {
  const images = new Map<string, WpsCellImageReference>()
  const warnings = new Set<string>()
  const ambiguous = new Set<string>()
  // Avoid an additional XML parse for normal workbooks without WPS metadata.
  const workbookRelationships = zip.file('xl/_rels/workbook.xml.rels')
  if (!workbookRelationships) return { images, warnings: [] }
  try {
    const xml = await readXml(zip, workbookRelationships.name, limits)
    if (!xml) return { images, warnings: [] }
    if (!/cellimage/iu.test(xml) && !zip.file('xl/cellimages.xml')) return { images, warnings: [] }
    const parts = relationships(xml, limits).filter(item => /\/cellImages?$/iu.test(item.type))
    const paths = new Set<string>()
    for (const part of parts) {
      const path = part.external ? undefined : archiveTarget('xl/workbook.xml', part.target)
      if (path) paths.add(path)
      else warnings.add('WPS 单元格图片存在外部或无效关联，未访问该资源；相关公式保留。')
    }
    if (parts.length === 0 && zip.file('xl/cellimages.xml')) paths.add('xl/cellimages.xml')
    for (const path of paths) {
      const imageXml = await readXml(zip, path, limits)
      const relationshipPath = posix.join(posix.dirname(path), '_rels', `${posix.basename(path)}.rels`)
      const relationshipXml = await readXml(zip, relationshipPath, limits)
      if (!imageXml || !relationshipXml) {
        warnings.add('WPS 单元格图片缺少元数据或关联文件，相关公式保留。')
        continue
      }
      const targets = new Map(relationships(relationshipXml, limits).map(item => [item.id, item]))
      const seenNames = new Set<string>()
      for (const picture of pictures(imageXml, limits)) {
        if (!picture.name) continue
        if (seenNames.has(picture.name) || images.has(picture.name) || ambiguous.has(picture.name)) {
          images.delete(picture.name)
          ambiguous.add(picture.name)
          warnings.add('WPS 单元格图片标识重复，无法确定图片；相关公式保留。')
          continue
        }
        seenNames.add(picture.name)
        const relationship = picture.relationshipId ? targets.get(picture.relationshipId) : undefined
        const target = relationship && !relationship.external && relationship.type.endsWith('/image')
          ? archiveTarget(path, relationship.target) : undefined
        if (!target?.startsWith('xl/media/') || !zip.file(target) || !picture.width || !picture.height) {
          warnings.add('WPS 单元格图片资源、尺寸或关联无效，相关公式保留。')
          continue
        }
        images.set(picture.name, { path: target, width: picture.width, height: picture.height })
      }
    }
  } catch (error) {
    if (error instanceof OfficeConversionError) throw error
    images.clear()
    warnings.add('无法解析 WPS 单元格图片元数据，相关 DISPIMG 公式保留。')
  }
  return { images, warnings: [...warnings] }
}

/** Only literal, standalone image formulas in supported mode are convertible. */
export function parseWpsImageFormula(formula: string): string | undefined {
  const match = /^\s*=?\s*(?:_xlfn\.)?DISPIMG\s*\(\s*"((?:[^"]|"")*)"\s*,\s*1\s*\)\s*$/iu.exec(formula)
  return match?.[1]?.replaceAll('""', '"')
}
