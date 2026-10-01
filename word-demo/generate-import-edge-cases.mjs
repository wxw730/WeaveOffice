import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import JSZip from 'jszip'

const outputDirectory = path.resolve('word-demo')
const onePixelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+Xh0QWQAAAABJRU5ErkJggg==',
  'base64',
)

const documentNamespaces = [
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"',
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"',
  'xmlns:v="urn:schemas-microsoft-com:vml"',
].join(' ')

const defaultStyles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi" w:eastAsiaTheme="minorEastAsia"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>
    <w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="正文"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="标题 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/><w:color w:themeColor="accent1"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="标题 2"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="180" w:after="100"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/><w:color w:themeColor="accent2"/></w:rPr></w:style>
  <w:style w:type="character" w:styleId="Emphasis"><w:name w:val="强调"/><w:rPr><w:i/><w:u w:val="single"/><w:color w:themeColor="accent2"/></w:rPr></w:style>
  <w:style w:type="table" w:styleId="TableGrid"><w:name w:val="网格型"/><w:tblPr><w:tblCellMar><w:top w:w="100" w:type="dxa"/><w:start w:w="120" w:type="dxa"/><w:bottom w:w="100" w:type="dxa"/><w:end w:w="120" w:type="dxa"/></w:tblCellMar><w:tblBorders><w:top w:val="single" w:sz="8" w:color="1F4E78"/><w:start w:val="single" w:sz="8" w:color="1F4E78"/><w:bottom w:val="single" w:sz="8" w:color="1F4E78"/><w:end w:val="single" w:sz="8" w:color="1F4E78"/><w:insideH w:val="dotted" w:sz="4" w:color="808080"/><w:insideV w:val="dashed" w:sz="4" w:color="808080"/></w:tblBorders></w:tblPr></w:style>
</w:styles>`

const defaultTheme = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="CebOffice 测试主题">
  <a:themeElements>
    <a:clrScheme name="测试颜色"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2><a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="C00000"/></a:accent2><a:accent3><a:srgbClr val="70AD47"/></a:accent3><a:accent4><a:srgbClr val="8064A2"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="ED7D31"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>
    <a:fontScheme name="测试字体"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface="微软雅黑"/><a:cs typeface="Arial"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface="微软雅黑"/><a:cs typeface="Calibri"/></a:minorFont></a:fontScheme>
    <a:fmtScheme name="测试格式"/>
  </a:themeElements>
</a:theme>`

const emptyNumbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>`

const defaultSettings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:defaultTabStop w:val="720"/></w:settings>`

function escapeXml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function documentXml(body) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${documentNamespaces}><w:body>${body}</w:body></w:document>`
}

function inlineImage(relationshipId, name, width, height) {
  return `<w:r><w:drawing><wp:inline><wp:extent cx="${width * 9525}" cy="${height * 9525}"/><wp:docPr id="${relationshipId === 'rIdImage1' ? 1 : 2}" name="${name}" descr="DOCX 导入测试图片"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="${relationshipId}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
}

async function createDocx({
  title,
  body,
  numbering = emptyNumbering,
  styles = defaultStyles,
  settings = defaultSettings,
  theme = defaultTheme,
  relationshipEntries = [],
  mediaEntries = [],
  extraParts = [],
  extraContentTypes = [],
}) {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
  <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
  <Override PartName="/word/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  ${extraContentTypes.join('\n  ')}
</Types>`,
  )
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`,
  )
  zip.file('word/document.xml', documentXml(body))
  zip.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
  <Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
  <Relationship Id="rIdTheme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
  ${relationshipEntries.join('\n  ')}
</Relationships>`,
  )
  zip.file('word/styles.xml', styles)
  zip.file('word/numbering.xml', numbering)
  zip.file('word/settings.xml', settings)
  zip.file('word/theme/theme1.xml', theme)
  zip.file(
    'docProps/core.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escapeXml(title)}</dc:title></cp:coreProperties>`,
  )
  for (const [target, content] of mediaEntries) zip.file(target, content)
  for (const [target, content] of extraParts) zip.file(target, content)
  return zip.generateAsync({ type: 'nodebuffer' })
}

const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="○"/></w:lvl></w:abstractNum>
  <w:abstractNum w:abstractNumId="2"><w:lvl w:ilvl="0"><w:start w:val="3"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2)"/></w:lvl></w:abstractNum>
  <w:num w:numId="11"><w:abstractNumId w:val="1"/></w:num>
  <w:num w:numId="12"><w:abstractNumId w:val="2"/></w:num>
</w:numbering>`

const fixtures = [
  {
    fileName: '01-基础段落与换行.docx',
    title: '基础段落与换行',
    body: `
      <w:p><w:r><w:t>第一段普通正文</w:t></w:r></w:p>
      <w:p><w:r><w:t>同一段第一行</w:t><w:br/><w:t>同一段第二行</w:t><w:tab/><w:t>制表符后文字</w:t></w:r></w:p>
      <w:p><w:r><w:t xml:space="preserve">  保留首尾空格  </w:t></w:r></w:p>
      <w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1080" w:bottom="1440" w:left="1080" w:header="720" w:footer="600"/></w:sectPr>`,
  },
  {
    fileName: '02-混合富文本与主题样式.docx',
    title: '混合富文本与主题样式',
    body: `
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>主题标题</w:t></w:r></w:p>
      <w:p>
        <w:r><w:t>普通文字 </w:t></w:r>
        <w:r><w:rPr><w:b/><w:rFonts w:eastAsia="微软雅黑"/><w:sz w:val="32"/><w:color w:val="FF0000"/></w:rPr><w:t>红色粗体16</w:t></w:r>
        <w:r><w:rPr><w:rStyle w:val="Emphasis"/><w:highlight w:val="yellow"/></w:rPr><w:t> 强调文字</w:t></w:r>
        <w:r><w:rPr><w:strike/><w:color w:themeColor="accent3"/></w:rPr><w:t> 删除线</w:t></w:r>
        <w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>上标</w:t></w:r>
        <w:r><w:rPr><w:vertAlign w:val="subscript"/></w:rPr><w:t>下标</w:t></w:r>
      </w:p>
      <w:sectPr/>`,
  },
  {
    fileName: '03-段落布局与边框底纹.docx',
    title: '段落布局与边框底纹',
    body: `
      <w:p><w:pPr><w:pStyle w:val="Heading2"/><w:jc w:val="center"/></w:pPr><w:r><w:t>居中二级标题</w:t></w:r></w:p>
      <w:p><w:pPr><w:jc w:val="both"/><w:spacing w:before="200" w:after="160" w:line="360" w:lineRule="auto"/><w:ind w:start="480" w:end="240" w:firstLine="420"/><w:tabs><w:tab w:val="right" w:pos="2880"/></w:tabs><w:keepLines/><w:keepNext/><w:shd w:fill="DDEBF7"/><w:pBdr><w:top w:val="single" w:sz="12" w:color="4472C4" w:space="3"/><w:bottom w:val="dashed" w:sz="8" w:color="C00000" w:space="2"/></w:pBdr></w:pPr><w:r><w:t>带缩进、间距、底纹和边框的段落</w:t><w:tab/><w:t>右侧制表位</w:t></w:r></w:p>
      <w:p><w:pPr><w:jc w:val="right"/><w:ind w:hanging="360"/></w:pPr><w:r><w:t>右对齐悬挂缩进段落</w:t></w:r></w:p>
      <w:sectPr/>`,
  },
  {
    fileName: '04-项目符号与多级编号.docx',
    title: '项目符号与多级编号',
    numbering,
    body: `
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="11"/></w:numPr></w:pPr><w:r><w:t>项目符号一级</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="11"/></w:numPr></w:pPr><w:r><w:t>项目符号二级</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="12"/></w:numPr></w:pPr><w:r><w:t>编号从三开始</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="12"/></w:numPr></w:pPr><w:r><w:t>编号二级</w:t></w:r></w:p>
      <w:sectPr/>`,
  },
  {
    fileName: '05-复杂表格与合并单元格.docx',
    title: '复杂表格与合并单元格',
    body: `
      <w:p><w:r><w:t>表格测试</w:t></w:r></w:p>
      <w:tbl>
        <w:tblPr><w:tblStyle w:val="TableGrid"/><w:jc w:val="center"/><w:tblLayout w:type="fixed"/></w:tblPr>
        <w:tblGrid><w:gridCol w:w="1800"/><w:gridCol w:w="2400"/><w:gridCol w:w="3000"/></w:tblGrid>
        <w:tr><w:trPr><w:tblHeader/><w:cantSplit/><w:trHeight w:val="720" w:hRule="exact"/></w:trPr>
          <w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/><w:vMerge w:val="restart"/><w:shd w:fill="FFF2CC"/><w:vAlign w:val="center"/></w:tcPr><w:p><w:r><w:t>纵向合并</w:t></w:r></w:p></w:tc>
          <w:tc><w:tcPr><w:tcW w:w="5400" w:type="dxa"/><w:gridSpan w:val="2"/><w:shd w:fill="DDEBF7"/></w:tcPr><w:p><w:r><w:t>横向合并表头</w:t></w:r></w:p></w:tc>
        </w:tr>
        <w:tr><w:trPr><w:trHeight w:val="600" w:hRule="atLeast"/></w:trPr>
          <w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/><w:vMerge/></w:tcPr><w:p/></w:tc>
          <w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/><w:tcBorders><w:bottom w:val="double" w:sz="16" w:color="C00000"/></w:tcBorders></w:tcPr><w:p><w:r><w:t>普通单元格</w:t></w:r></w:p></w:tc>
          <w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:tcMar><w:top w:w="160" w:type="dxa"/><w:start w:w="200" w:type="dxa"/><w:bottom w:w="160" w:type="dxa"/><w:end w:w="200" w:type="dxa"/></w:tcMar></w:tcPr><w:p><w:r><w:t>自定义边距</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
      <w:sectPr/>`,
  },
  {
    fileName: '06-图片复用与尺寸.docx',
    title: '图片复用与尺寸',
    relationshipEntries: [
      '<Relationship Id="rIdImage1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/shared.png"/>',
      '<Relationship Id="rIdImage2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/shared.png"/>',
    ],
    mediaEntries: [['word/media/shared.png', onePixelPng]],
    body: `
      <w:p><w:r><w:t>第一张图片：</w:t></w:r>${inlineImage('rIdImage1', '图片一', 120, 80)}</w:p>
      <w:p><w:r><w:t>同一媒体的第二个实例：</w:t></w:r>${inlineImage('rIdImage2', '图片二', 240, 120)}</w:p>
      <w:sectPr/>`,
  },
  {
    fileName: '07-特殊字符超链接与分页.docx',
    title: '特殊字符超链接与分页',
    relationshipEntries: [
      '<Relationship Id="rIdLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/>',
    ],
    body: `
      <w:p><w:r><w:t>中文 English 123，符号：￥©™✓，Emoji：😀🚀</w:t></w:r></w:p>
      <w:p><w:r><w:t xml:space="preserve">连续空格 A   B 与首尾空格 </w:t></w:r></w:p>
      <w:p><w:hyperlink r:id="rIdLink"><w:r><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr><w:t>示例超链接文字</w:t></w:r></w:hyperlink></w:p>
      <w:p><w:r><w:t>分页前</w:t><w:br w:type="page"/><w:t>分页后</w:t><w:cr/><w:t>手动换行后</w:t></w:r></w:p>
      <w:sectPr/>`,
  },
  {
    fileName: '08-降级与警告边界.docx',
    title: '降级与警告边界',
    relationshipEntries: [
      '<Relationship Id="rIdHeader" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>',
      '<Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>',
      '<Relationship Id="rIdFootnotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>',
      '<Relationship Id="rIdComments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>',
    ],
    extraContentTypes: [
      '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>',
      '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>',
      '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>',
      '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>',
    ],
    extraParts: [
      ['word/header1.xml', '<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>页眉文字</w:t></w:r></w:p></w:hdr>'],
      ['word/footer1.xml', '<?xml version="1.0" encoding="UTF-8"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>页脚文字</w:t></w:r></w:p></w:ftr>'],
      ['word/footnotes.xml', '<?xml version="1.0" encoding="UTF-8"?><w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:id="1"><w:p><w:r><w:t>脚注文字</w:t></w:r></w:p></w:footnote></w:footnotes>'],
      ['word/comments.xml', '<?xml version="1.0" encoding="UTF-8"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0"><w:p><w:r><w:t>批注文字</w:t></w:r></w:p></w:comment></w:comments>'],
    ],
    body: `
      <w:p><w:r><w:t>可见正文</w:t></w:r><w:del><w:r><w:delText>已删除文字</w:delText></w:r></w:del><w:ins><w:r><w:t>修订后新增文字</w:t></w:r></w:ins></w:p>
      <w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>文本框内容</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>旧版文本框副本</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>
      <w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/></w:tblPr><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>外层表格</w:t></w:r></w:p><w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>嵌套表格文字</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:tc></w:tr></w:tbl>
      <w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/><w:footerReference w:type="default" r:id="rIdFooter"/></w:sectPr>`,
  },
]

await mkdir(outputDirectory, { recursive: true })
for (const fixture of fixtures) {
  const data = await createDocx(fixture)
  const target = path.join(outputDirectory, fixture.fileName)
  await writeFile(target, data)
  console.log(`${fixture.fileName}: ${data.byteLength} bytes`)
}
