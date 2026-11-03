import type { DocumentType } from '@weaveoffice/shared'

import { readApiError, requestApi } from '../../lib/api-client'

const VERSION_CONTENT_TYPE = 'application/vnd.weaveoffice.yjs-update'

export interface DocumentVersion {
  byteSize: number
  createdAt: string
  createdBy: {
    userId: string
    userName: string
  }
  documentId: string
  id: string
}

function versionPath(
  collaborationKey: string,
  shareToken?: string,
): string {
  const query = shareToken
    ? `?shareToken=${encodeURIComponent(shareToken)}`
    : ''
  return `/api/v1/documents/${encodeURIComponent(collaborationKey)}/versions${query}`
}

function nestedVersionPath(
  collaborationKey: string,
  versionId: string,
  suffix: string,
  shareToken?: string,
): string {
  const query = shareToken
    ? `?shareToken=${encodeURIComponent(shareToken)}`
    : ''
  return `/api/v1/documents/${encodeURIComponent(collaborationKey)}/versions/${encodeURIComponent(versionId)}${suffix}${query}`
}

export async function createDocumentVersion(
  collaborationKey: string,
  snapshot: Uint8Array,
  shareToken?: string,
): Promise<DocumentVersion> {
  const response = await requestApi(versionPath(collaborationKey, shareToken), {
    body: snapshot.slice().buffer,
    headers: { 'content-type': VERSION_CONTENT_TYPE },
    method: 'POST',
  })
  if (!response.ok) throw await readApiError(response)
  return ((await response.json()) as { version: DocumentVersion }).version
}

export async function listDocumentVersions(
  collaborationKey: string,
  shareToken?: string,
  signal?: AbortSignal,
): Promise<DocumentVersion[]> {
  const response = await requestApi(versionPath(collaborationKey, shareToken), { signal })
  if (!response.ok) throw await readApiError(response)
  return ((await response.json()) as { versions: DocumentVersion[] }).versions
}

export async function getDocumentVersionSnapshot(
  collaborationKey: string,
  versionId: string,
  shareToken?: string,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const response = await requestApi(
    nestedVersionPath(collaborationKey, versionId, '/content', shareToken),
    { signal },
  )
  if (!response.ok) throw await readApiError(response)
  return new Uint8Array(await response.arrayBuffer())
}

export async function restoreDocumentVersion(
  collaborationKey: string,
  versionId: string,
  shareToken?: string,
): Promise<number> {
  const response = await requestApi(
    nestedVersionPath(collaborationKey, versionId, '/restore', shareToken),
    { method: 'POST' },
  )
  if (!response.ok) throw await readApiError(response)
  return ((await response.json()) as { collaborationGeneration: number })
    .collaborationGeneration
}

export async function deleteDocumentVersion(
  collaborationKey: string,
  versionId: string,
  shareToken?: string,
): Promise<void> {
  const response = await requestApi(
    nestedVersionPath(collaborationKey, versionId, '', shareToken),
    { method: 'DELETE' },
  )
  if (!response.ok) throw await readApiError(response)
}

export interface VersionPreviewInput {
  documentId: string
  documentTitle: string
  documentType: DocumentType
  shareToken?: string
  snapshot: Uint8Array
}
