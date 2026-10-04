import JSZip from 'jszip'

export async function createListMetadataDocx(options: {
  numberingCount?: number
  usedNumberingCount?: number
  startNumber?: number
  levelText?: string
} = {}): Promise<Uint8Array> {
  const { numberingCount = 100, usedNumberingCount = 1, startNumber = 1, levelText = '%1.' } = options
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const rel = 'http://schemas.openxmlformats.org/package/2006/relationships'
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const zip = new JSZip()
  zip.file('[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
  </Types>`)
  zip.file('_rels/.rels', `<Relationships xmlns="${rel}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="word/document.xml"/></Relationships>`)
  zip.file('word/_rels/document.xml.rels', `<Relationships xmlns="${rel}"><Relationship Id="rId1" Type="${office}/numbering" Target="numbering.xml"/></Relationships>`)
  const paragraphs = Array.from({ length: usedNumberingCount }, (_, index) => `<w:p>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${index + 1}"/></w:numPr></w:pPr>
    <w:r><w:t>AUD-05 列表正文 ${index + 1}</w:t></w:r>
  </w:p>`).join('')
  zip.file('word/document.xml', `<w:document xmlns:w="${w}"><w:body>${paragraphs}<w:sectPr/></w:body></w:document>`)
  const instances = Array.from({ length: numberingCount }, (_, index) => `<w:num w:numId="${index + 1}"><w:abstractNumId w:val="0"/></w:num>`).join('')
  const escapedText = levelText.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
  zip.file('word/numbering.xml', `<w:numbering xmlns:w="${w}">
    <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="${startNumber}"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${escapedText}"/></w:lvl></w:abstractNum>
    ${instances}
  </w:numbering>`)
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}
