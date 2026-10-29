import ExcelJS from 'exceljs'
import JSZip from 'jszip'

export const WPS_TEST_IMAGE_ID = 'ID_WPS_IMPORT_SAMPLE'
export const WPS_TEST_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+3MxZ5wAAAABJRU5ErkJggg==', 'base64',
)

export async function createWpsCellImageFixture(): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('单元格图片')
  sheet.getColumn(1).width = 16
  sheet.getRow(1).height = 60
  sheet.getCell('A1').value = { formula: `_xlfn.DISPIMG("${WPS_TEST_IMAGE_ID}",1)`, result: '#NAME?' }
  sheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE699' } }
  sheet.getCell('A1').border = { bottom: { style: 'thin', color: { argb: 'FF000000' } } }
  sheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' }
  sheet.getCell('B2').value = { sharedFormula: 'A1' }
  sheet.mergeCells('D4:E5')
  sheet.getCell('D4').value = { formula: `DISPIMG("${WPS_TEST_IMAGE_ID}", 1)`, result: '#NAME?' }
  sheet.getCell('D4').alignment = { wrapText: true }
  sheet.getCell('G2').value = { formula: `DISPIMG("${WPS_TEST_IMAGE_ID}",2)` }
  sheet.getCell('H2').value = { formula: 'DISPIMG("missing",1)' }
  sheet.getCell('I2').value = { formula: 'SUM(1,2)', result: 3 }
  sheet.getCell('J2').value = `=DISPIMG("${WPS_TEST_IMAGE_ID}",1)`
  sheet.getCell('K2').value = { formula: `IF(TRUE,DISPIMG("${WPS_TEST_IMAGE_ID}",1),0)` }
  const second = workbook.addWorksheet('第二张表')
  second.getCell('A1').value = { formula: `dispimg("${WPS_TEST_IMAGE_ID}",1)` }
  const image = workbook.addImage({ base64: WPS_TEST_PNG.toString('base64'), extension: 'png' })
  sheet.addImage(image, { tl: { col: 11, row: 0 }, ext: { width: 60, height: 40 } })
  const zip = await JSZip.loadAsync(await workbook.xlsx.writeBuffer())
  const relation = '<Relationship Id="rIdWps" Type="http://www.wps.cn/officeDocument/2020/cellImage" Target="cellimages.xml"/>'
  zip.file('xl/_rels/workbook.xml.rels', (await zip.file('xl/_rels/workbook.xml.rels')!.async('string')).replace('</Relationships>', `${relation}</Relationships>`))
  zip.file('xl/cellimages.xml', `<?xml version="1.0" encoding="UTF-8"?>
    <wps:cellImages xmlns:wps="http://www.wps.cn/officeDocument/2017/etCustomData"
      xmlns:x="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"
      xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <wps:cellImage><x:pic><x:nvPicPr><x:cNvPr id="1" name="${WPS_TEST_IMAGE_ID}"/></x:nvPicPr>
        <x:blipFill><a:blip r:embed="rId1"/></x:blipFill>
        <x:spPr><a:xfrm><a:ext cx="1219200" cy="609600"/></a:xfrm></x:spPr>
      </x:pic></wps:cellImage>
    </wps:cellImages>`)
  zip.file('xl/_rels/cellimages.xml.rels', `<p:Relationships xmlns:p="http://schemas.openxmlformats.org/package/2006/relationships">
    <p:Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>
  </p:Relationships>`)
  zip.file('[Content_Types].xml', (await zip.file('[Content_Types].xml')!.async('string')).replace('</Types>',
    '<Override PartName="/xl/cellimages.xml" ContentType="application/vnd.wps-officedocument.cellimage+xml"/></Types>'))
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}
