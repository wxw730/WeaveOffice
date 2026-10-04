// This budget is measured in JavaScript string.length (UTF-16 code units),
// not DOCX ZIP bytes. Lists are a dictionary, not a single text attribute.
export const MAX_DOCUMENT_LISTS_JSON_LENGTH = 1024 * 1024

export type DocumentListsMetadataErrorCode =
  | 'DOCUMENT_LISTS_TOO_LARGE'
  | 'DOCUMENT_LISTS_INVALID'

export class DocumentListsMetadataError extends Error {
  readonly code: DocumentListsMetadataErrorCode

  constructor(code: DocumentListsMetadataErrorCode) {
    super(code === 'DOCUMENT_LISTS_TOO_LARGE'
      ? '文档的编号或项目符号规则超过当前限制，已停止本次操作以避免丢失格式。'
      : '文档的编号或项目符号规则无法读取，已停止本次操作以避免覆盖原数据。')
    this.name = 'DocumentListsMetadataError'
    this.code = code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertLists(value: unknown): asserts value is Record<string, unknown> {
  if (!isRecord(value) || Object.values(value).some((list) =>
    !isRecord(list) || typeof list.listType !== 'string' ||
    !Array.isArray(list.nestingLevel) || list.nestingLevel.some((level) => !isRecord(level)),
  )) {
    throw new DocumentListsMetadataError('DOCUMENT_LISTS_INVALID')
  }
}

function assertLength(serialized: string): void {
  if (serialized.length > MAX_DOCUMENT_LISTS_JSON_LENGTH) {
    throw new DocumentListsMetadataError('DOCUMENT_LISTS_TOO_LARGE')
  }
}

// Callers keep their existing canonical JSON normalization. Reuse that
// serialization for the length check; no extra encoding or byte array needed.
export function serializeDocumentLists(value: unknown): string {
  const lists = value === undefined ? {} : value
  assertLists(lists)
  let serialized: string
  try {
    serialized = JSON.stringify(lists)
  } catch {
    throw new DocumentListsMetadataError('DOCUMENT_LISTS_INVALID')
  }
  assertLength(serialized)
  return serialized
}

export function parseDocumentLists<T extends object>(value: unknown): T {
  // A missing property is valid for an empty/older document, but an invalid
  // present property must never become {} and be written back by an editor.
  if (value === undefined) return {} as T
  if (typeof value !== 'string') {
    throw new DocumentListsMetadataError('DOCUMENT_LISTS_INVALID')
  }
  assertLength(value)
  let parsed: unknown
  try {
    parsed = JSON.parse(value) as unknown
  } catch {
    throw new DocumentListsMetadataError('DOCUMENT_LISTS_INVALID')
  }
  assertLists(parsed)
  return parsed as T
}

export function validateDocumentLists(value: unknown): void {
  serializeDocumentLists(value)
}
