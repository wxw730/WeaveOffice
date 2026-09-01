export const DOCUMENT_TYPES = ['spreadsheet', 'document'] as const

export type DocumentType = (typeof DOCUMENT_TYPES)[number]
