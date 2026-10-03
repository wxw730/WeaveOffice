import type {
  CollaborationConnectionAuthorization,
  CollaborationConnectionContext,
} from './main.js'
import {
  readSessionToken,
  hashSessionToken,
  type AuthenticationService,
} from '@weaveoffice/auth'

export function createSessionDocumentAuthorizer(
  authentication: AuthenticationService,
): (
  context: CollaborationConnectionContext,
) => Promise<CollaborationConnectionAuthorization | false> {
  return async (context) => {
    const token = readSessionToken(context.request.headers.cookie)

    if (!token) {
      return false
    }

    const requestUrl = new URL(context.request.url ?? '/', 'http://localhost')
    const shareToken = requestUrl.searchParams.get('shareToken') ?? undefined

    const access = await authentication.authorizeDocument(
      token,
      context.documentId,
      shareToken,
    )

    return access
      ? {
          userId: access.user.userId,
          role: access.role,
          sessionTokenHash: hashSessionToken(token),
          expiresAt: access.expiresAt?.getTime(),
          canWrite: access.role !== 'viewer',
          collaborationGeneration:
            access.document.collaborationGeneration,
        }
      : false
  }
}
