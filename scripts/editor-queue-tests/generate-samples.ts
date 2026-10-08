import { access, writeFile } from 'node:fs/promises'
import { deflateSync } from 'node:zlib'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { createDocxFixture } from '../../packages/document-import/test/docx-fixture.js'

// Test assets only. Never overwrite existing samples or touch application data.
const wordPath = 'word-demo/AUD-06-长文图文页眉页脚测试.docx'
const excelPath = 'excel-demo/AUD-08-两万格批量编辑与空白样式测试.xlsx'
for (const target of [wordPath, excelPath]) {
  await access(target).then(
    () => { throw new Error(`样本已存在，不覆盖：${target}`) },
    (error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error },
  )
}

// A visible, lossless four-colour PNG. No image-generation dependency is needed.
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(name: string, data: Buffer): Buffer {
  const typeAndData = Buffer.concat([Buffer.from(name, 'ascii'), data])
  const size = Buffer.alloc(4), checksum = Buffer.alloc(4)
  size.writeUInt32BE(data.length)
  checksum.writeUInt32BE(crc32(typeAndData))
  return Buffer.concat([size, typeAndData, checksum])
}

function createColourImage(): Buffer {
  const width = 160, height = 80
  const scanlines = Buffer.alloc(height * (1 + width * 3))
  const colours = [[68, 114, 196], [192, 0, 0], [112, 173, 71], [255, 192, 0]] as const
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const colour = colours[(y >= height / 2 ? 2 : 0) + (x >= width / 2 ? 1 : 0)]!
    const offset = y * (1 + width * 3) + 1 + x * 3
    colour.forEach((value, channel) => { scanlines[offset + channel] = value })
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4)
  header[8] = 8; header[9] = 2 // 8-bit RGB; each row uses PNG filter 0.
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(scanlines)), pngChunk('IEND', Buffer.alloc(0)),
  ])
}

const png = createColourImage()
const namespaces = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"'
const xml = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const run = (text: string, properties = ''): string => `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ''}<w:t xml:space="preserve">${xml(text)}</w:t></w:r>`
const paragraph = (text: string, properties = ''): string => `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}${run(text)}</w:p>`
function image(id: number, width: number, height: number): string {
  const cx = width * 9525, cy = height * 9525
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="四色图片-${id}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="image1.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImage"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
}
function table(label: string): string {
  const rows = [['位置', '可连续输入的测试单元格'], [label, `${label}-单元格编辑区：`], ['保留项', '表格边框与浅黄色底色']]
  return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="6000"/></w:tblGrid>${rows.map(row => `<w:tr>${row.map((text, column) => `<w:tc><w:tcPr><w:tcW w:w="${column ? 6000 : 2400}" w:type="dxa"/><w:shd w:fill="${column ? 'FFF2CC' : 'DDEBF7'}"/></w:tcPr>${paragraph(text)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`
}

const zip = await JSZip.loadAsync(await createDocxFixture())
const body: string[] = [
  paragraph('AUD-06：长文、图片引用与页眉页脚回放测试', '<w:pStyle w:val="CustomHeading"/>'),
  paragraph('两个浏览器打开同一文档。在开头、中间、结尾编辑区连续输入，修改文字样式、表格及页眉页脚；检查另一端、刷新、导出后的内容和五处四色图片。'),
  '<w:p>' + run('红色粗体 16 号', '<w:b/><w:color w:val="C00000"/><w:sz w:val="32"/>') + run(' ｜蓝色下划线 12 号', '<w:u w:val="single"/><w:color w:val="4472C4"/><w:sz w:val="24"/>') + '</w:p>',
]
const labels = ['开头', '中间', '结尾']
const filler = '这是普通长文段落，用来检查输入、文字样式、远端协同和图片引用读取。正文不含宏、文本框、修订、目录等高级内容。修改后请确认另外一个浏览器显示一致，刷新后文字和样式仍然保留，图片不丢失。'
for (const [index, label] of labels.entries()) {
  body.push(paragraph(`${label}检查区`, '<w:pStyle w:val="CustomHeading"/>'))
  body.push(paragraph(`${label}-正文编辑区：在这里连续输入中文、数字，并插入换行。`))
  body.push(table(label), `<w:p>${image(index + 1, 160, 80)}</w:p>`)
  for (let paragraphIndex = 1; paragraphIndex <= 100; paragraphIndex++) {
    body.push(paragraph(`${label}-${String(paragraphIndex).padStart(3, '0')}：${filler.repeat(3)}`))
  }
}
body.push(paragraph('全文结束标记：AUD-06-END'))
body.push('<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/><w:footerReference w:type="default" r:id="rIdFooter"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1920" w:right="1440" w:bottom="1920" w:left="1440" w:header="600" w:footer="600"/></w:sectPr>')
zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${namespaces}><w:body>${body.join('')}</w:body></w:document>`)
for (const [part, label, id] of [['header', '页眉', 4], ['footer', '页脚', 5]] as const) {
  const tag = part === 'header' ? 'hdr' : 'ftr'
  zip.file(`word/${part}1.xml`, `<?xml version="1.0" encoding="UTF-8"?><w:${tag} ${namespaces}><w:p>${run(`AUD-06-${label}连续输入区：`, '<w:color w:val="4472C4"/>')}${image(id, 80, 40)}</w:p></w:${tag}>`)
  zip.file(`word/_rels/${part}1.xml.rels`, '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImage" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>')
}
zip.file('word/media/image1.png', png)
const wordBytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })

const workbook = new ExcelJS.Workbook()
workbook.creator = 'CebOffice AUD-08 专项测试'
workbook.created = new Date('2026-10-08T00:00:00Z')
const instructions = workbook.addWorksheet('测试说明')
instructions.columns = [{ width: 24 }, { width: 95 }]
instructions.getRow(1).values = ['测试位置', '操作及检查']
const instructionsRows = [
  ['批量数值 A2:J2001', '2,000 行 × 10 列。用名称框定位；批量修改填充、边框、字号、数字格式，检查另一浏览器。'],
  ['空白样式 A2:J2001', '20,000 个空白格都有边框、交替底色；格式操作、刷新和导出后必须保留。'],
  ['批量数值 L2', '选区之外的哨兵文字：批量修改 A2:J2001 时不得被修改。'],
  ['类型与图片 B2:B8', '依次是 0、false、空白但有样式、硬换行、混合富文本、文本、普通可计算公式。'],
  ['清除操作', '“清除内容”保留样式；“清除格式”删除样式，这是正常行为，两者不要混淆。'],
  ['复制/粘贴', '从“批量数值”复制 A2:J2001，粘贴至“空白样式”A2；检查首、中、尾及公式。'],
  ['撤销/重做', '每次大范围操作后撤销和重做；对端应跟随同一次操作，刷新后内容一致。'],
]
instructionsRows.forEach((row, index) => { instructions.getRow(index + 2).values = row; instructions.getRow(index + 2).height = 38 })
instructions.getColumn(2).alignment = { wrapText: true, vertical: 'middle' }

const border: Partial<ExcelJS.Borders> = Object.fromEntries(['top', 'bottom', 'left', 'right'].map(side => [side, { style: 'thin', color: { argb: 'FF808080' } }]))
for (const [name, withValues] of [['批量数值', true], ['空白样式', false]] as const) {
  const sheet = workbook.addWorksheet(name, { properties: { defaultRowHeight: 24 }, views: [{ state: 'frozen', ySplit: 1 }] })
  sheet.columns = Array.from({ length: 12 }, (_, column) => ({ width: column === 11 ? 40 : 14 }))
  sheet.getRow(1).values = Array.from({ length: 10 }, (_, column) => `第 ${column + 1} 列`)
  sheet.getRow(1).height = 30
  sheet.getRow(1).font = { bold: true, size: 12 }
  for (let row = 2; row <= 2001; row++) for (let column = 1; column <= 10; column++) {
    const cell = sheet.getCell(row, column)
    if (withValues) cell.value = (row - 2) * 10 + column
    cell.font = { name: 'Arial', size: 11 }
    cell.border = border
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: row % 2 ? 'FFDDEBF7' : 'FFFFF2CC' } }
    cell.numFmt = '0.00'
  }
  sheet.getCell('L2').value = '选区外哨兵：不得变化'
  sheet.getCell('L2').font = { color: { argb: 'FFC00000' }, bold: true }
}
const controls = workbook.addWorksheet('类型与图片')
controls.columns = [{ width: 24 }, { width: 50 }, { width: 24 }, { width: 24 }]
const controlRows: ExcelJS.CellValue[][] = [
  ['类型', '初始值 / 预期'], ['零值', 0], ['布尔值', false], ['空白但有样式', null],
  ['硬换行', '第一行\n第二行\n第三行'],
  ['混合富文本', { richText: [{ text: '红色粗体', font: { bold: true, size: 16, color: { argb: 'FFC00000' } } }, { text: '｜蓝色普通', font: { size: 11, color: { argb: 'FF4472C4' } } }] }],
  ['普通文本', '不是公式'], ['真正的公式', { formula: 'SUM(1,2)', result: 3 }],
  ['浮动图片', '四色图片位于 C10:D13。样式/数值操作不可让图片消失。'],
]
controlRows.forEach((row, index) => { controls.getRow(index + 1).values = row; controls.getRow(index + 1).height = index === 4 ? 64 : 30 })
for (let row = 2; row <= 9; row++) {
  controls.getCell(row, 2).border = border
  controls.getCell(row, 2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } }
  controls.getCell(row, 2).alignment = { wrapText: true, vertical: 'middle' }
}
const imageId = workbook.addImage({ base64: png.toString('base64'), extension: 'png' })
controls.addImage(imageId, { tl: { col: 2, row: 9 }, ext: { width: 160, height: 80 }, editAs: 'oneCell' })
const excelBytes = new Uint8Array(await workbook.xlsx.writeBuffer())

await writeFile(wordPath, wordBytes, { flag: 'wx' })
await writeFile(excelPath, excelBytes, { flag: 'wx' })
console.log(`Created ${wordPath} (${wordBytes.length} bytes)`)
console.log(`Created ${excelPath} (${excelBytes.length} bytes; 20,000 values + 20,000 styled blank cells)`)
