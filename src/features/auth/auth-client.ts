import { readonly, ref } from 'vue'

import { readApiError, requestApi } from '../../lib/api-client'

export { ApiError as AuthApiError } from '../../lib/api-client'

export type DocumentMemberRole = 'owner' | 'editor' | 'viewer'

export interface AuthUser {
  id: string
  displayName: string
  email: string
}

export interface DocumentAccess {
  role: DocumentMemberRole
  user: AuthUser
}

interface AuthResponse {
  user: AuthUser
}

const mutableCurrentUser = ref<AuthUser | null>(null)
let initialized = false
let initializationPromise: Promise<AuthUser | null> | null = null

export const currentUser = readonly(mutableCurrentUser)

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

export async function login(email: string, password: string): Promise<AuthUser> {
  const response = await requestApi('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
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
  displayName: string,
  email: string,
  password: string,
): Promise<AuthUser> {
  const response = await requestApi('/api/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ displayName, email, password }),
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
): Promise<DocumentAccess> {
  const response = await requestApi(
    `/api/v1/documents/${encodeURIComponent(collaborationKey)}/access`,
  )

  if (!response.ok) {
    throw await readApiError(response)
  }

  return (await response.json()) as DocumentAccess
}
