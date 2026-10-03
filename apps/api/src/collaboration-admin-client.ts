import type { CollaborationAccessRefresh } from '@weaveoffice/shared'

export interface CollaborationDocumentRestorer {
  restore(documentId: string, snapshot: Uint8Array): Promise<number>
}

export function createCollaborationDocumentRestorer(options: {
  baseUrl: string
  token: string
}): CollaborationDocumentRestorer {
  return {
    async restore(documentId, snapshot) {
      const requestBody = new Uint8Array(snapshot.byteLength)
      requestBody.set(snapshot)
      const response = await fetch(
        `${options.baseUrl}/internal/documents/${encodeURIComponent(documentId)}/restore`,
        {
          body: requestBody,
          headers: {
            authorization: `Bearer ${options.token}`,
            'content-type': 'application/vnd.weaveoffice.yjs-update',
          },
          method: 'POST',
        },
      )
      if (!response.ok) {
        throw new Error(
          `Collaboration service rejected document restore with HTTP ${response.status}.`,
        )
      }
      const body = (await response.json()) as {
        collaborationGeneration?: unknown
      }
      if (
        typeof body.collaborationGeneration !== 'number' ||
        !Number.isSafeInteger(body.collaborationGeneration) ||
        body.collaborationGeneration < 1
      ) {
        throw new Error('Collaboration service returned an invalid generation.')
      }
      return body.collaborationGeneration
    },
  }
}
export interface CollaborationAccessRefresher {
  refresh(event: CollaborationAccessRefresh): Promise<void>
}

export function createCollaborationAccessRefresher(options: {
  baseUrl: string
  token: string
}): CollaborationAccessRefresher {
  return {
    async refresh(event) {
      const response = await fetch(`${options.baseUrl}/internal/access/refresh`, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(event),
        // A notification must not make an already-committed mutation hang forever.
        signal: AbortSignal.timeout(8_000),
      })
      if (!response.ok) throw new Error(`Collaboration access refresh returned HTTP ${response.status}.`)
      const result = await response.json() as { checkedConnections?: unknown }
      if (typeof result.checkedConnections !== 'number' || !Number.isSafeInteger(result.checkedConnections) ||
        result.checkedConnections < 0) throw new Error('Invalid collaboration access refresh acknowledgement.')
    },
  }
}
