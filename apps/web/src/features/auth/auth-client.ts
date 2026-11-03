import { readonly, ref } from 'vue'

import type { DocumentType } from '@weaveoffice/shared'

import { readApiError, requestApi } from '../../lib/api-client'

export { ApiError as AuthApiError } from '../../lib/api-client'

export type DocumentMemberRole = 'owner' | 'editor' | 'viewer'
export type AuthenticationMode = 'local' | 'host' | 'hybrid'

export interface AuthUser {
  userId: string
  userName: string
}

export interface DocumentAccess {
  document: {
    collaborationGeneration: number
    id: string
    title: string
    type: DocumentType
  }
  role: DocumentMemberRole
  user: AuthUser
}

interface DocumentAccessResponse extends Omit<DocumentAccess, 'document'> {
  document?: DocumentAccess['document']
}

interface AccessibleDocumentListResponse {
  documents: Array<{
    collaborationKey: string
    id: string
    title: string
    type: DocumentType
  }>
}

interface AuthResponse {
  user: AuthUser
}

const mutableCurrentUser = ref<AuthUser | null>(null)
let initialized = false
let initializationPromise: Promise<AuthUser | null> | null = null

export const currentUser = readonly(mutableCurrentUser)

export async function getAuthenticationMode(signal?: AbortSignal): Promise<AuthenticationMode> {
  const response = await requestApi('/api/v1/auth/config', { signal })
  if (!response.ok) throw await readApiError(response)
  const body = await response.json() as { mode?: unknown }
  if (body.mode !== 'local' && body.mode !== 'host' && body.mode !== 'hybrid') {
    throw new Error('服务器返回的登录方式配置不正确。')
  }
  return body.mode
}

export async function hostLogin(userId: string): Promise<AuthUser> {
  const response = await requestApi('/api/v1/auth/host-login', {
    method: 'POST',
    body: JSON.stringify({ userId }),
  })
  if (!response.ok) throw await readApiError(response)
  const body = await response.json() as AuthResponse
  initialized = true
  mutableCurrentUser.value = body.user
  return body.user
}

export async function refreshCurrentUser(): Promise<AuthUser | null> {
  const response = await requestApi('/api/v1/auth/me')

  initialized = true
  if (response.status === 401) {
    mutableCurrentUser.value = null
    return null
  }
  if (!response.ok) {
    throw await readApiError(response)
  }

  const body = (await response.json()) as AuthResponse
  mutableCurrentUser.value = body.user
  return body.user
}

export function ensureCurrentUser(): Promise<AuthUser | null> {
  if (initialized) {
    return Promise.resolve(mutableCurrentUser.value)
  }
  if (initializationPromise) {
    return initializationPromise
  }

  initializationPromise = refreshCurrentUser().finally(() => {
    initializationPromise = null
  })
  return initializationPromise
}

export async function login(userId: string, password: string): Promise<AuthUser> {
  const response = await requestApi('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ userId, password }),
  })

  if (!response.ok) {
    throw await readApiError(response)
  }

  const body = (await response.json()) as AuthResponse
  initialized = true
  mutableCurrentUser.value = body.user
  return body.user
}

export async function register(
  userName: string,
  userId: string,
  password: string,
): Promise<AuthUser> {
  const response = await requestApi('/api/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ userId, userName, password }),
  })

  if (!response.ok) {
    throw await readApiError(response)
  }

  const body = (await response.json()) as AuthResponse
  initialized = true
  mutableCurrentUser.value = body.user
  return body.user
}

export async function logout(): Promise<void> {
  const response = await requestApi('/api/v1/auth/logout', { method: 'POST' })

  if (!response.ok) {
    throw await readApiError(response)
  }

  initialized = true
  mutableCurrentUser.value = null
}

export async function getDocumentAccess(
  collaborationKey: string,
  shareToken?: string,
  signal?: AbortSignal,
): Promise<DocumentAccess> {
  const query = shareToken
    ? `?shareToken=${encodeURIComponent(shareToken)}`
    : ''
  const response = await requestApi(
    `/api/v1/documents/${encodeURIComponent(collaborationKey)}/access${query}`,
    { signal },
  )

  if (!response.ok) {
    throw await readApiError(response)
  }

  const access = (await response.json()) as DocumentAccessResponse

  if (
    access.document &&
    (access.document.type === 'spreadsheet' ||
      access.document.type === 'document')
  ) {
    return {
      ...access,
      document: {
        ...access.document,
        collaborationGeneration:
          Number.isSafeInteger(access.document.collaborationGeneration) &&
          access.document.collaborationGeneration > 0
            ? access.document.collaborationGeneration
            : 1,
      },
    } as DocumentAccess
  }

  // During a local rolling restart, the Vite client can update before the API
  // process. Fall back to the existing document list endpoint so an older API
  // response cannot prevent the spreadsheet itself from loading.
  const documentsResponse = await requestApi('/api/v1/documents?status=active', { signal })

  if (documentsResponse.ok) {
    const documents =
      ((await documentsResponse.json()) as AccessibleDocumentListResponse)
        .documents
    const document = documents.find(
      (candidate) => candidate.collaborationKey === collaborationKey,
    )

    if (document) {
      return {
        ...access,
        document: {
          collaborationGeneration: 1,
          id: document.id,
          title: document.title,
          type: document.type,
        },
      }
    }
  }

  return {
    ...access,
    document: {
      collaborationGeneration: 1,
      id: collaborationKey,
      title: '协作文档',
      type: 'spreadsheet',
    },
  }
}
