import {
  DOCX_MIME_TYPE,
  XLS_MIME_TYPE,
  XLSX_MIME_TYPE,
  type DocumentType,
} from '@weaveoffice/shared'

import { readApiError, requestApi } from '../../lib/api-client'
import type { DocumentMemberRole } from '../auth'

export type { DocumentType } from '@weaveoffice/shared'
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
  userName: string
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

export interface DocumentImportSummary {
  paragraphCount: number
  tableCount: number
  imageCount: number
  characterCount: number
  warningCount: number
  warnings: string[]
}

export interface DocumentImportResponse {
  document: DocumentSummary
  import: DocumentImportSummary
}

export interface DocumentExportFile {
  blob: Blob
  fileName: string
}

export interface SpreadsheetExportFile extends DocumentExportFile {
  warnings: string[]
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
  userId: string,
  role: AssignableDocumentMemberRole,
): Promise<DocumentMember> {
  const response = await requestApi(memberPath(documentId), {
    method: 'POST',
    body: JSON.stringify({ userId, role }),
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

export async function createDocument(
  title: string,
  type: DocumentType = 'spreadsheet',
): Promise<DocumentSummary> {
  const response = await requestApi('/api/v1/documents', {
    method: 'POST',
    body: JSON.stringify({ title, type }),
  })

  if (!response.ok) {
    throw await readApiError(response)
  }

  return ((await response.json()) as DocumentResponse).document
}

export async function importXlsxDocument(
  file: File,
): Promise<SpreadsheetImportResponse> {
  return importSpreadsheetFile(file, 'xlsx')
}

export async function importXlsDocument(file: File): Promise<SpreadsheetImportResponse> {
  return importSpreadsheetFile(file, 'xls')
}

export async function importSpreadsheetDocument(file: File): Promise<SpreadsheetImportResponse> {
  if (/\.xls$/iu.test(file.name)) return importXlsDocument(file)
  if (/\.xlsx$/iu.test(file.name)) return importXlsxDocument(file)
  throw new Error('请选择 .xls 或 .xlsx 格式的 Excel 工作簿。')
}

async function importSpreadsheetFile(file: File, kind: 'xls' | 'xlsx'): Promise<SpreadsheetImportResponse> {
  const response = await requestApi(
    `/api/v1/imports/${kind}?fileName=${encodeURIComponent(file.name)}`,
    {
      method: 'POST',
      headers: {
        'content-type': kind === 'xls' ? XLS_MIME_TYPE : XLSX_MIME_TYPE,
      },
      body: file,
    },
  )

  if (!response.ok) {
    throw await readApiError(response)
  }

  return (await response.json()) as SpreadsheetImportResponse
}

export async function importDocxDocument(
  file: File,
): Promise<DocumentImportResponse> {
  const response = await requestApi(
    `/api/v1/imports/docx?fileName=${encodeURIComponent(file.name)}`,
    {
      method: 'POST',
      headers: {
        'content-type': DOCX_MIME_TYPE,
      },
      body: file,
    },
  )

  if (!response.ok) {
    throw await readApiError(response)
  }

  return (await response.json()) as DocumentImportResponse
}

function readDownloadFileName(
  response: Response,
  fallbackTitle: string,
  extension: 'docx' | 'xlsx',
): string {
  const disposition = response.headers.get('content-disposition') ?? ''
  const encodedName = /filename\*=UTF-8''([^;]+)/iu.exec(disposition)?.[1]

  if (encodedName) {
    try {
      return decodeURIComponent(encodedName)
    } catch {
      // Fall back to the current document title.
    }
  }

  return `${fallbackTitle || 'CebOffice'}.${extension}`
}

export async function exportXlsxDocument(
  collaborationKey: string,
  title: string,
  shareToken?: string,
  exportTicket?: string,
  signal?: AbortSignal,
): Promise<SpreadsheetExportFile> {
  const params = new URLSearchParams()
  if (shareToken) params.set('shareToken', shareToken)
  if (exportTicket) params.set('exportTicket', exportTicket)
  const queryString = params.toString()
  const query = queryString ? `?${queryString}` : ''
  const response = await requestApi(
    `/api/v1/documents/${encodeURIComponent(collaborationKey)}/export/xlsx${query}`,
    { signal },
  )

  if (!response.ok) {
    throw await readApiError(response)
  }

  let warnings: string[] = []
  const encodedWarnings = response.headers.get('x-weaveoffice-export-warnings')
  if (encodedWarnings) {
    try {
      const value: unknown = JSON.parse(decodeURIComponent(encodedWarnings))
      if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
        warnings = value
      }
    } catch {
      // A malformed optional warning header must not block the download.
    }
  }

  return {
    blob: await response.blob(),
    fileName: readDownloadFileName(response, title, 'xlsx'),
    warnings,
  }
}

export async function exportDocxDocument(
  collaborationKey: string,
  title: string,
  shareToken?: string,
  exportTicket?: string,
  signal?: AbortSignal,
): Promise<DocumentExportFile> {
  const params = new URLSearchParams()
  if (shareToken) params.set('shareToken', shareToken)
  if (exportTicket) params.set('exportTicket', exportTicket)
  const queryString = params.toString()
  const query = queryString ? `?${queryString}` : ''
  const response = await requestApi(
    `/api/v1/documents/${encodeURIComponent(collaborationKey)}/export/docx${query}`,
    { signal },
  )

  if (!response.ok) {
    throw await readApiError(response)
  }

  return {
    blob: await response.blob(),
    fileName: readDownloadFileName(response, title, 'docx'),
  }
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
