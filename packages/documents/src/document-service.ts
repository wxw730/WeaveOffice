import type { DocumentMemberRole } from '@weaveoffice/auth'
import type { DocumentType } from '@weaveoffice/shared'

export type { DocumentType } from '@weaveoffice/shared'
export type DocumentStatus = 'active' | 'trashed'

export interface DocumentSummary {
  id: string
  collaborationKey: string
  title: string
  type: DocumentType
  status: DocumentStatus
  role: DocumentMemberRole
  createdAt: Date
  updatedAt: Date
  trashedAt: Date | null
}

export interface CreateDocumentInput {
  title: string
  type: DocumentType
}

export interface ListDocumentsOptions {
  status?: DocumentStatus
}

export type AssignableDocumentMemberRole = Exclude<
  DocumentMemberRole,
  'owner'
>

export interface DocumentMember {
  userId: string
  displayName: string
  email: string
  role: DocumentMemberRole
  createdAt: Date
  updatedAt: Date
}

export type DocumentMemberErrorCode =
  | 'DOCUMENT_MEMBER_ALREADY_EXISTS'
  | 'DOCUMENT_MEMBER_LIST_DENIED'
  | 'DOCUMENT_MEMBER_MANAGE_DENIED'
  | 'DOCUMENT_MEMBER_NOT_FOUND'
  | 'DOCUMENT_MEMBER_OWNER_IMMUTABLE'
  | 'DOCUMENT_OWNER_TRANSFER_TARGET_INVALID'
  | 'DOCUMENT_USER_NOT_FOUND'

export class DocumentMemberError extends Error {
  readonly code: DocumentMemberErrorCode

  constructor(code: DocumentMemberErrorCode, message: string) {
    super(message)
    this.name = 'DocumentMemberError'
    this.code = code
  }
}

export interface DocumentService {
  addMember(
    ownerId: string,
    documentId: string,
    email: string,
    role: AssignableDocumentMemberRole,
  ): Promise<DocumentMember>
  create(
    ownerId: string,
    input: CreateDocumentInput,
    initialCollaborationUpdate?: Uint8Array,
  ): Promise<DocumentSummary>
  listMembers(userId: string, documentId: string): Promise<DocumentMember[]>
  list(
    userId: string,
    options?: ListDocumentsOptions,
  ): Promise<DocumentSummary[]>
  rename(
    userId: string,
    documentId: string,
    title: string,
  ): Promise<DocumentSummary | null>
  permanentlyDelete(userId: string, documentId: string): Promise<boolean>
  restore(
    userId: string,
    documentId: string,
  ): Promise<DocumentSummary | null>
  removeMember(
    ownerId: string,
    documentId: string,
    memberUserId: string,
  ): Promise<void>
  trash(userId: string, documentId: string): Promise<DocumentSummary | null>
  transferOwnership(
    ownerId: string,
    documentId: string,
    memberUserId: string,
  ): Promise<DocumentMember[]>
  updateMemberRole(
    ownerId: string,
    documentId: string,
    memberUserId: string,
    role: AssignableDocumentMemberRole,
  ): Promise<DocumentMember>
}
