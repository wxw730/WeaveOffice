import type {
  CollaborationConnectionAuthorization,
  CollaborationConnectionContext,
} from './main.js'
import {
  readSessionToken,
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

    const access = await authentication.authorizeDocument(
      token,
      context.documentId,
    )

    return access ? { canWrite: access.role !== 'viewer' } : false
  }
}
