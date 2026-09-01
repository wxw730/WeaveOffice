import type { DocumentType } from '@weaveoffice/shared'

import { readApiError, requestApi } from '../../lib/api-client'

export type DocumentShareRole = 'editor' | 'viewer'

export interface DocumentShare {
  id: string
  documentId: string
  createdBy: string
  tokenHint: string
  role: DocumentShareRole
  expiresAt: string | null
  createdAt: string
  updatedAt: string
}

export interface CreatedDocumentShare {
  share: DocumentShare
  token: string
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

interface DocumentShareListResponse {
  shares: DocumentShare[]
}

function shareCollectionPath(documentId: string): string {
  return `/api/v1/documents/${encodeURIComponent(documentId)}/shares`
}

export async function listDocumentShares(
  documentId: string,
): Promise<DocumentShare[]> {
  const response = await requestApi(shareCollectionPath(documentId))

  if (!response.ok) {
    throw await readApiError(response)
  }

  return ((await response.json()) as DocumentShareListResponse).shares
}

export async function createDocumentShare(
  documentId: string,
  role: DocumentShareRole,
  expiresAt: string | null,
): Promise<CreatedDocumentShare> {
  const response = await requestApi(shareCollectionPath(documentId), {
    method: 'POST',
    body: JSON.stringify({ role, expiresAt }),
  })

  if (!response.ok) {
    throw await readApiError(response)
  }

  return (await response.json()) as CreatedDocumentShare
}

export async function resolveDocumentShare(
  token: string,
): Promise<ResolvedDocumentShare> {
  const response = await requestApi(
    `/api/v1/shares/${encodeURIComponent(token)}`,
  )

  if (!response.ok) {
    throw await readApiError(response)
  }

  return (await response.json()) as ResolvedDocumentShare
}
