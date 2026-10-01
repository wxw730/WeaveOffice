import path from 'node:path'

import ExcelJS from 'exceljs'

const outputDirectory = path.resolve(process.cwd(), 'excel-demo')

const colors = {
  blue: 'FF4472C4',
  cyan: 'FFDDEBF7',
  dark: 'FF1F2937',
  green: 'FF70AD47',
  orange: 'FFF4B183',
  red: 'FFFF0000',
  white: 'FFFFFFFF',
  yellow: 'FFFFF2CC',
}

function createWorkbook(title) {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'CebOffice Excel 导入兼容性测试'
  workbook.created = new Date('2026-09-28T00:00:00.000Z')
  workbook.modified = new Date('2026-09-28T00:00:00.000Z')
  workbook.calcProperties.fullCalcOnLoad = true
  workbook.calcProperties.forceFullCalc = true

  const worksheet = workbook.addWorksheet('测试用例', {
    properties: { defaultRowHeight: 20 },
    views: [{ state: 'frozen', ySplit: 2 }],
  })
  worksheet.mergeCells('A1:E1')
  const titleCell = worksheet.getCell('A1')
  titleCell.value = title
  titleCell.font = {
    name: '微软雅黑',
    size: 16,
    bold: true,
    color: { argb: colors.white },
  }
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' }
  titleCell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: colors.blue },
  }
  worksheet.getRow(1).height = 30

  worksheet.getRow(2).values = ['编号', '测试内容', '对照内容', '预期结果', '测试记录']
  worksheet.getRow(2).eachCell((cell) => {
    cell.font = { name: '微软雅黑', size: 11, bold: true }
    cell.alignment = { horizontal: 'center', vertical: 'middle' }
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: colors.cyan },
    }
    cell.border = allBorders('thin', 'FF7F8C8D')
  })

  worksheet.columns = [
    { key: 'id', width: 12 },
    { key: 'content', width: 54 },
    { key: 'reference', width: 36 },
    { key: 'expected', width: 52 },
    { key: 'result', width: 24 },
  ]
  return { workbook, worksheet }
}

function allBorders(style = 'thin', argb = 'FF000000') {
  const edge = { style, color: { argb } }
  return { top: edge, right: edge, bottom: edge, left: edge }
}

function styleDataCell(cell, options = {}) {
  cell.font = {
    name: options.fontName ?? '微软雅黑',
    size: options.fontSize ?? 11,
    bold: options.bold ?? false,
    color: { argb: options.fontColor ?? colors.dark },
  }
  cell.alignment = {
    horizontal: options.horizontal ?? 'left',
    vertical: options.vertical ?? 'middle',
    wrapText: options.wrapText ?? true,
  }
  cell.border = allBorders('thin', 'FF9CA3AF')
}

function styleRows(worksheet, startRow, endRow) {
  for (let row = startRow; row <= endRow; row += 1) {
    worksheet.getRow(row).eachCell({ includeEmpty: true }, (cell) => {
      if (!cell.font?.name) styleDataCell(cell)
      else {
        cell.alignment = {
          ...cell.alignment,
          vertical: cell.alignment?.vertical ?? 'middle',
          wrapText: cell.alignment?.wrapText ?? true,
        }
        cell.border = cell.border?.top ? cell.border : allBorders('thin', 'FF9CA3AF')
      }
    })
  }
}

async function saveWorkbook(workbook, fileName) {
  const filePath = path.join(outputDirectory, fileName)
  await workbook.xlsx.writeFile(filePath)
  return filePath
}

async function createLineBreakCases() {
  const { workbook, worksheet } = createWorkbook('01 多种硬换行导入与编辑测试')
  const cases = [
    ['01-1', '第一行\n第二行', '一个普通 LF 换行', '双击、退出、刷新后仍为两行'],
    ['01-2', '第一行\n\n第三行', '中间包含一个空白行', '双击后空白行不能消失'],
    ['01-3', '\n第一行\n第二行', '内容以换行开头', '开头空白行应保留'],
    ['01-4', '第一行\n第二行\n', '内容以换行结尾', '结尾空白行应保留'],
    ['01-5', '第一行\r\n第二行', 'Windows CRLF', '导入后应显示两行'],
    ['01-6', '第一行\r第二行', '旧式 CR', '导入后应显示两行'],
  ]
  cases.forEach((entry, index) => {
    const row = index + 3
    worksheet.getRow(row).values = [...entry, '未测试']
    worksheet.getRow(row).height = entry[0] === '01-2' ? 78 : 62
    styleDataCell(worksheet.getCell(row, 2), { fontSize: 12 })
  })
  styleRows(worksheet, 3, 8)
  return saveWorkbook(workbook, '01-多种硬换行.xlsx')
}

async function createMultilineFontSizeCases() {
  const { workbook, worksheet } = createWorkbook('02 换行与不同字号组合测试')
  worksheet.getCell('A3').value = '02-1'
  worksheet.getCell('B3').value = {
    richText: [
      { font: { name: '微软雅黑', size: 10, color: { argb: 'FF000000' } }, text: '第一行：10号黑色' },
      { font: { name: '微软雅黑', size: 10 }, text: '\n' },
      { font: { name: '微软雅黑', size: 16, bold: true, color: { argb: colors.red } }, text: '第二行：16号红色粗体' },
      { font: { name: '微软雅黑', size: 10 }, text: '\n' },
      { font: { name: '微软雅黑', size: 12, italic: true, color: { argb: colors.green } }, text: '第三行：12号绿色斜体' },
    ],
  }
  worksheet.getCell('C3').value = '三行字号分别为 10、16、12；颜色和粗斜体不同'
  worksheet.getCell('D3').value = '首次展示、双击编辑和保存后字号及换行都不应变化'
  worksheet.getCell('E3').value = '未测试'
  worksheet.getRow(3).height = 88

  worksheet.getCell('A4').value = '02-2'
  worksheet.getCell('B4').value = '第一行：统一14号\n第二行：统一14号'
  worksheet.getCell('B4').font = { name: '宋体', size: 14, color: { argb: colors.blue } }
  worksheet.getCell('C4').value = '对照组：整个单元格统一字号和颜色'
  worksheet.getCell('D4').value = '换行、宋体、14号、蓝色应全部保留'
  worksheet.getCell('E4').value = '未测试'
  worksheet.getRow(4).height = 66
  styleRows(worksheet, 3, 4)
  return saveWorkbook(workbook, '02-换行与不同字号.xlsx')
}

async function createRichTextCases() {
  const { workbook, worksheet } = createWorkbook('03 单元格内混合富文本测试')
  worksheet.getCell('A3').value = '03-1'
  worksheet.getCell('B3').value = {
    richText: [
      { font: { name: '微软雅黑', size: 12 }, text: '普通文字｜' },
      { font: { name: '微软雅黑', size: 12, bold: true, color: { argb: colors.red } }, text: '红色粗体｜' },
      { font: { name: '微软雅黑', size: 12, underline: true, color: { argb: colors.blue } }, text: '蓝色下划线｜' },
      { font: { name: '微软雅黑', size: 12, italic: true, color: { argb: colors.green } }, text: '绿色斜体' },
    ],
  }
  worksheet.getCell('C3').value = '同一行包含四种局部样式'
  worksheet.getCell('D3').value = '导入和编辑后每一段仍保持自己的样式'
  worksheet.getCell('E3').value = '未测试'
  worksheet.getRow(3).height = 46

  worksheet.getCell('A4').value = '03-2'
  worksheet.getCell('B4').value = {
    richText: [
      { font: { name: '微软雅黑', size: 11, bold: true, color: { argb: colors.red } }, text: '第一行红色粗体\n' },
      { font: { name: '微软雅黑', size: 15, underline: 'double', color: { argb: colors.blue } }, text: '第二行蓝色双下划线' },
    ],
  }
  worksheet.getCell('C4').value = '富文本样式跨越硬换行'
  worksheet.getCell('D4').value = '换行与两段局部格式都应保留'
  worksheet.getCell('E4').value = '未测试'
  worksheet.getRow(4).height = 64
  styleRows(worksheet, 3, 4)
  return saveWorkbook(workbook, '03-单元格混合富文本.xlsx')
}

async function createFormulaLikeTextCases() {
  const { workbook, worksheet } = createWorkbook('04 看起来像公式的普通文本测试')
  const cases = [
    ['04-1', '=SUM(1,2)', '常规格式下的字符串', '首次导入保持字符串；再次编辑按 Univer 原生规则处理', 'General'],
    ['04-2', '=SUM(1,2)', '文本格式下的字符串', '双击保存后仍是文本', '@'],
    ['04-3', '=1+1', '以等号开头的普通文本', '首次导入显示“=1+1”；再次编辑可转为公式', 'General'],
    ['04-4', '+1+2', '以加号开头的普通文本', '内容不能被重新解释', 'General'],
    ['04-5', '-1+2', '以减号开头的普通文本', '内容不能被重新解释', 'General'],
    ['04-6', '＝1＋1', '全角等号和加号', '内容和全角字符应保持不变', 'General'],
  ]
  cases.forEach(([id, content, reference, expected, numFmt], index) => {
    const row = index + 3
    worksheet.getRow(row).values = [id, content, reference, expected, '未测试']
    worksheet.getCell(row, 2).numFmt = numFmt
    worksheet.getRow(row).height = 38
  })
  styleRows(worksheet, 3, 8)
  return saveWorkbook(workbook, '04-公式外观文本.xlsx')
}

async function createSpecialTextCases() {
  const { workbook, worksheet } = createWorkbook('05 特殊文本类型与前导零测试')
  worksheet.getCell('B2').value = '常规格式文本'
  worksheet.getCell('C2').value = '文本格式 @'
  worksheet.getCell('D2').value = '双击保存后的预期'
  worksheet.getCell('E2').value = '测试记录'
  const values = [
    ['05-1', '001234', '保留前导零'],
    ['05-2', '000000000000001234', '保留全部位数和前导零'],
    ['05-3', '6222021234567890123', '19位编号不能变为科学计数或丢精度'],
    ['05-4', 'TRUE', '必须保持原始文本语义'],
    ['05-5', 'FALSE', '必须保持原始文本语义'],
    ['05-6', '1E10', '必须保持文本，不能变为科学计数值'],
    ['05-7', '2026-09-28', '必须保持文本，不能自动转日期'],
    ['05-8', '01/02', '必须保持文本，不能自动转日期'],
    ['05-9', '12.50%', '必须保持字符串内容'],
  ]
  values.forEach(([id, value, expected], index) => {
    const row = index + 3
    worksheet.getCell(row, 1).value = id
    worksheet.getCell(row, 2).value = value
    worksheet.getCell(row, 3).value = value
    worksheet.getCell(row, 3).numFmt = '@'
    worksheet.getCell(row, 4).value = expected
    worksheet.getCell(row, 5).value = '未测试'
    worksheet.getRow(row).height = 38
  })
  styleRows(worksheet, 3, 11)
  return saveWorkbook(workbook, '05-特殊文本类型.xlsx')
}

async function createFormulaLineBreakCases() {
  const { workbook, worksheet } = createWorkbook('06 公式计算结果包含换行测试')
  const formulas = [
    ['06-1', '="第一行"&CHAR(10)&"第二行"', '第一行\n第二行', '基础字符串拼接与 CHAR(10)'],
    ['06-2', '=IF(1=1,"成功"&CHAR(10)&"第二行","失败")', '成功\n第二行', 'IF 返回多行文本'],
    ['06-3', '=TEXTJOIN(CHAR(10),TRUE,"甲","乙","丙")', '甲\n乙\n丙', 'TEXTJOIN 动态拼接多行文本'],
  ]
  formulas.forEach(([id, formula, result, reference], index) => {
    const row = index + 3
    worksheet.getCell(row, 1).value = id
    worksheet.getCell(row, 2).value = { formula: formula.slice(1), result }
    worksheet.getCell(row, 2).alignment = { wrapText: true, vertical: 'middle' }
    worksheet.getCell(row, 3).value = reference
    worksheet.getCell(row, 4).value = '公式可计算，结果中的换行应显示；编辑公式后仍然成立'
    worksheet.getCell(row, 5).value = '未测试'
    worksheet.getRow(row).height = row === 5 ? 78 : 60
  })
  styleRows(worksheet, 3, 5)
  return saveWorkbook(workbook, '06-公式结果换行.xlsx')
}

async function createMergedMultilineCases() {
  const { workbook, worksheet } = createWorkbook('07 合并单元格、多行文字与行高测试')
  worksheet.columns = [
    { width: 12 },
    { width: 22 },
    { width: 18 },
    { width: 18 },
    { width: 18 },
  ]

  worksheet.mergeCells('B3:E3')
  worksheet.getCell('A3').value = '07-1'
  worksheet.getCell('B3').value = '横向合并第一行\n横向合并第二行\n横向合并第三行'
  worksheet.getRow(3).height = 68

  worksheet.mergeCells('B5:B7')
  worksheet.getCell('A5').value = '07-2'
  worksheet.getCell('B5').value = '纵向合并第一行\n纵向合并第二行\n纵向合并第三行\n纵向合并第四行'
  worksheet.getRow(5).height = 24
  worksheet.getRow(6).height = 30
  worksheet.getRow(7).height = 36
  worksheet.mergeCells('C5:E7')
  worksheet.getCell('C5').value = '二维合并区域\n第二行\n第三行\n第四行\n第五行'

  worksheet.mergeCells('B9:E10')
  worksheet.getCell('A9').value = '07-3'
  worksheet.getCell('B9').value = '未设置固定行高的合并单元格\n第二行较长文字用于测试导入后的自动行高计算\n第三行'

  for (const address of ['B3', 'B5', 'C5', 'B9']) {
    const cell = worksheet.getCell(address)
    styleDataCell(cell, { fontSize: 12, vertical: 'middle' })
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: colors.yellow },
    }
  }
  for (let row = 3; row <= 10; row += 1) {
    for (let column = 1; column <= 5; column += 1) {
      const cell = worksheet.getCell(row, column)
      cell.border = allBorders('thin', 'FF000000')
      cell.alignment = { ...cell.alignment, wrapText: true, vertical: 'middle' }
    }
  }
  return saveWorkbook(workbook, '07-合并单元格换行与行高.xlsx')
}

function setMergedOuterBorders(worksheet, range, borders) {
  const [start] = range.split(':')
  const startCell = worksheet.getCell(start)
  // ExcelJS aliases the style object of cells inside a merged range. Assigning
  // borders cell-by-cell therefore lets the last cell overwrite every earlier
  // edge. Univer also models the merged range from its master cell, so keep all
  // four outer edges on that master cell.
  startCell.border = borders
}

async function createMergedBorderCases() {
  const { workbook, worksheet } = createWorkbook('08 合并单元格不同边框测试')
  worksheet.columns = [
    { width: 12 },
    { width: 18 },
    { width: 18 },
    { width: 18 },
    { width: 18 },
  ]

  worksheet.mergeCells('B3:E5')
  worksheet.getCell('A3').value = '08-1'
  worksheet.getCell('B3').value = '四周黑色粗边框'
  styleDataCell(worksheet.getCell('B3'), {
    fontSize: 12,
    horizontal: 'center',
    vertical: 'middle',
  })
  setMergedOuterBorders(worksheet, 'B3:E5', {
    top: { style: 'thick', color: { argb: 'FF000000' } },
    right: { style: 'thick', color: { argb: 'FF000000' } },
    bottom: { style: 'thick', color: { argb: 'FF000000' } },
    left: { style: 'thick', color: { argb: 'FF000000' } },
  })

  worksheet.mergeCells('B7:E9')
  worksheet.getCell('A7').value = '08-2'
  worksheet.getCell('B7').value = '上红双线、右紫点线、下蓝粗线、左绿虚线'
  styleDataCell(worksheet.getCell('B7'), {
    fontSize: 12,
    horizontal: 'center',
    vertical: 'middle',
  })
  setMergedOuterBorders(worksheet, 'B7:E9', {
    top: { style: 'double', color: { argb: colors.red } },
    right: { style: 'dotted', color: { argb: 'FF7030A0' } },
    bottom: { style: 'thick', color: { argb: colors.blue } },
    left: { style: 'dashed', color: { argb: colors.green } },
  })

  worksheet.mergeCells('B11:C13')
  worksheet.mergeCells('D11:E13')
  worksheet.getCell('A11').value = '08-3'
  worksheet.getCell('B11').value = '左侧合并块'
  worksheet.getCell('D11').value = '右侧合并块'
  for (const address of ['B11', 'D11']) {
    styleDataCell(worksheet.getCell(address), {
      fontSize: 12,
      horizontal: 'center',
      vertical: 'middle',
    })
  }
  setMergedOuterBorders(worksheet, 'B11:C13', {
    top: { style: 'medium', color: { argb: colors.orange } },
    right: { style: 'medium', color: { argb: colors.orange } },
    bottom: { style: 'medium', color: { argb: colors.orange } },
    left: { style: 'medium', color: { argb: colors.orange } },
  })
  setMergedOuterBorders(worksheet, 'D11:E13', {
    top: { style: 'mediumDashDot', color: { argb: colors.blue } },
    right: { style: 'mediumDashDot', color: { argb: colors.blue } },
    bottom: { style: 'mediumDashDot', color: { argb: colors.blue } },
    left: { style: 'mediumDashDot', color: { argb: colors.blue } },
  })

  for (let row = 3; row <= 13; row += 1) worksheet.getRow(row).height = 28
  return saveWorkbook(workbook, '08-合并单元格边框.xlsx')
}

const files = await Promise.all([
  createLineBreakCases(),
  createMultilineFontSizeCases(),
  createRichTextCases(),
  createFormulaLikeTextCases(),
  createSpecialTextCases(),
  createFormulaLineBreakCases(),
  createMergedMultilineCases(),
  createMergedBorderCases(),
])

for (const file of files) console.log(file)
