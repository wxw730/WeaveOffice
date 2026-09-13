import type { DocumentType } from '@weaveoffice/shared'

export type DocumentMemberRole = 'owner' | 'editor' | 'viewer'

export interface AuthenticatedUser {
  id: string
  displayName: string
  email: string
}

export interface AuthenticationGrant {
  expiresAt: Date
  token: string
  user: AuthenticatedUser
}

export interface DocumentAccess {
  document: {
    collaborationGeneration: number
    id: string
    title: string
    type: DocumentType
  }
  role: DocumentMemberRole
  user: AuthenticatedUser
}

export interface RegisterUserInput {
  displayName: string
  email: string
  password: string
}

export interface AuthenticationService {
  authenticate(token: string): Promise<AuthenticatedUser | null>
  authorizeDocument(
    token: string,
    collaborationKey: string,
    shareToken?: string,
  ): Promise<DocumentAccess | null>
  login(email: string, password: string): Promise<AuthenticationGrant | null>
  logout(token: string): Promise<void>
  register(input: RegisterUserInput): Promise<AuthenticationGrant>
}

export class AuthEmailAlreadyRegisteredError extends Error {
  constructor() {
    super('该邮箱已注册。')
    this.name = 'AuthEmailAlreadyRegisteredError'
  }
}
