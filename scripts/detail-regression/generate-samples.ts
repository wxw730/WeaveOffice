import { writeFile } from 'node:fs/promises'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { createDocxFixture } from '../../packages/document-import/test/docx-fixture.js'

// New acceptance samples only. Existing user documents are never overwritten.
const excelPath = 'excel-demo/09-详情页回归-样式公式图片.xlsx'
const wordPath = 'word-demo/09-详情页回归-高亮表格页眉图片.docx'
const workbook = new ExcelJS.Workbook()
workbook.creator = 'CebOffice 功能验收'
const sheet = workbook.addWorksheet('常规功能', { properties: { defaultRowHeight: 24 }, views: [{ state: 'frozen', ySplit: 2 }] })
sheet.columns = [{ width: 24 }, { width: 45 }, { width: 24 }, { width: 24 }]
sheet.mergeCells('A1:D1')
sheet.getCell('A1').value = '编辑、协同、导入导出回归样例'
sheet.getRow(1).height = 36
sheet.getCell('A1').font = { name: '微软雅黑', size: 18, bold: true, color: { argb: 'FFFFFFFF' } }
sheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4472C4' } }
sheet.getRow(2).values = ['项目', '内容', '输入值', '公式或验证']
sheet.getRow(3).values = ['硬换行', '第一行\n第二行\n第三行', 2, { formula: 'SUM(C3:C4)', result: 5 }]
sheet.getRow(4).values = ['中文混合富文本', { richText: [{ text: '红色', font: { color: { argb: 'FFC00000' }, bold: true } }, { text: '普通文字', font: { name: 'Arial', size: 12 } }] }, 3, null]
sheet.getCell('B3').alignment = { wrapText: true, vertical: 'middle' }
sheet.getRow(3).height = 62
sheet.getCell('C5').value = 0.1234
sheet.getCell('C5').numFmt = '0.00%'
sheet.getCell('A5').value = '百分比'
sheet.getCell('A6').value = '前导零文本'
sheet.getCell('B6').value = '001234'
sheet.getCell('B6').numFmt = '@'
sheet.getCell('A7').value = '固定选项下拉'
sheet.getCell('B7').dataValidation = { type: 'list', allowBlank: true, formulae: ['"待处理,进行中,已完成"'] }
sheet.getCell('A8').value = '普通数字验证'
sheet.getCell('B8').dataValidation = { type: 'whole', operator: 'between', formulae: [0, 100] }
for (let row = 2; row <= 30; row++) for (let column = 1; column <= 4; column++) {
  const cell = sheet.getCell(row, column)
  cell.border = Object.fromEntries(['top', 'bottom', 'left', 'right'].map(side => [side, { style: 'thin', color: { argb: 'FF808080' } }]))
  if (!cell.font?.name) cell.font = { name: '微软雅黑', size: 12 }
}
const image = workbook.addImage({ base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+Xh0QWQAAAABJRU5ErkJggg==', extension: 'png' })
sheet.addImage(image, { tl: { col: 2, row: 8 }, ext: { width: 96, height: 48 } })
const blank = workbook.addWorksheet('空白样式与合并')
blank.mergeCells('B2:D4')
for (let row = 1; row <= 20; row++) for (let col = 1; col <= 6; col++) {
  blank.getCell(row, col).border = { bottom: { style: 'thin', color: { argb: 'FF000000' } } }
  if (row % 2 === 0) blank.getCell(row, col).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } }
}
blank.getRow(2).height = 38; blank.getRow(3).height = 46; blank.getRow(4).height = 54
blank.getColumn(2).width = 28
await writeFile(excelPath, new Uint8Array(await workbook.xlsx.writeBuffer()), { flag: 'wx' })

const zip = await JSZip.loadAsync(await createDocxFixture())
const xml = await zip.file('word/document.xml')!.async('string')
zip.file('word/document.xml', xml.replace('样式正文', '黄色高亮文字（检查导出是否保留）'))
await writeFile(wordPath, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), { flag: 'wx' })
console.log(`Created ${excelPath}\nCreated ${wordPath}`)
