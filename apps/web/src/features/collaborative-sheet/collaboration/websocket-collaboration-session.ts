import type { IWorkbookData } from '@univerjs/core'
import { WebsocketProvider } from 'y-websocket'
import { publishOnlyLocalAwareness, receiveCompactAwareness } from '../../../lib/local-awareness'
import * as Y from 'yjs'
import type { CollaborationPersistenceStatus } from '@weaveoffice/shared'
import { createCollaborationPersistenceController } from '../../../lib/collaboration-persistence-controller'
import { createCollaborationAccessChangeHandler } from '../../../lib/collaboration-access-change'

import {
  COMPACT_AWARENESS_VERSION,
  DOCUMENT_VERSION_RESTORED_CLOSE_CODE,
  DOCUMENT_ACCESS_CHANGED_CLOSE_CODE,
  createCollaborationRoomName,
  getCollaborationRoomKey,
} from '@weaveoffice/shared'
import {
  createLocalCollaborativeWorkbook,
  type LocalCollaborativeWorkbook,
} from './local-collaborative-workbook'
import { waitForCollaborationGenerationChange } from '../../../lib/collaboration-generation'
import { getCollaborationWebSocketUrl } from '../../../lib/runtime-config'
import {
  createCollaborationAwareness,
  type CollaborationAwareness,
  type CollaborationUserIdentity,
} from './collaboration-awareness'

export const INITIAL_CONNECTION_TIMEOUT_MS = 10_000
export const INITIAL_SYNC_TIMEOUT_MS = 60_000

export type CollaborationInitialSyncStatus = 'connecting' | 'syncing'

export interface WebsocketCollaborationSession {
  readonly documentId: string
  readonly roomName: string
  readonly workbook: LocalCollaborativeWorkbook
  readonly awareness: CollaborationAwareness
  recoverPersistence(): void
  prepareExport(): Promise<string>
  encodeSnapshot(): Uint8Array
  disconnect(): void
  reconnect(): void
  waitForSync(): Promise<void>
  destroy(): void
}

export interface CreateWebsocketCollaborationSessionOptions {
  authorizationRole?: 'owner' | 'editor' | 'viewer'
  onAccessChanged?(): void
  documentId: string
  collaborationGeneration?: number
  initialWorkbookData: IWorkbookData
  user?: CollaborationUserIdentity
  serverUrl?: string
  shareToken?: string
  signal?: AbortSignal
  onInitialSyncStatus?(status: CollaborationInitialSyncStatus): void
  getCurrentGeneration?(): Promise<number>
  onDocumentReplaced?(): void
  onPersistenceStatus?(status: CollaborationPersistenceStatus): void
}

function getDefaultServerUrl(): string {
  return getCollaborationWebSocketUrl()
}

function waitForInitialSync(
  provider: WebsocketProvider,
  signal?: AbortSignal,
  onStatusChange?: (status: CollaborationInitialSyncStatus) => void,
): Promise<void> {
  if (provider.synced) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    let connectionTimeoutId: number | undefined
    let syncTimeoutId: number | undefined

    const startSyncTimeout = (): void => {
      if (connectionTimeoutId !== undefined) {
        window.clearTimeout(connectionTimeoutId)
        connectionTimeoutId = undefined
      }

      onStatusChange?.('syncing')

      if (syncTimeoutId !== undefined) {
        return
      }

      syncTimeoutId = window.setTimeout(() => {
        cleanup()
        reject(
          new Error(
            `协作服务已连接，但文档数据同步超时（${INITIAL_SYNC_TIMEOUT_MS / 1000} 秒）。文档数据较大或网络较慢，请稍后重试。`,
          ),
        )
      }, INITIAL_SYNC_TIMEOUT_MS)
    }

    const handleStatus = (event: {
      status: 'connecting' | 'connected' | 'disconnected'
    }): void => {
      if (event.status === 'connected') {
        startSyncTimeout()
      }
    }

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
      if (connectionTimeoutId !== undefined) {
        window.clearTimeout(connectionTimeoutId)
      }
      if (syncTimeoutId !== undefined) {
        window.clearTimeout(syncTimeoutId)
      }
      provider.off('sync', handleSync)
      provider.off('status', handleStatus)
      provider.off('connection-close', handleClose)
      signal?.removeEventListener('abort', handleAbort)
    }

    provider.on('sync', handleSync)
    provider.on('status', handleStatus)
    const handleClose = (event: CloseEvent | null): void => {
      if (event?.code !== DOCUMENT_ACCESS_CHANGED_CLOSE_CODE) return
      cleanup()
      reject(new Error('文档权限或登录状态已变化，请重新加载。'))
    }
    provider.on('connection-close', handleClose)
    signal?.addEventListener('abort', handleAbort, { once: true })

    if (signal?.aborted) {
      handleAbort()
    } else if (provider.synced) {
      handleSync(true)
    } else if (provider.wsconnected) {
      startSyncTimeout()
    } else {
      onStatusChange?.('connecting')
      connectionTimeoutId = window.setTimeout(() => {
        cleanup()
        reject(
          new Error(
            `连接协作服务器超时（${INITIAL_CONNECTION_TIMEOUT_MS / 1000} 秒）。请检查网络和协作服务状态。`,
          ),
        )
      }, INITIAL_CONNECTION_TIMEOUT_MS)
    }
  })
}

export async function createWebsocketCollaborationSession(
  options: CreateWebsocketCollaborationSessionOptions,
): Promise<WebsocketCollaborationSession> {
  options.signal?.throwIfAborted()

  const roomName = createCollaborationRoomName(options.documentId)
  const document = new Y.Doc()
  const providerParams: Record<string, string> = {
    roomKey: getCollaborationRoomKey(options.documentId), awareness: COMPACT_AWARENESS_VERSION,
  }
  if (options.shareToken) providerParams.shareToken = options.shareToken
  if (options.authorizationRole) providerParams.role = options.authorizationRole
  if (options.collaborationGeneration !== undefined) {
    providerParams.generation = String(options.collaborationGeneration)
  }
  const provider = new WebsocketProvider(
    options.serverUrl ?? getDefaultServerUrl(),
    roomName,
    document,
    Object.keys(providerParams).length > 0
      ? { params: providerParams, disableBc: true }
      : undefined,
  )
  receiveCompactAwareness(provider)
  publishOnlyLocalAwareness(provider)
  const awareness = createCollaborationAwareness(provider, options.user)
  const persistenceController = createCollaborationPersistenceController(provider, options.onPersistenceStatus)
  const accessChange = createCollaborationAccessChangeHandler(provider, options.onAccessChanged)
  let replacementReported = false
  let replacementCheck: Promise<void> | null = null
  const reportReplacement = (): void => {
    if (replacementReported) return
    replacementReported = true
    options.onDocumentReplaced?.()
  }
  const handleConnectionClose = (event: CloseEvent | null): void => {
    if (accessChange.handle(event)) return
    if (event?.code === DOCUMENT_VERSION_RESTORED_CLOSE_CODE) {
      if (!options.getCurrentGeneration || !options.collaborationGeneration) {
        reportReplacement()
        return
      }
      replacementCheck ??= waitForCollaborationGenerationChange(
        options.getCurrentGeneration,
        options.collaborationGeneration,
      ).then(() => reportReplacement())
      return
    }
    if (!event) return
    if (!options.getCurrentGeneration || !options.collaborationGeneration) return
    replacementCheck ??= waitForCollaborationGenerationChange(
      options.getCurrentGeneration,
      options.collaborationGeneration,
      { attempts: 1 },
    ).then((changed) => {
      if (changed) reportReplacement()
      replacementCheck = null
    })
  }
  provider.on('connection-close', handleConnectionClose)

  try {
    await waitForInitialSync(
      provider,
      options.signal,
      options.onInitialSyncStatus,
    )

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
      recoverPersistence: persistenceController.recover,
      prepareExport: persistenceController.prepareExport,
      encodeSnapshot() {
        return Y.encodeStateAsUpdate(workbook.document)
      },
      disconnect() {
        if (!destroyed) {
          provider.disconnect()
        }
      },
      reconnect() {
        if (!destroyed && !accessChange.isInvalidated()) {
          provider.connect()
        }
      },
      waitForSync() {
        if (destroyed) {
          return Promise.reject(
            new Error('协作会话已经销毁，无法重新同步。'),
          )
        }

        return waitForInitialSync(
          provider,
          options.signal,
          options.onInitialSyncStatus,
        )
      },
      destroy() {
        if (destroyed) {
          return
        }

        destroyed = true
        persistenceController.dispose()
        provider.off('connection-close', handleConnectionClose)
        awareness.destroy()
        provider.destroy()
        workbook.destroy()
      },
    }
  } catch (error) {
    persistenceController.dispose()
    provider.off('connection-close', handleConnectionClose)
    awareness.destroy()
    provider.destroy()
    document.destroy()
    throw error
  }
}
