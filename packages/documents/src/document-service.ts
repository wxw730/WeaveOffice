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
  userName: string
  role: DocumentMemberRole
  createdAt: Date
  updatedAt: Date
}

export const MAX_DOCUMENT_MEMBER_BATCH_SIZE = 3000

export interface AddDocumentMemberInput {
  userId: string
  role: AssignableDocumentMemberRole
}

export interface AddDocumentMembersResult {
  /** Only the requested users, in request order, with their actual roles. */
  members: DocumentMember[]
  addedUserIds: string[]
  /** Existing permissions are never overwritten by this add-only operation. */
  existingUserIds: string[]
}

export type UpdateDocumentMemberInput = AddDocumentMemberInput

export interface UpdateDocumentMembersResult {
  members: DocumentMember[]
  updatedUserIds: string[]
  unchangedUserIds: string[]
}

export interface RemoveDocumentMembersResult {
  removedUserIds: string[]
  absentUserIds: string[]
}

export type DocumentMemberErrorCode =
  | 'DOCUMENT_MEMBER_ALREADY_EXISTS'
  | 'DOCUMENT_MEMBER_BATCH_INVALID'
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
    memberUserId: string,
    role: AssignableDocumentMemberRole,
  ): Promise<DocumentMember>
  addMembers(
    ownerId: string,
    documentId: string,
    members: readonly AddDocumentMemberInput[],
  ): Promise<AddDocumentMembersResult>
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
  removeMembers(
    ownerId: string,
    documentId: string,
    userIds: readonly string[],
  ): Promise<RemoveDocumentMembersResult>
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
  updateMembers(
    ownerId: string,
    documentId: string,
    members: readonly UpdateDocumentMemberInput[],
  ): Promise<UpdateDocumentMembersResult>
}
