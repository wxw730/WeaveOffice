import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import JSZip from 'jszip'

const fileName = 'AUD-05-编号列表回归测试.docx'
const outputPath = path.join(path.dirname(fileURLToPath(import.meta.url)), fileName)
const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships'
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const zip = new JSZip()

function addXml(name, xml) {
  zip.file(name, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${xml}`, {
    date: new Date('2000-01-01T00:00:00Z'), createFolders: false,
  })
}

addXml('[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`)
addXml('_rels/.rels', `<Relationships xmlns="${rel}">
  <Relationship Id="rIdDocument" Type="${office}/officeDocument" Target="word/document.xml"/>
</Relationships>`)
addXml('word/_rels/document.xml.rels', `<Relationships xmlns="${rel}">
  <Relationship Id="rIdNumbering" Type="${office}/numbering" Target="numbering.xml"/>
  <Relationship Id="rIdStyles" Type="${office}/styles" Target="styles.xml"/>
</Relationships>`)
addXml('word/styles.xml', `<w:styles xmlns:w="${w}">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="微软雅黑"/><w:sz w:val="24"/></w:rPr></w:rPrDefault>
    <w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
</w:styles>`)

const paragraphs = [
  '<w:p><w:r><w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="2563EB"/></w:rPr><w:t>AUD-05 编号列表回归测试</w:t></w:r></w:p>',
  '<w:p><w:r><w:t>本文包含 100 组实际使用的编号列表，每组两项，共 200 个编号段落。</w:t></w:r></w:p>',
  '<w:p><w:r><w:t>先用 Word/WPS 查看，再将原文件直接导入系统；不要先另存，以免改变测试条件。</w:t></w:r></w:p>',
  '<w:p><w:r><w:t>测试：修改列表文字，打开另一个协同浏览器，刷新后继续编辑，最后导出 DOCX 检查。</w:t></w:r></w:p>',
]
for (let group = 1; group <= 100; group += 1) {
  const label = String(group).padStart(3, '0')
  for (const item of ['第一项（可修改这段文字）', '第二项（检查编号延续）']) {
    paragraphs.push(`<w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${group}"/></w:numPr></w:pPr>
      <w:r><w:t>第 ${label} 组：${item}</w:t></w:r>
    </w:p>`)
  }
}
addXml('word/document.xml', `<w:document xmlns:w="${w}"><w:body>
  ${paragraphs.join('\n  ')}
  <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
</w:body></w:document>`)

const instances = Array.from({ length: 100 }, (_, index) =>
  `<w:num w:numId="${index + 1}"><w:abstractNumId w:val="0"/></w:num>`,
).join('\n  ')
addXml('word/numbering.xml', `<w:numbering xmlns:w="${w}">
  <w:abstractNum w:abstractNumId="0">
    <w:multiLevelType w:val="singleLevel"/>
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
  </w:abstractNum>
  ${instances}
</w:numbering>`)

const file = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
// Do not overwrite a file that may already contain the user's manual edits.
await writeFile(outputPath, file, { flag: 'wx' })
console.log(`Created ${fileName}: ${file.length} bytes; 100 used list definitions, 200 numbered paragraphs.`)
