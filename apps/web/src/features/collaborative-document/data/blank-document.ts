import type { IDocumentData } from '@univerjs/core'
import { LocaleType } from '@univerjs/core'

export const EMPTY_DOCUMENT_DATA_STREAM = '\r\n'

export function createBlankDocument(
  documentId: string,
  title = '未命名文档',
): IDocumentData {
  return {
    id: documentId,
    title,
    locale: LocaleType.ZH_CN,
    body: {
      dataStream: EMPTY_DOCUMENT_DATA_STREAM,
      paragraphs: [{ startIndex: 0 }],
      sectionBreaks: [{ startIndex: 1 }],
    },
    documentStyle: {
      pageSize: {
        width: 595,
        height: 842,
      },
      marginTop: 72,
      marginBottom: 72,
      marginLeft: 72,
      marginRight: 72,
    },
  }
}
