import type { IWorkbookData } from '@univerjs/core'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

import {
  COLLABORATION_WEBSOCKET_PATH,
  createCollaborationRoomName,
} from '@weaveoffice/shared'
import {
  createLocalCollaborativeWorkbook,
  type LocalCollaborativeWorkbook,
} from './local-collaborative-workbook'
import {
  createCollaborationAwareness,
  type CollaborationAwareness,
  type CollaborationUserIdentity,
} from './collaboration-awareness'

const INITIAL_SYNC_TIMEOUT_MS = 10_000

export interface WebsocketCollaborationSession {
  readonly documentId: string
  readonly roomName: string
  readonly workbook: LocalCollaborativeWorkbook
  readonly awareness: CollaborationAwareness
  disconnect(): void
  reconnect(): void
  waitForSync(): Promise<void>
  destroy(): void
}

export interface CreateWebsocketCollaborationSessionOptions {
  documentId: string
  initialWorkbookData: IWorkbookData
  user?: CollaborationUserIdentity
  serverUrl?: string
  shareToken?: string
  signal?: AbortSignal
}

function getDefaultServerUrl(): string {
  const configuredUrl = import.meta.env.VITE_COLLABORATION_WS_URL?.trim()

  if (configuredUrl) {
    return configuredUrl
  }

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${window.location.hostname}:1234${COLLABORATION_WEBSOCKET_PATH}`
}

function waitForInitialSync(
  provider: WebsocketProvider,
  signal?: AbortSignal,
): Promise<void> {
  if (provider.synced) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    const timeoutId = window.setTimeout(() => {
      cleanup()
      reject(
        new Error(
          `连接协作服务器超时（${INITIAL_SYNC_TIMEOUT_MS / 1000} 秒）。请确认协作服务器已启动。`,
        ),
      )
    }, INITIAL_SYNC_TIMEOUT_MS)

    const handleSync = (synced: boolean): void => {
      if (!synced) {
        return
      }

      cleanup()
      resolve()
    }

    const handleAbort = (): void => {
      cleanup()
      reject(new DOMException('协作初始化已取消。', 'AbortError'))
    }

    const cleanup = (): void => {
      window.clearTimeout(timeoutId)
      provider.off('sync', handleSync)
      signal?.removeEventListener('abort', handleAbort)
    }

    provider.on('sync', handleSync)
    signal?.addEventListener('abort', handleAbort, { once: true })

    if (signal?.aborted) {
      handleAbort()
    }
  })
}

export async function createWebsocketCollaborationSession(
  options: CreateWebsocketCollaborationSessionOptions,
): Promise<WebsocketCollaborationSession> {
  options.signal?.throwIfAborted()

  const roomName = createCollaborationRoomName(options.documentId)
  const document = new Y.Doc()
  const provider = new WebsocketProvider(
    options.serverUrl ?? getDefaultServerUrl(),
    roomName,
    document,
    options.shareToken
      ? { params: { shareToken: options.shareToken }, disableBc: true }
      : undefined,
  )
  const awareness = createCollaborationAwareness(provider, options.user)

  try {
    await waitForInitialSync(provider, options.signal)

    const workbook = createLocalCollaborativeWorkbook(undefined, document)

    if (!workbook.isInitialized()) {
      workbook.initialize(options.initialWorkbookData)
    }

    workbook.normalizeFormulaCells('normalize-derived-formula-values')

    let destroyed = false

    return {
      documentId: options.documentId,
      roomName,
      workbook,
      awareness,
      disconnect() {
        if (!destroyed) {
          provider.disconnect()
        }
      },
      reconnect() {
        if (!destroyed) {
          provider.connect()
        }
      },
      waitForSync() {
        if (destroyed) {
          return Promise.reject(
            new Error('协作会话已经销毁，无法重新同步。'),
          )
        }

        return waitForInitialSync(provider, options.signal)
      },
      destroy() {
        if (destroyed) {
          return
        }

        destroyed = true
        awareness.destroy()
        provider.destroy()
        workbook.destroy()
      },
    }
  } catch (error) {
    awareness.destroy()
    provider.destroy()
    document.destroy()
    throw error
  }
}
