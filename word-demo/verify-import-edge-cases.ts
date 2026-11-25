import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import type { IDocumentData, ITextRun } from '@univerjs/core'
import {
  createDocxImporter,
  encodeInitialDocumentUpdate,
  type ImportedDocumentResult,
} from '@weaveoffice/document-import'
import { parseDocumentFileSource } from '@weaveoffice/shared'
import * as Y from 'yjs'

import { createLocalCollaborativeDocument } from '../apps/web/src/features/collaborative-document/collaboration/local-collaborative-document.js'

const fixtureDirectory = path.resolve('word-demo')
const importer = createDocxImporter()

function textRunFor(
  document: IDocumentData,
  text: string,
): ITextRun | undefined {
  const start = document.body?.dataStream.indexOf(text) ?? -1
  if (start < 0) return undefined
  return document.body?.textRuns?.find(
    (run) => run.st <= start && run.ed >= start + text.length,
  )
}

function assertYjsRoundTrip(imported: ImportedDocumentResult): void {
  const yDocument = new Y.Doc()
  Y.applyUpdate(yDocument, encodeInitialDocumentUpdate(imported.document))
  const collaborativeDocument = createLocalCollaborativeDocument(yDocument)
  const decoded = collaborativeDocument.toDocumentData({
    id: imported.document.id,
    title: imported.document.title,
    documentStyle: imported.document.documentStyle,
  })

  assert.equal(decoded.body?.dataStream, imported.document.body?.dataStream)
  assert.equal(
    decoded.body?.paragraphs?.length,
    imported.document.body?.paragraphs?.length,
  )
  assert.equal(
    Object.keys(decoded.tableSource ?? {}).length,
    Object.keys(imported.document.tableSource ?? {}).length,
  )
  assert.equal(
    Object.keys(decoded.drawings ?? {}).length,
    Object.keys(imported.document.drawings ?? {}).length,
  )
  assert.equal(
    decoded.body?.textRuns?.length,
    imported.document.body?.textRuns?.length,
  )
  for (const segment of ['headers', 'footers'] as const) {
    assert.deepEqual(
      Object.values(decoded[segment] ?? {}).map((entry) => entry.body?.dataStream).sort(),
      Object.values(imported.document[segment] ?? {}).map((entry) => entry.body?.dataStream).sort(),
    )
  }
  collaborativeDocument.destroy()
}

const fixtures: Array<{
  fileName: string
  verify(imported: ImportedDocumentResult): void
}> = [
  {
    fileName: '01-基础段落与换行.docx',
    verify(imported) {
      const stream = imported.document.body?.dataStream ?? ''
      assert.match(stream, /第一段普通正文/u)
      assert.match(stream, /同一段第一行\v同一段第二行\t制表符后文字/u)
      assert.match(stream, /  保留首尾空格  /u)
      assert.equal(imported.stats.paragraphCount, 3)
      assert.equal(imported.document.documentStyle.pageOrient, 1)
      assert.equal(imported.document.documentStyle.pageSize?.width, 841.9)
      assert.equal(imported.document.documentStyle.pageSize?.height, 595.3)
      assert.equal(imported.document.documentStyle.marginLeft, 54)
      assert.equal(imported.document.documentStyle.marginHeader, 36)
      assert.equal(imported.document.documentStyle.marginFooter, 30)
      assert.equal(imported.document.documentStyle.defaultTabStop, 36)
      assert.deepEqual(imported.warnings, [])
    },
  },
  {
    fileName: '02-混合富文本与主题样式.docx',
    verify(imported) {
      const heading = imported.document.body?.paragraphs?.[0]
      assert.equal(heading?.paragraphStyle?.namedStyleType, 4)
      const headingRun = textRunFor(imported.document, '主题标题')
      assert.equal(headingRun?.ts?.ff, '微软雅黑')
      assert.equal(headingRun?.ts?.fs, 16)
      assert.equal(headingRun?.ts?.bl, 1)
      assert.deepEqual(headingRun?.ts?.cl, { rgb: '#4472C4' })

      const redRun = textRunFor(imported.document, '红色粗体16')
      assert.equal(redRun?.ts?.ff, '微软雅黑')
      assert.equal(redRun?.ts?.fs, 16)
      assert.equal(redRun?.ts?.bl, 1)
      assert.deepEqual(redRun?.ts?.cl, { rgb: '#FF0000' })

      const emphasisRun = textRunFor(imported.document, '强调文字')
      assert.equal(emphasisRun?.ts?.it, 1)
      assert.equal(emphasisRun?.ts?.ul?.s, 1)
      assert.deepEqual(emphasisRun?.ts?.bg, { rgb: '#FFFF00' })
      assert.deepEqual(emphasisRun?.ts?.cl, { rgb: '#C00000' })
      assert.equal(textRunFor(imported.document, '删除线')?.ts?.st?.s, 1)
      assert.deepEqual(textRunFor(imported.document, '删除线')?.ts?.cl, {
        rgb: '#70AD47',
      })
      assert.equal(textRunFor(imported.document, '上标')?.ts?.va, 3)
      assert.equal(textRunFor(imported.document, '下标')?.ts?.va, 2)
      assert.deepEqual(imported.warnings, [])
    },
  },
  {
    fileName: '03-段落布局与边框底纹.docx',
    verify(imported) {
      const [heading, decorated, hanging] =
        imported.document.body?.paragraphs ?? []
      assert.equal(heading?.paragraphStyle?.namedStyleType, 5)
      assert.equal(heading?.paragraphStyle?.horizontalAlign, 2)
      assert.equal(decorated?.paragraphStyle?.horizontalAlign, 4)
      assert.equal(decorated?.paragraphStyle?.spaceAbove?.v, 10)
      assert.equal(decorated?.paragraphStyle?.spaceBelow?.v, 8)
      assert.equal(decorated?.paragraphStyle?.lineSpacing, 1.5)
      assert.equal(decorated?.paragraphStyle?.indentStart?.v, 24)
      assert.equal(decorated?.paragraphStyle?.indentEnd?.v, 12)
      assert.equal(decorated?.paragraphStyle?.indentFirstLine?.v, 21)
      assert.deepEqual(decorated?.paragraphStyle?.tabStops, [
        { offset: 144, alignment: 3 },
      ])
      assert.equal(decorated?.paragraphStyle?.keepLines, 1)
      assert.equal(decorated?.paragraphStyle?.keepNext, 1)
      assert.deepEqual(decorated?.paragraphStyle?.shading?.backgroundColor, {
        rgb: '#DDEBF7',
      })
      assert.deepEqual(decorated?.paragraphStyle?.borderTop?.color, {
        rgb: '#4472C4',
      })
      assert.equal(decorated?.paragraphStyle?.borderTop?.width, 1.5)
      assert.equal(decorated?.paragraphStyle?.borderBottom?.dashStyle, 3)
      assert.equal(hanging?.paragraphStyle?.horizontalAlign, 3)
      assert.equal(hanging?.paragraphStyle?.hanging?.v, 18)
      assert.deepEqual(imported.warnings, [])
    },
  },
  {
    fileName: '04-项目符号与多级编号.docx',
    verify(imported) {
      const paragraphs = imported.document.body?.paragraphs ?? []
      assert.equal(paragraphs.length, 4)
      assert.deepEqual(
        paragraphs.map((paragraph) => [
          paragraph.bullet?.listId,
          paragraph.bullet?.listType,
          paragraph.bullet?.nestingLevel,
        ]),
        [
          ['docx-list:11', 'BULLET_LIST', 0],
          ['docx-list:11', 'BULLET_LIST', 1],
          ['docx-list:12', 'ORDER_LIST', 0],
          ['docx-list:12', 'ORDER_LIST', 1],
        ],
      )
      assert.equal(
        imported.document.lists?.['docx-list:12']?.nestingLevel?.[0]
          ?.startNumber,
        3,
      )
      assert.equal(
        imported.document.lists?.['docx-list:11']?.nestingLevel?.[1]
          ?.glyphSymbol,
        '○',
      )
      assert.deepEqual(imported.warnings, [])
    },
  },
  {
    fileName: '05-复杂表格与合并单元格.docx',
    verify(imported) {
      assert.equal(imported.stats.tableCount, 1)
      const table = Object.values(imported.document.tableSource ?? {})[0]
      assert(table)
      assert.equal(table.tableRows.length, 2)
      assert.equal(table.tableColumns.length, 3)
      assert.deepEqual(
        table.tableColumns.map((column) => column.size.width.v),
        [90, 120, 150],
      )
      assert.equal(table.tableRows[0]?.trHeight.val.v, 36)
      assert.equal(table.tableRows[0]?.trHeight.hRule, 2)
      assert.equal(table.tableRows[0]?.repeatHeaderRow, 1)
      assert.equal(table.tableRows[0]?.cantSplit, 1)
      assert.equal(table.tableRows[0]?.tableCells[0]?.rowSpan, 2)
      assert.equal(table.tableRows[0]?.tableCells[1]?.columnSpan, 2)
      assert.deepEqual(table.tableRows[0]?.tableCells[2], {
        rowSpan: 0,
        columnSpan: 0,
      })
      assert.deepEqual(table.tableRows[1]?.tableCells[0], {
        rowSpan: 0,
        columnSpan: 0,
      })
      assert.deepEqual(table.tableRows[0]?.tableCells[0]?.backgroundColor, {
        rgb: '#FFF2CC',
      })
      assert.equal(table.tableRows[0]?.tableCells[0]?.vAlign, 3)
      assert.deepEqual(table.tableRows[1]?.tableCells[1]?.borderBottom?.color, {
        rgb: '#C00000',
      })
      assert.equal(table.tableRows[1]?.tableCells[2]?.margin?.start.v, 10)
      assert.equal(table.tableRows[1]?.tableCells[2]?.margin?.top.v, 8)
      assert.equal(table.layout, 1)
      assert.deepEqual(imported.warnings, [])
    },
  },
  {
    fileName: '06-图片复用与尺寸.docx',
    verify(imported) {
      assert.equal(imported.stats.imageCount, 2)
      assert.equal(imported.imageFiles.length, 1)
      assert.equal(imported.imageFiles[0]?.originalName, 'shared.png')
      assert.equal(imported.imageFiles[0]?.contentType, 'image/png')
      const drawings = (imported.document.drawingsOrder ?? []).map(
        (drawingId) => imported.document.drawings?.[drawingId],
      )
      assert.deepEqual(
        drawings.map((drawing) => [
          drawing?.docTransform.size.width,
          drawing?.docTransform.size.height,
        ]),
        [
          [120, 80],
          [240, 120],
        ],
      )
      const sources = drawings.map((drawing) =>
        parseDocumentFileSource(
          (drawing as unknown as { source?: string } | undefined)?.source ?? '',
        ),
      )
      assert.equal(sources[0]?.fileId, imported.imageFiles[0]?.fileId)
      assert.equal(sources[1]?.fileId, imported.imageFiles[0]?.fileId)
      assert.deepEqual(imported.warnings, [])
    },
  },
  {
    fileName: '07-特殊字符超链接与分页.docx',
    verify(imported) {
      const stream = imported.document.body?.dataStream ?? ''
      assert.match(stream, /中文 English 123，符号：￥©™✓，Emoji：😀🚀/u)
      assert.match(stream, /连续空格 A   B 与首尾空格 /u)
      assert.match(stream, /示例超链接文字/u)
      assert.match(stream, /分页前\f分页后\v手动换行后/u)
      const linkRun = textRunFor(imported.document, '示例超链接文字')
      assert.deepEqual(linkRun?.ts?.cl, { rgb: '#0563C1' })
      assert.equal(linkRun?.ts?.ul?.s, 1)
      assert.deepEqual(imported.warnings, [
        '超链接文字已导入，但链接地址暂未保留。',
      ])
    },
  },
  {
    fileName: '08-降级与警告边界.docx',
    verify(imported) {
      const stream = imported.document.body?.dataStream ?? ''
      assert.match(stream, /可见正文/u)
      assert.match(stream, /修订后新增文字/u)
      assert.doesNotMatch(stream, /已删除文字/u)
      assert.match(stream, /文本框内容/u)
      assert.doesNotMatch(stream, /旧版文本框副本/u)
      assert.match(stream, /外层表格/u)
      assert.match(stream, /嵌套表格文字/u)
      assert(
        Object.values(imported.document.headers ?? {}).some((header) =>
          header.body?.dataStream.includes('页眉文字'),
        ),
      )
      assert(
        Object.values(imported.document.footers ?? {}).some((footer) =>
          footer.body?.dataStream.includes('页脚文字'),
        ),
      )
      assert(!imported.warnings.includes('页眉内容暂未导入。'))
      assert(!imported.warnings.includes('页脚内容暂未导入。'))
      for (const warning of [
        '脚注内容暂未导入。',
        '批注内容暂未导入。',
        '修订记录未保留，已按当前可见正文导入。',
        '文本框文字已按普通段落导入，浮动位置和外框暂未保留。',
        '嵌套表格已按普通段落简化导入。',
      ]) {
        assert(imported.warnings.includes(warning), warning)
      }
    },
  },
]

for (const [index, fixture] of fixtures.entries()) {
  const data = await readFile(path.join(fixtureDirectory, fixture.fileName))
  const imported = await importer.importDocx(data, {
    fileName: fixture.fileName,
    documentId: `word-import-edge-${index + 1}`,
  })
  fixture.verify(imported)
  assertYjsRoundTrip(imported)
  console.log(
    `${fixture.fileName}: paragraphs=${imported.stats.paragraphCount}, tables=${imported.stats.tableCount}, images=${imported.stats.imageCount}, warnings=${imported.warnings.length}, yjs-roundtrip=passed`,
  )
}

for (const realFileName of [
  '数据提取接口使用文档V2.0.docx',
  '离线计算重构灰度方案说明.docx',
]) {
  const data = await readFile(path.join(fixtureDirectory, realFileName))
  const imported = await importer.importDocx(data, { fileName: realFileName })
  assert((imported.document.body?.dataStream.length ?? 0) > 1)
  assertYjsRoundTrip(imported)
  console.log(
    `${realFileName}: real-document-smoke=passed, paragraphs=${imported.stats.paragraphCount}, tables=${imported.stats.tableCount}, images=${imported.stats.imageCount}, warnings=${imported.warnings.length}`,
  )
}

console.log('All DOCX import fixtures and real-document smoke checks completed.')
