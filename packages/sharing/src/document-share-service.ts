import type { DocumentType } from '@weaveoffice/shared'

export type DocumentShareRole = 'editor' | 'viewer'

export interface DocumentShare {
  id: string
  documentId: string
  createdBy: string
  tokenHint: string
  role: DocumentShareRole
  expiresAt: Date | null
  createdAt: Date
  updatedAt: Date
}

export interface CreatedDocumentShare {
  share: DocumentShare
  token: string
}

export interface CreateDocumentShareInput {
  role: DocumentShareRole
  expiresAt?: Date | null
}

export interface ResolvedDocumentShare {
  document: {
    id: string
    collaborationKey: string
    title: string
    type: DocumentType
  }
  share: DocumentShare
}

export type DocumentShareErrorCode =
  | 'DOCUMENT_SHARE_CREATE_DENIED'
  | 'DOCUMENT_SHARE_LIST_DENIED'
  | 'DOCUMENT_SHARE_NOT_FOUND'
  | 'DOCUMENT_SHARE_EXPIRES_AT_INVALID'

export class DocumentShareError extends Error {
  readonly code: DocumentShareErrorCode

  constructor(code: DocumentShareErrorCode, message: string) {
    super(message)
    this.name = 'DocumentShareError'
    this.code = code
  }
}

export interface DocumentShareService {
  create(
    ownerId: string,
    documentId: string,
    input: CreateDocumentShareInput,
  ): Promise<CreatedDocumentShare>
  list(ownerId: string, documentId: string): Promise<DocumentShare[]>
  resolve(token: string): Promise<ResolvedDocumentShare | null>
}
