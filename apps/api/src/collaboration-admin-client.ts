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
