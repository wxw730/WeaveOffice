import type { IDocumentData } from '@univerjs/core'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

import {
  COLLABORATION_WEBSOCKET_PATH,
  createCollaborationRoomName,
} from '@weaveoffice/shared'
import {
  createCollaborationAwareness,
  type CollaborationAwareness,
  type CollaborationInitialSyncStatus,
  type CollaborationUserIdentity,
} from '../../collaborative-sheet/collaboration'
import {
  createLocalCollaborativeDocument,
  type LocalCollaborativeDocument,
} from './local-collaborative-document'

const INITIAL_CONNECTION_TIMEOUT_MS = 10_000
const INITIAL_SYNC_TIMEOUT_MS = 60_000

export interface WebsocketDocumentSession {
  readonly documentId: string
  readonly collaborativeDocument: LocalCollaborativeDocument
  readonly awareness: CollaborationAwareness
  destroy(): void
}

export interface CreateWebsocketDocumentSessionOptions {
  documentId: string
  initialDocument: IDocumentData
  user?: CollaborationUserIdentity
  shareToken?: string
  signal?: AbortSignal
  onInitialSyncStatus?(status: CollaborationInitialSyncStatus): void
}

function getServerUrl(): string {
  const configuredUrl = import.meta.env.VITE_COLLABORATION_WS_URL?.trim()
  if (configuredUrl) return configuredUrl

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${window.location.hostname}:1234${COLLABORATION_WEBSOCKET_PATH}`
}

function waitForInitialSync(
  provider: WebsocketProvider,
  signal?: AbortSignal,
  onStatusChange?: (status: CollaborationInitialSyncStatus) => void,
): Promise<void> {
  if (provider.synced) return Promise.resolve()

  return new Promise((resolve, reject) => {
    let connectionTimeout: number | undefined
    let syncTimeout: number | undefined

    const cleanup = (): void => {
      if (connectionTimeout !== undefined) window.clearTimeout(connectionTimeout)
      if (syncTimeout !== undefined) window.clearTimeout(syncTimeout)
      provider.off('sync', handleSync)
      provider.off('status', handleStatus)
      signal?.removeEventListener('abort', handleAbort)
    }
    const startSyncTimeout = (): void => {
      if (connectionTimeout !== undefined) {
        window.clearTimeout(connectionTimeout)
        connectionTimeout = undefined
      }
      onStatusChange?.('syncing')
      syncTimeout ??= window.setTimeout(() => {
        cleanup()
        reject(new Error('协作服务已连接，但文档数据同步超时（60 秒）。'))
      }, INITIAL_SYNC_TIMEOUT_MS)
    }
    const handleStatus = (event: { status: string }): void => {
      if (event.status === 'connected') startSyncTimeout()
    }
    const handleSync = (synced: boolean): void => {
      if (!synced) return
      cleanup()
      resolve()
    }
    const handleAbort = (): void => {
      cleanup()
      reject(new DOMException('协作初始化已取消。', 'AbortError'))
    }

    provider.on('sync', handleSync)
    provider.on('status', handleStatus)
    signal?.addEventListener('abort', handleAbort, { once: true })

    if (signal?.aborted) {
      handleAbort()
    } else if (provider.synced) {
      handleSync(true)
    } else if (provider.wsconnected) {
      startSyncTimeout()
    } else {
      onStatusChange?.('connecting')
      connectionTimeout = window.setTimeout(() => {
        cleanup()
        reject(new Error('连接协作服务器超时（10 秒）。请检查网络和服务状态。'))
      }, INITIAL_CONNECTION_TIMEOUT_MS)
    }
  })
}

export async function createWebsocketDocumentSession(
  options: CreateWebsocketDocumentSessionOptions,
): Promise<WebsocketDocumentSession> {
  options.signal?.throwIfAborted()

  const yDocument = new Y.Doc()
  const provider = new WebsocketProvider(
    getServerUrl(),
    createCollaborationRoomName(options.documentId),
    yDocument,
    options.shareToken
      ? { params: { shareToken: options.shareToken }, disableBc: true }
      : undefined,
  )
  const awareness = createCollaborationAwareness(provider, options.user)

  try {
    await waitForInitialSync(
      provider,
      options.signal,
      options.onInitialSyncStatus,
    )
    const collaborativeDocument = createLocalCollaborativeDocument(yDocument)
    if (!collaborativeDocument.isInitialized()) {
      collaborativeDocument.initialize(options.initialDocument)
    }

    let destroyed = false
    return {
      documentId: options.documentId,
      collaborativeDocument,
      awareness,
      destroy() {
        if (destroyed) return
        destroyed = true
        awareness.destroy()
        provider.destroy()
        collaborativeDocument.destroy()
      },
    }
  } catch (error) {
    awareness.destroy()
    provider.destroy()
    yDocument.destroy()
    throw error
  }
}
