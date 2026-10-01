import type { DocumentFlavor, IDocumentData } from '@univerjs/core'
import { LocaleType } from '@univerjs/core'

import { createUuidV4 } from '../../../lib/random-uuid.js'

export const EMPTY_DOCUMENT_DATA_STREAM = '\r\n'
const DOCUMENT_FLAVOR_TRADITIONAL = 1 as DocumentFlavor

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
      paragraphs: [{ startIndex: 0, paragraphId: createUuidV4() }],
      sectionBreaks: [{ startIndex: 1, sectionId: createUuidV4() }],
    },
    documentStyle: {
      documentFlavor: DOCUMENT_FLAVOR_TRADITIONAL,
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
