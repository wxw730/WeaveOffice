import { XLSX_MIME_TYPE } from '@weaveoffice/shared'

import { readApiError, requestApi } from '../../lib/api-client'
import type { DocumentMemberRole } from '../auth'

export type DocumentType = 'spreadsheet' | 'document'
export type DocumentStatus = 'active' | 'trashed'
export type AssignableDocumentMemberRole = Exclude<DocumentMemberRole, 'owner'>

export interface DocumentSummary {
  id: string
  collaborationKey: string
  title: string
  type: DocumentType
  status: DocumentStatus
  role: DocumentMemberRole
  createdAt: string
  updatedAt: string
  trashedAt: string | null
}

export interface DocumentMember {
  userId: string
  displayName: string
  email: string
  role: DocumentMemberRole
  createdAt: string
  updatedAt: string
}

interface DocumentResponse {
  document: DocumentSummary
}

export interface SpreadsheetImportSummary {
  sheetCount: number
  populatedCellCount: number
  warningCount: number
  warnings: string[]
}

export interface SpreadsheetImportResponse {
  document: DocumentSummary
  import: SpreadsheetImportSummary
}

interface DocumentListResponse {
  documents: DocumentSummary[]
}

interface DocumentMemberResponse {
  member: DocumentMember
}

interface DocumentMemberListResponse {
  members: DocumentMember[]
}

function memberPath(documentId: string, memberUserId?: string): string {
  const base = `/api/v1/documents/${encodeURIComponent(documentId)}/members`
  return memberUserId
    ? `${base}/${encodeURIComponent(memberUserId)}`
    : base
}

export async function listDocumentMembers(
  documentId: string,
): Promise<DocumentMember[]> {
  const response = await requestApi(memberPath(documentId))

  if (!response.ok) {
    throw await readApiError(response)
  }

  return ((await response.json()) as DocumentMemberListResponse).members
}

export async function addDocumentMember(
  documentId: string,
  email: string,
  role: AssignableDocumentMemberRole,
): Promise<DocumentMember> {
  const response = await requestApi(memberPath(documentId), {
    method: 'POST',
    body: JSON.stringify({ email, role }),
  })

  if (!response.ok) {
    throw await readApiError(response)
  }

  return ((await response.json()) as DocumentMemberResponse).member
}

export async function updateDocumentMemberRole(
  documentId: string,
  memberUserId: string,
  role: AssignableDocumentMemberRole,
): Promise<DocumentMember> {
  const response = await requestApi(memberPath(documentId, memberUserId), {
    method: 'PATCH',
    body: JSON.stringify({ role }),
  })

  if (!response.ok) {
    throw await readApiError(response)
  }

  return ((await response.json()) as DocumentMemberResponse).member
}

export async function removeDocumentMember(
  documentId: string,
  memberUserId: string,
): Promise<void> {
  const response = await requestApi(memberPath(documentId, memberUserId), {
    method: 'DELETE',
  })

  if (!response.ok) {
    throw await readApiError(response)
  }
}

export async function transferDocumentOwnership(
  documentId: string,
  memberUserId: string,
): Promise<DocumentMember[]> {
  const response = await requestApi(
    `/api/v1/documents/${encodeURIComponent(documentId)}/transfer-ownership`,
    {
      method: 'POST',
      body: JSON.stringify({ memberUserId }),
    },
  )

  if (!response.ok) {
    throw await readApiError(response)
  }

  return ((await response.json()) as DocumentMemberListResponse).members
}

export async function listDocuments(
  status: DocumentStatus = 'active',
): Promise<DocumentSummary[]> {
  const response = await requestApi(
    `/api/v1/documents?status=${encodeURIComponent(status)}`,
  )

  if (!response.ok) {
    throw await readApiError(response)
  }

  return ((await response.json()) as DocumentListResponse).documents
}

export async function createDocument(title: string): Promise<DocumentSummary> {
  const response = await requestApi('/api/v1/documents', {
    method: 'POST',
    body: JSON.stringify({ title, type: 'spreadsheet' }),
  })

  if (!response.ok) {
    throw await readApiError(response)
  }

  return ((await response.json()) as DocumentResponse).document
}

export async function importXlsxDocument(
  file: File,
): Promise<SpreadsheetImportResponse> {
  const response = await requestApi(
    `/api/v1/imports/xlsx?fileName=${encodeURIComponent(file.name)}`,
    {
      method: 'POST',
      headers: {
        'content-type': XLSX_MIME_TYPE,
      },
      body: file,
    },
  )

  if (!response.ok) {
    throw await readApiError(response)
  }

  return (await response.json()) as SpreadsheetImportResponse
}

export async function renameDocument(
  documentId: string,
  title: string,
): Promise<DocumentSummary> {
  const response = await requestApi(
    `/api/v1/documents/${encodeURIComponent(documentId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    },
  )

  if (!response.ok) {
    throw await readApiError(response)
  }

  return ((await response.json()) as DocumentResponse).document
}

export async function trashDocument(
  documentId: string,
): Promise<DocumentSummary> {
  const response = await requestApi(
    `/api/v1/documents/${encodeURIComponent(documentId)}`,
    { method: 'DELETE' },
  )

  if (!response.ok) {
    throw await readApiError(response)
  }

  return ((await response.json()) as DocumentResponse).document
}

export async function restoreDocument(
  documentId: string,
): Promise<DocumentSummary> {
  const response = await requestApi(
    `/api/v1/documents/${encodeURIComponent(documentId)}/restore`,
    { method: 'POST' },
  )

  if (!response.ok) {
    throw await readApiError(response)
  }

  return ((await response.json()) as DocumentResponse).document
}

export async function permanentlyDeleteDocument(
  documentId: string,
): Promise<void> {
  const response = await requestApi(
    `/api/v1/documents/${encodeURIComponent(documentId)}/permanent`,
    { method: 'DELETE' },
  )

  if (!response.ok) {
    throw await readApiError(response)
  }
}
