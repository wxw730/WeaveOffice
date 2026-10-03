import type { DocumentType } from '@weaveoffice/shared'

export type DocumentMemberRole = 'owner' | 'editor' | 'viewer'

export interface AuthenticatedUser {
  userId: string
  userName: string
}

export interface AuthenticationGrant {
  expiresAt: Date
  token: string
  user: AuthenticatedUser
}

export interface DocumentAccess {
  /** Server-only: expiry of the actual grant (membership takes precedence over sharing). */
  expiresAt?: Date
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
  userId: string
  userName: string
  password: string
}

export interface AuthenticationService {
  authenticate(token: string): Promise<AuthenticatedUser | null>
  authorizeDocument(
    token: string,
    collaborationKey: string,
    shareToken?: string,
  ): Promise<DocumentAccess | null>
  login(userId: string, password: string): Promise<AuthenticationGrant | null>
  logout(token: string): Promise<void>
  register(input: RegisterUserInput): Promise<AuthenticationGrant>
}

export class AuthUserIdAlreadyRegisteredError extends Error {
  constructor() {
    super('该工号已注册。')
    this.name = 'AuthUserIdAlreadyRegisteredError'
  }
}
