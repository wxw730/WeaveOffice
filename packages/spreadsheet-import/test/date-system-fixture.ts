import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'

export function fixtureDateSerial(date1904: boolean): number {
  return date1904 ? 44836 : 46298 // 2026-10-03
}

/** Valid OOXML in either date system, independent of ExcelJS's validation bug. */
export async function createDateSystemFixture(date1904: boolean): Promise<Uint8Array> {
  const source = new ExcelJS.Workbook()
  source.properties.date1904 = date1904
  const sheet = source.addWorksheet('日期基准')
  sheet.getColumn(1).width = 28
  sheet.getColumn(2).width = 28
  sheet.properties.defaultRowHeight = 24
  sheet.getCell('A1').value = new Date('2026-10-03T00:00:00Z')
  sheet.getCell('A1').numFmt = 'yyyy-mm-dd'
  sheet.getCell('B1').value = new Date('2026-10-03T12:30:00Z')
  sheet.getCell('B1').numFmt = 'yyyy-mm-dd hh:mm:ss'
  sheet.getCell('A2').value = 44836 // An ordinary number must not be shifted.
  sheet.getCell('A3').value = '2026-10-03' // Nor a date-looking string.
  sheet.getCell('A4').value = 0.5
  sheet.getCell('A4').numFmt = 'hh:mm:ss'
  sheet.getCell('A5').value = 2.5
  sheet.getCell('A5').numFmt = '[h]:mm'
  sheet.getCell('B2').value = { formula: 'DATE(2026,10,3)', result: fixtureDateSerial(date1904) }
  sheet.getCell('B2').numFmt = 'yyyy-mm-dd'
  sheet.getCell('B3').value = { formula: 'YEAR(A1)', result: 2026 }
  sheet.getCell('B4').value = { formula: 'A1+1', result: fixtureDateSerial(date1904) + 1 }
  sheet.getCell('B4').numFmt = 'yyyy-mm-dd'
  sheet.getCell('B5').value = { formula: 'DAYS(A1,DATE(2026,10,1))', result: 2 }
  sheet.getCell('A6').value = new Date('2026-10-03T00:00:00Z')
  sheet.getCell('A6').numFmt = 'yyyy-mm-dd'
  sheet.getCell('A6').dataValidation = {
    type: 'date', operator: 'between', showErrorMessage: true, errorStyle: 'stop',
    formulae: [new Date('2026-10-01T00:00:00Z'), new Date('2026-10-31T00:00:00Z')],
  }
  const second = source.addWorksheet('第二张表')
  second.getCell('A1').value = new Date('2026-10-03T00:00:00Z')
  second.getCell('A1').numFmt = 'yyyy-mm-dd'

  // ExcelJS 4.4's date validation writer ignores date1904. Write the actual
  // workbook-relative serials here so this fixture represents a valid file,
  // rather than making the importer compensate for an invalid test input.
  const zip = await JSZip.loadAsync(await source.xlsx.writeBuffer())
  const path = 'xl/worksheets/sheet1.xml'
  const xml = await zip.file(path)?.async('string')
  assert(xml)
  const serial = fixtureDateSerial(date1904)
  zip.file(path, xml
    .replace(/<formula1>[^<]*<\/formula1>/u, `<formula1>${serial - 2}</formula1>`)
    .replace(/<formula2>[^<]*<\/formula2>/u, `<formula2>${serial + 28}</formula2>`))
  return zip.generateAsync({ type: 'uint8array' })
}
