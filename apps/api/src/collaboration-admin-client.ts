import type { CollaborationAccessRefresh } from '@weaveoffice/shared'
import { OfficeConversionError } from '@weaveoffice/shared'
import { readBoundedBody } from '@weaveoffice/office-conversion'

export function createCollaborationExportSnapshotLoader(options: { baseUrl: string; token: string }) {
  return async (documentId: string, ticket: string, userId: string, generation: number): Promise<Uint8Array> => {
    try {
      const query = new URLSearchParams({ documentId, userId, generation: String(generation) })
      const response = await fetch(`${options.baseUrl}/internal/exports/${encodeURIComponent(ticket)}?${query}`, { headers: { authorization: `Bearer ${options.token}` }, signal: AbortSignal.timeout(10_000) })
      if (!response.ok || !response.body || response.headers.get('content-type') !== 'application/vnd.weaveoffice.yjs-update') throw new OfficeConversionError('EXPORT_CONFIRMATION_INVALID', '导出确认已失效或版本已变化，请重新导出。', 409)
      return readBoundedBody(response.body, 128 * 1024 * 1024)
    } catch (error) {
      if (error instanceof OfficeConversionError) throw error
      throw new OfficeConversionError('EXPORT_CONFIRMATION_UNAVAILABLE', '无法取得已保存的导出内容，请稍后重试。')
    }
  }
}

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
  /** Respect a caller's overall deadline as well as the per-request timeout. */
  refresh(event: CollaborationAccessRefresh, signal?: AbortSignal): Promise<void>
}

export function createCollaborationAccessRefresher(options: {
  baseUrl: string
  token: string
}): CollaborationAccessRefresher {
  return {
    async refresh(event, signal) {
      const response = await fetch(`${options.baseUrl}/internal/access/refresh`, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(event),
        // A notification must not make an already-committed mutation hang forever.
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000),
      })
      if (!response.ok) throw new Error(`Collaboration access refresh returned HTTP ${response.status}.`)
      const result = await response.json() as { checkedConnections?: unknown }
      if (typeof result.checkedConnections !== 'number' || !Number.isSafeInteger(result.checkedConnections) ||
        result.checkedConnections < 0) throw new Error('Invalid collaboration access refresh acknowledgement.')
    },
  }
}
