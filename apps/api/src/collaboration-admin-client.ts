import type { CollaborationAccessRefresh } from '@weaveoffice/shared'
import { OfficeConversionError, getCollaborationRoomKey } from '@weaveoffice/shared'
import type { CollaborationShard } from '@weaveoffice/collaboration-core'
import { readBoundedBody } from '@weaveoffice/office-conversion'

export function createCollaborationExportSnapshotLoader(options: { baseUrl: string; token: string }) {
  return async (documentId: string, ticket: string, userId: string, generation: number): Promise<Uint8Array> => {
    try {
      documentId = getCollaborationRoomKey(documentId)
      const query = new URLSearchParams({ documentId, roomKey: documentId, userId, generation: String(generation) })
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
      documentId = getCollaborationRoomKey(documentId)
      const requestBody = new Uint8Array(snapshot.byteLength)
      requestBody.set(snapshot)
      const response = await fetch(
        `${options.baseUrl}/internal/documents/${encodeURIComponent(documentId)}/restore?roomKey=${documentId}`,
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
  shards?: readonly CollaborationShard[]
}): CollaborationAccessRefresher {
  return {
    async refresh(event, signal) {
      const timeout = signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000)
      const documentId = 'documentId' in event ? getCollaborationRoomKey(event.documentId) : null
      const body = JSON.stringify(documentId ? { ...event, documentId } : event)
      // Session invalidation has no document key: visit EVERY configured shard,
      // coalesce within the existing request deadline, and report partial failure.
      const targets = !documentId && options.shards?.length ? options.shards.map(shard => shard.url) : [options.baseUrl]
      let next = 0
      let failed = false
      await Promise.all(Array.from({ length: Math.min(4, targets.length) }, async () => {
        while (next < targets.length) {
          const target = targets[next++]!
          try { await notify(target) } catch { failed = true }
        }
      }))
      if (failed) throw new Error('Collaboration access refresh failed on one or more shards.')

      async function notify(target: string): Promise<void> {
        const response = await fetch(`${target}/internal/access/refresh${documentId ? `?roomKey=${documentId}` : ''}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
          body,
          // A notification must not make an already-committed mutation hang forever.
          signal: timeout,
        })
        if (!response.ok) throw new Error(`Collaboration access refresh returned HTTP ${response.status}.`)
        const result = await response.json() as { checkedConnections?: unknown }
        if (typeof result.checkedConnections !== 'number' || !Number.isSafeInteger(result.checkedConnections) ||
          result.checkedConnections < 0) throw new Error('Invalid collaboration access refresh acknowledgement.')
      }
    },
  }
}
