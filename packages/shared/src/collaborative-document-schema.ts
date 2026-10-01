/**
 * Stable keys and tokens used by the collaborative Word document Yjs model.
 *
 * Keep these values runtime-agnostic: both the browser editor and server-side
 * DOCX importer must encode exactly the same structure.
 */
export const DOCUMENT_META_KEY = 'documentMeta'
export const DOCUMENT_CONTENT_KEY = 'documentContent'
export const DOCUMENT_PROPERTIES_KEY = 'documentProperties'
export const DOCUMENT_TABLES_KEY = 'documentTables'
export const DOCUMENT_DRAWINGS_KEY = 'documentDrawings'
export const DOCUMENT_DRAWING_ORDER_KEY = 'documentDrawingOrder'
export const DOCUMENT_HEADERS_KEY = 'documentHeaders'
export const DOCUMENT_FOOTERS_KEY = 'documentFooters'

export const DOCUMENT_SCHEMA_VERSION_KEY = 'schemaVersion'
export const DOCUMENT_KIND_KEY = 'kind'
export const DOCUMENT_LISTS_KEY = 'lists'
export const DOCUMENT_DOCUMENT_STYLE_KEY = 'documentStyle'
export const DOCUMENT_HEADER_FOOTER_DRAWING_ORDER_KEY =
  'headerFooterDrawingsOrder'
export const DOCUMENT_SEGMENT_CONTENT_KEY = 'content'
export const DOCUMENT_SEGMENT_DATA_KEY = 'data'

export const DOCUMENT_INLINE_RUN_ATTRIBUTE = 'weave:inline-run'
export const DOCUMENT_PARAGRAPH_ATTRIBUTE = 'weave:paragraph'
export const DOCUMENT_SECTION_BREAK_ATTRIBUTE = 'weave:section-break'
export const DOCUMENT_TABLE_ATTRIBUTE = 'weave:table'
export const DOCUMENT_CUSTOM_BLOCK_ATTRIBUTE = 'weave:custom-block'

export const DOCUMENT_TABLE_START_TOKEN = '\x1A'
export const DOCUMENT_TABLE_END_TOKEN = '\x0F'
export const DOCUMENT_CUSTOM_BLOCK_TOKEN = '\b'
export const DOCUMENT_DRAWING_FIELD_PREFIX = 'field:'

export const COLLABORATIVE_DOCUMENT_SCHEMA_VERSION = 5
