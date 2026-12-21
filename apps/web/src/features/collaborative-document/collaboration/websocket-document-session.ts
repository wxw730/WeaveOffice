import type { IDocumentData } from '@univerjs/core'
import { WebsocketProvider } from 'y-websocket'
import { publishOnlyLocalAwareness } from '../../../lib/local-awareness'
import * as Y from 'yjs'
import type { CollaborationPersistenceStatus } from '@weaveoffice/shared'
import { createCollaborationPersistenceController } from '../../../lib/collaboration-persistence-controller'
import { createCollaborationAccessChangeHandler } from '../../../lib/collaboration-access-change'

import {
  DOCUMENT_VERSION_RESTORED_CLOSE_CODE,
  DOCUMENT_ACCESS_CHANGED_CLOSE_CODE,
  createCollaborationRoomName,
  getCollaborationRoomKey,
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
import { waitForCollaborationGenerationChange } from '../../../lib/collaboration-generation'
import { getCollaborationWebSocketUrl } from '../../../lib/runtime-config'

const INITIAL_CONNECTION_TIMEOUT_MS = 10_000
const INITIAL_SYNC_TIMEOUT_MS = 60_000

export interface WebsocketDocumentSession {
  readonly documentId: string
  readonly collaborativeDocument: LocalCollaborativeDocument
  readonly awareness: CollaborationAwareness
  recoverPersistence(): void
  prepareExport(): Promise<string>
  encodeSnapshot(): Uint8Array
  destroy(): void
}

export interface CreateWebsocketDocumentSessionOptions {
  authorizationRole?: 'owner' | 'editor' | 'viewer'
  onAccessChanged?(): void
  documentId: string
  collaborationGeneration?: number
  initialDocument: IDocumentData
  user?: CollaborationUserIdentity
  shareToken?: string
  signal?: AbortSignal
  onInitialSyncStatus?(status: CollaborationInitialSyncStatus): void
  getCurrentGeneration?(): Promise<number>
  onDocumentReplaced?(): void
  onPersistenceStatus?(status: CollaborationPersistenceStatus): void
}

function getServerUrl(): string {
  return getCollaborationWebSocketUrl()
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
      provider.off('connection-close', handleClose)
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
  const providerParams: Record<string, string> = { roomKey: getCollaborationRoomKey(options.documentId) }
  if (options.shareToken) providerParams.shareToken = options.shareToken
  if (options.authorizationRole) providerParams.role = options.authorizationRole
  if (options.collaborationGeneration !== undefined) {
    providerParams.generation = String(options.collaborationGeneration)
  }
  const provider = new WebsocketProvider(
    getServerUrl(),
    createCollaborationRoomName(options.documentId),
    yDocument,
    Object.keys(providerParams).length > 0
      ? { params: providerParams, disableBc: true }
      : undefined,
  )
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
    const collaborativeDocument = createLocalCollaborativeDocument(yDocument)
    if (!collaborativeDocument.isInitialized()) {
      collaborativeDocument.initialize(options.initialDocument)
    }

    let destroyed = false
    return {
      documentId: options.documentId,
      collaborativeDocument,
      awareness,
      recoverPersistence: persistenceController.recover,
      prepareExport: persistenceController.prepareExport,
      encodeSnapshot() {
        return Y.encodeStateAsUpdate(collaborativeDocument.document)
      },
      destroy() {
        if (destroyed) return
        destroyed = true
        persistenceController.dispose()
        provider.off('connection-close', handleConnectionClose)
        awareness.destroy()
        provider.destroy()
        collaborativeDocument.destroy()
      },
    }
  } catch (error) {
    persistenceController.dispose()
    provider.off('connection-close', handleConnectionClose)
    awareness.destroy()
    provider.destroy()
    yDocument.destroy()
    throw error
  }
}
