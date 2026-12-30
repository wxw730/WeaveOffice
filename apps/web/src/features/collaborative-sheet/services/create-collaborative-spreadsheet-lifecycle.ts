import type { IWorkbookData } from '@univerjs/core'
import type { CollaborationPersistenceStatus } from '@weaveoffice/shared'
import type { EditorUiMode } from '../../../lib/editor-ui-mode'
import type { EmployeeRowProtectionController } from './employee-row-protection-controller'

import type {
  CollaborationAwarenessSnapshot,
  CollaborationInitialSyncStatus,
  CollaborationUserIdentity,
  CreateWebsocketCollaborationSessionOptions,
  WebsocketCollaborationSession,
} from '../collaboration'
import type {
  StandaloneSpreadsheetOptions,
  StandaloneSpreadsheetSession,
  StandaloneSpreadsheetTestDriver,
} from './create-standalone-spreadsheet'

export interface CollaborativeSpreadsheetLifecycleFactories {
  createCollaborationSession(
    options: CreateWebsocketCollaborationSessionOptions,
  ): Promise<WebsocketCollaborationSession>
  createSpreadsheetSession(
    container: HTMLElement,
    workbookData: IWorkbookData,
    options: StandaloneSpreadsheetOptions,
  ): Promise<StandaloneSpreadsheetSession>
}

export interface CreateCollaborativeSpreadsheetLifecycleOptions {
  onCellEditingChange?(editing: boolean): void
  onUncommittedEditChange?(dirty: boolean): void
  uiMode?: EditorUiMode
  container: HTMLElement
  documentId: string
  collaborationGeneration?: number
  initialWorkbookData: IWorkbookData
  factories: CollaborativeSpreadsheetLifecycleFactories
  onAwarenessChange(snapshot: CollaborationAwarenessSnapshot): void
  onInitializationStatus?(
    status: CollaborativeSpreadsheetInitializationStatus,
  ): void
  onPerformanceMilestone?(
    milestone: CollaborativeSpreadsheetLifecyclePerformanceMilestone,
  ): void
  getCurrentGeneration?(): Promise<number>
  onDocumentReplaced?(): void
  authorizationRole?: 'owner' | 'editor' | 'viewer'
  onAccessChanged?(): void
  onPersistenceStatus?(status: CollaborationPersistenceStatus): void
  canManagePermissions?: boolean
  readOnly?: boolean
  shareToken?: string
  user?: CollaborationUserIdentity
  signal?: AbortSignal
}

export type CollaborativeSpreadsheetInitializationStatus =
  | CollaborationInitialSyncStatus
  | 'preparing-editor'

export type CollaborativeSpreadsheetLifecyclePerformanceMilestone =
  | 'collaboration-synced'
  | 'workbook-materialized'
  | 'editor-ready'

export interface CollaborativeSpreadsheetLifecycle {
  startCellEditing(): void
  readonly documentId: string
  readonly employeeProtection?: EmployeeRowProtectionController
  readonly testDriver: CollaborativeSpreadsheetTestDriver
  createVersionSnapshot(): Promise<Uint8Array>
  recoverPersistence(): void
  prepareExport(): Promise<string>
  hasUncommittedEdits(): boolean
  discardPendingEdits(): Promise<boolean>
  setLeavePromptVisible(visible: boolean): void
  dispose(): void
}

export interface CollaborativeSpreadsheetTestDriver
  extends StandaloneSpreadsheetTestDriver {
  disconnect(): void
  reconnect(): void
  waitForSync(): Promise<void>
}

export async function createCollaborativeSpreadsheetLifecycle(
  options: CreateCollaborativeSpreadsheetLifecycleOptions,
): Promise<CollaborativeSpreadsheetLifecycle> {
  let collaborationSession: WebsocketCollaborationSession | null = null
  let spreadsheetSession: StandaloneSpreadsheetSession | null = null
  let unsubscribeAwareness: (() => void) | null = null
  let finalized = false
  let editingPaused = false

  const disposeCreatedResources = (): void => {
    const currentSpreadsheetSession = spreadsheetSession
    const currentUnsubscribeAwareness = unsubscribeAwareness
    const currentCollaborationSession = collaborationSession
    spreadsheetSession = null
    unsubscribeAwareness = null
    collaborationSession = null

    try {
      currentSpreadsheetSession?.dispose()
    } finally {
      try {
        currentUnsubscribeAwareness?.()
      } finally {
        currentCollaborationSession?.destroy()
      }
    }
  }

  try {
    options.signal?.throwIfAborted()
    options.onInitializationStatus?.('connecting')
    collaborationSession =
      await options.factories.createCollaborationSession({
        documentId: options.documentId,
        collaborationGeneration: options.collaborationGeneration,
        getCurrentGeneration: options.getCurrentGeneration,
        initialWorkbookData: options.initialWorkbookData,
        onInitialSyncStatus: options.onInitializationStatus,
        onDocumentReplaced: options.onDocumentReplaced,
        authorizationRole: options.authorizationRole,
        onAccessChanged: options.onAccessChanged,
        onPersistenceStatus(status) {
          if (finalized) return
          editingPaused = status !== 'healthy'
          spreadsheetSession?.setEditingPaused(editingPaused)
          options.onPersistenceStatus?.(status)
        },
        signal: options.signal,
        shareToken: options.shareToken,
        user: options.user,
      })
    options.signal?.throwIfAborted()
    options.onPerformanceMilestone?.('collaboration-synced')
    options.onInitializationStatus?.('preparing-editor')

    unsubscribeAwareness = collaborationSession.awareness.subscribe(
      options.onAwarenessChange,
    )
    const workbookData = collaborationSession.workbook.toWorkbookData()
    options.onPerformanceMilestone?.('workbook-materialized')

    spreadsheetSession = await options.factories.createSpreadsheetSession(
      options.container,
      workbookData,
      {
        collaborativeWorkbook: collaborationSession.workbook,
        collaborationAwareness: collaborationSession.awareness,
        documentId: options.documentId,
        imageStorage: {
          collaborationKey: options.documentId,
          shareToken: options.shareToken,
        },
        canManagePermissions: options.canManagePermissions,
        readOnly: options.readOnly,
        onCellEditingChange: options.onCellEditingChange,
        onUncommittedEditChange: options.onUncommittedEditChange,
        uiMode: options.uiMode,
        signal: options.signal,
        user: options.user,
      },
    )
    options.signal?.throwIfAborted()
    options.onPerformanceMilestone?.('editor-ready')
    if (editingPaused) spreadsheetSession.setEditingPaused(true)

    const activeCollaborationSession = collaborationSession
    const testDriver: CollaborativeSpreadsheetTestDriver = {
      ...spreadsheetSession.testDriver,
      disconnect() {
        activeCollaborationSession.disconnect()
      },
      reconnect() {
        activeCollaborationSession.reconnect()
      },
      waitForSync() {
        return activeCollaborationSession.waitForSync()
      },
    }

    return {
      documentId: options.documentId,
      get employeeProtection() { return spreadsheetSession?.employeeProtection },
      startCellEditing() { spreadsheetSession?.startCellEditing() },
      testDriver,
      hasUncommittedEdits() { return spreadsheetSession?.hasUncommittedEdits() ?? false },
      async discardPendingEdits() { return (await spreadsheetSession?.discardPendingEdits()) ?? true },
      setLeavePromptVisible(visible) { spreadsheetSession?.setLeavePromptVisible(visible) },
      recoverPersistence() { activeCollaborationSession.recoverPersistence() },
      async prepareExport() {
        await spreadsheetSession?.commitPendingEdits()
        if (finalized || editingPaused) throw new Error('文档已关闭或保存异常，无法导出。')
        return activeCollaborationSession.prepareExport()
      },
      async createVersionSnapshot() {
        await spreadsheetSession?.commitPendingEdits()
        return activeCollaborationSession.encodeSnapshot()
      },
      dispose() {
        if (finalized) {
          return
        }

        finalized = true
        disposeCreatedResources()
      },
    }
  } catch (error) {
    finalized = true
    disposeCreatedResources()
    throw error
  }
}
