// A deliberately fixed, empty OOXML template, not a general spreadsheet writer.
// ZIP STORE + CRC32 use only Node core; the existing conversion service creates
// the production Yjs schema. No formulas, images, macros or external relations.
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xEDB88320 ^ value >>> 1 : value >>> 1
  return value >>> 0
})

function crc32(bytes) {
  let value = 0xFFFFFFFF
  for (const byte of bytes) value = crcTable[(value ^ byte) & 255] ^ value >>> 8
  return (value ^ 0xFFFFFFFF) >>> 0
}

function zip(files) {
  const local = [], central = []
  let offset = 0
  for (const [name, text] of files) {
    const filename = Buffer.from(name), body = Buffer.from(text), checksum = crc32(body)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034B50)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(33, 12) // 1980-01-01
    header.writeUInt32LE(checksum, 14)
    header.writeUInt32LE(body.length, 18)
    header.writeUInt32LE(body.length, 22)
    header.writeUInt16LE(filename.length, 26)
    local.push(header, filename, body)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014B50)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(33, 14)
    entry.writeUInt32LE(checksum, 16)
    entry.writeUInt32LE(body.length, 20)
    entry.writeUInt32LE(body.length, 24)
    entry.writeUInt16LE(filename.length, 28)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, filename)
    offset += header.length + filename.length + body.length
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054B50)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, directory, end])
}

function xml(value) {
  return value.replace(/[&<>"']/gu, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character])
}

export function createBlankXlsx(sheetName, rows, columns) {
  if (typeof sheetName !== 'string' || !sheetName.trim() || sheetName.length > 31 ||
      /[\u0000-\u001F\uFFFE\uFFFF\[\]:*?/\\]/u.test(sheetName) || /^'|'$/u.test(sheetName)) throw new Error('工作表名必须为 1～31 字符，不能含 Excel 禁止字符或首尾单引号。')
  if (!Number.isSafeInteger(rows) || rows < 1 || rows > 10000 || !Number.isSafeInteger(columns) || columns < 1 || columns > 256) throw new Error('空表创建预算：最多 10000 行、256 列。')
  let lastColumn = '', remaining = columns
  while (remaining) { remaining--; lastColumn = String.fromCharCode(65 + remaining % 26) + lastColumn; remaining = Math.floor(remaining / 26) }
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  return zip([
    ['[Content_Types].xml', `${declaration}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`],
    ['_rels/.rels', `${declaration}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${declaration}<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="${xml(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${declaration}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`],
    // An explicit null corner cell preserves dimensions without adding values.
    ['xl/worksheets/sheet1.xml', `${declaration}<worksheet xmlns="${ns}"><dimension ref="A1:${lastColumn}${rows}"/><sheetFormatPr defaultRowHeight="15"/><sheetData><row r="${rows}"><c r="${lastColumn}${rows}"/></row></sheetData></worksheet>`],
  ])
}
