import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import JSZip from 'jszip'

const fileName = 'AUD-05-列表元数据超限.docx'
const outputPath = path.join(path.dirname(fileURLToPath(import.meta.url)), fileName)
const wordNamespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const relationshipNamespace = 'http://schemas.openxmlformats.org/package/2006/relationships'
const officeRelationshipPrefix = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const xmlDeclaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const zip = new JSZip()

function addXml(partName, xml) {
  zip.file(partName, `${xmlDeclaration}\n${xml}`, {
    date: new Date('2000-01-01T00:00:00Z'),
    createFolders: false,
  })
}

addXml(
  '[Content_Types].xml',
  `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`,
)
addXml(
  '_rels/.rels',
  `<Relationships xmlns="${relationshipNamespace}">
  <Relationship Id="rIdDocument" Type="${officeRelationshipPrefix}/officeDocument" Target="word/document.xml"/>
</Relationships>`,
)
addXml(
  'word/_rels/document.xml.rels',
  `<Relationships xmlns="${relationshipNamespace}">
  <Relationship Id="rIdNumbering" Type="${officeRelationshipPrefix}/numbering" Target="numbering.xml"/>
  <Relationship Id="rIdStyles" Type="${officeRelationshipPrefix}/styles" Target="styles.xml"/>
</Relationships>`,
)
addXml(
  'word/styles.xml',
  `<w:styles xmlns:w="${wordNamespace}">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="微软雅黑"/><w:sz w:val="24"/></w:rPr></w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
</w:styles>`,
)
addXml(
  'word/document.xml',
  `<w:document xmlns:w="${wordNamespace}"><w:body>
  <w:p>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>
    <w:r><w:t>AUD-05 列表正文</w:t></w:r>
  </w:p>
  <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
</w:body></w:document>`,
)

// Only numId=1 is referenced by the body. The other 99 definitions intentionally
// remain unused, as happens in documents assembled from multiple templates.
const numberingInstances = Array.from(
  { length: 100 },
  (_, index) => `<w:num w:numId="${index + 1}"><w:abstractNumId w:val="0"/></w:num>`,
).join('\n  ')
addXml(
  'word/numbering.xml',
  `<w:numbering xmlns:w="${wordNamespace}">
  <w:abstractNum w:abstractNumId="0">
    <w:multiLevelType w:val="singleLevel"/>
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
  </w:abstractNum>
  ${numberingInstances}
</w:numbering>`,
)

const file = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
// Refuse to overwrite a sample that the user may have edited in Word/WPS.
await writeFile(outputPath, file, { flag: 'wx' })
console.log(`Created ${fileName}: ${file.length} bytes; 1 visible paragraph, 100 numbering definitions.`)
