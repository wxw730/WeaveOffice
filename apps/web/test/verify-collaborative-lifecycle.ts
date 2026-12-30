import assert from 'node:assert/strict'

import type { IWorkbookData } from '@univerjs/core'

import type {
  CollaborationAwarenessListener,
  CollaborationAwarenessSnapshot,
  WebsocketCollaborationSession,
} from '../src/features/collaborative-sheet/collaboration/index.js'
import {
  createCollaborativeSpreadsheetLifecycle,
  type CollaborativeSpreadsheetLifecycleFactories,
} from '../src/features/collaborative-sheet/services/create-collaborative-spreadsheet-lifecycle.js'
import type { StandaloneSpreadsheetSession } from '../src/features/collaborative-sheet/services/create-standalone-spreadsheet.js'

interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T | PromiseLike<T>): void
}

const container = {} as HTMLElement
const workbookData = { id: 'lifecycle-workbook' } as IWorkbookData
const awarenessSnapshot: CollaborationAwarenessSnapshot = {
  connections: [],
  connectionStatus: 'connected',
  users: [],
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: Deferred<T>['resolve']
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })

  return { promise, resolve }
}

function createFakeCollaborationSession(
  events: string[],
): WebsocketCollaborationSession {
  let destroyed = false

  return {
    documentId: 'lifecycle-document',
    roomName: 'sheet:lifecycle-document',
    workbook: {
      toWorkbookData() {
        events.push('read-workbook')
        return workbookData
      },
    },
    awareness: {
      subscribe(listener: CollaborationAwarenessListener) {
        events.push('subscribe-awareness')
        listener(awarenessSnapshot)
        return () => events.push('unsubscribe-awareness')
      },
    },
    disconnect() {},
    recoverPersistence() { events.push('recover-persistence') },
    reconnect() {},
    waitForSync() {
      return Promise.resolve()
    },
    encodeSnapshot() {
      events.push('encode-snapshot')
      return new Uint8Array([1, 2, 3])
    },
    destroy() {
      if (!destroyed) {
        destroyed = true
        events.push('destroy-collaboration')
      }
    },
  } as unknown as WebsocketCollaborationSession
}

function createFakeSpreadsheetSession(events: string[]): StandaloneSpreadsheetSession {
  let disposed = false

  return {
    testDriver: {
      applyRangeStyle() {},
      cancelFreeze() {},
      deleteColumns() {},
      deleteRows() {},
      deleteSheet: () => true,
      getActiveSheetId: () => 'budget-sheet',
      getCellFormula: () => '',
      getCollaborativeCellFormula: () => '',
      getCollaborationStateVector: () => '',
      getCellDisplayValue: () => '',
      getCellValue: () => null,
      getCellStyleData: () => null,
      getCollaborationStorageMetrics: () => ({
        cellRecords: 0,
        styleCatalogEntries: 0,
        styleReferenceCells: 0,
      }),
      getColumnCount: () => 26,
      getColumnVisible: () => true,
      getColumnWidth: () => 100,
      getFreeze: () => ({
        startRow: -1,
        startColumn: -1,
        xSplit: 0,
        ySplit: 0,
      }),
      getFilteredOutRows: () => [],
      getSharedFilterMode: () => true,
      getSharedFilterModeSwitchVisible: () => true,
      getSharedFilterRange: () => null,
      getMergedRanges: () => [],
      getPermissionRules: () => [],
      getCellRenderRect: () => ({ x: 0, y: 0, width: 88, height: 24 }),
      getCellEditable: () => true,
      getCellViewable: () => true,
      getNote: () => null,
      getCollaborativeNote: () => null,
      getFloatingImages: () => [],
      getRowCount: () => 100,
      getRowHeight: () => 20,
      getRowVisible: () => true,
      getScrollPosition: () => ({
        offsetX: 0,
        offsetY: 0,
        sheetViewStartColumn: 0,
        sheetViewStartRow: 0,
      }),
      getSelectionControlCount: () => 0,
      isSelectionDisabled: () => false,
      hideColumns() {},
      hideRows() {},
      getSheetIds: () => ['budget-sheet'],
      getSheetNames: () => ['预算'],
      insertColumns() {},
      insertRows() {},
      createOrUpdateNote() {},
      deleteNote() {},
      insertFloatingImage: async () => 'test-floating-image',
      insertSheet: () => 'test-sheet',
      createSharedFilter() {},
      mergeCells() {},
      deletePermissionRule: async () => true,
      openPermissionPanel: async () => true,
      openPermissionRule: async () => true,
      moveSheet() {},
      renameSheet() {},
      removeSharedFilter() {},
      setActiveSheet() {},
      setColumnWidth() {},
      setFreeze() {},
      setFloatingImageSize: async () => true,
      setRowHeight() {},
      setSharedFilterMode() {},
      setSharedFilterValues() {},
      sortRange() {},
      setCellValue() {},
      setCellValues() {},
      showColumns() {},
      showRows() {},
      unmergeCells() {},
    },
    startCellEditing() { events.push('start-cell-editing') },
    async commitPendingEdits() {
      events.push('commit-pending-edits')
    },
    hasUncommittedEdits() { return false },
    async discardPendingEdits() { events.push('discard-pending-edits'); return true },
    setLeavePromptVisible() {},
    setEditingPaused(paused) { events.push(`editing-paused:${paused}`) },
    dispose() {
      if (!disposed) {
        disposed = true
        events.push('dispose-spreadsheet')
      }
    },
  }
}

function createOptions(
  factories: CollaborativeSpreadsheetLifecycleFactories,
  events: string[],
  signal?: AbortSignal,
) {
  return {
    container,
    documentId: 'lifecycle-document',
    initialWorkbookData: workbookData,
    factories,
    onAwarenessChange() {
      events.push('receive-awareness')
    },
    signal,
  }
}

async function verifySuccessfulLifecycle(): Promise<void> {
  const events: string[] = []
  const factories: CollaborativeSpreadsheetLifecycleFactories = {
    async createCollaborationSession() {
      events.push('create-collaboration')
      return createFakeCollaborationSession(events)
    },
    async createSpreadsheetSession() {
      events.push('create-spreadsheet')
      return createFakeSpreadsheetSession(events)
    },
  }
  const lifecycle = await createCollaborativeSpreadsheetLifecycle(
    createOptions(factories, events),
  )

  assert.deepEqual(await lifecycle.createVersionSnapshot(), new Uint8Array([1, 2, 3]))

  lifecycle.dispose()
  lifecycle.dispose()

  assert.deepEqual(events, [
    'create-collaboration',
    'subscribe-awareness',
    'receive-awareness',
    'read-workbook',
    'create-spreadsheet',
    'commit-pending-edits',
    'encode-snapshot',
    'dispose-spreadsheet',
    'unsubscribe-awareness',
    'destroy-collaboration',
  ])
}

async function verifyReadonlyOptionForwarding(): Promise<void> {
  const events: string[] = []
  let receivedReadOnly: boolean | undefined
  const factories: CollaborativeSpreadsheetLifecycleFactories = {
    async createCollaborationSession() {
      return createFakeCollaborationSession(events)
    },
    async createSpreadsheetSession(_container, _workbookData, options) {
      receivedReadOnly = options.readOnly
      return createFakeSpreadsheetSession(events)
    },
  }
  const lifecycle = await createCollaborativeSpreadsheetLifecycle({
    ...createOptions(factories, events),
    readOnly: true,
  })

  assert.equal(receivedReadOnly, true)
  lifecycle.dispose()
}

async function verifyInitializationStatusForwarding(): Promise<void> {
  const events: string[] = []
  const statuses: string[] = []
  const factories: CollaborativeSpreadsheetLifecycleFactories = {
    async createCollaborationSession(options) {
      options.onInitialSyncStatus?.('syncing')
      return createFakeCollaborationSession(events)
    },
    async createSpreadsheetSession() {
      return createFakeSpreadsheetSession(events)
    },
  }
  const lifecycle = await createCollaborativeSpreadsheetLifecycle({
    ...createOptions(factories, events),
    onInitializationStatus(status) {
      statuses.push(status)
    },
  })

  assert.deepEqual(statuses, ['connecting', 'syncing', 'preparing-editor'])
  lifecycle.dispose()
}

async function verifyPerformanceMilestones(): Promise<void> {
  const events: string[] = []
  const milestones: string[] = []
  const factories: CollaborativeSpreadsheetLifecycleFactories = {
    async createCollaborationSession() {
      return createFakeCollaborationSession(events)
    },
    async createSpreadsheetSession() {
      return createFakeSpreadsheetSession(events)
    },
  }
  const lifecycle = await createCollaborativeSpreadsheetLifecycle({
    ...createOptions(factories, events),
    onPerformanceMilestone(milestone) {
      milestones.push(milestone)
    },
  })

  assert.deepEqual(milestones, [
    'collaboration-synced',
    'workbook-materialized',
    'editor-ready',
  ])
  lifecycle.dispose()
}

async function verifyFailedSpreadsheetInitialization(): Promise<void> {
  const events: string[] = []
  const initializationError = new Error('spreadsheet initialization failed')
  const factories: CollaborativeSpreadsheetLifecycleFactories = {
    async createCollaborationSession() {
      events.push('create-collaboration')
      return createFakeCollaborationSession(events)
    },
    async createSpreadsheetSession() {
      events.push('create-spreadsheet')
      throw initializationError
    },
  }

  await assert.rejects(
    createCollaborativeSpreadsheetLifecycle(createOptions(factories, events)),
    initializationError,
  )
  assert.deepEqual(events, [
    'create-collaboration',
    'subscribe-awareness',
    'receive-awareness',
    'read-workbook',
    'create-spreadsheet',
    'unsubscribe-awareness',
    'destroy-collaboration',
  ])
}

async function verifyAbortDuringCollaborationInitialization(): Promise<void> {
  const events: string[] = []
  const controller = new AbortController()
  const pendingCollaboration = createDeferred<WebsocketCollaborationSession>()
  const factories: CollaborativeSpreadsheetLifecycleFactories = {
    createCollaborationSession() {
      events.push('create-collaboration')
      return pendingCollaboration.promise
    },
    async createSpreadsheetSession() {
      events.push('unexpected-spreadsheet')
      return createFakeSpreadsheetSession(events)
    },
  }
  const initialization = createCollaborativeSpreadsheetLifecycle(
    createOptions(factories, events, controller.signal),
  )

  controller.abort()
  pendingCollaboration.resolve(createFakeCollaborationSession(events))
  await assert.rejects(initialization, { name: 'AbortError' })
  assert.deepEqual(events, [
    'create-collaboration',
    'destroy-collaboration',
  ])
}

async function verifyAbortDuringSpreadsheetInitialization(): Promise<void> {
  const events: string[] = []
  const controller = new AbortController()
  const spreadsheetStarted = createDeferred<void>()
  const pendingSpreadsheet = createDeferred<StandaloneSpreadsheetSession>()
  const factories: CollaborativeSpreadsheetLifecycleFactories = {
    async createCollaborationSession() {
      events.push('create-collaboration')
      return createFakeCollaborationSession(events)
    },
    createSpreadsheetSession() {
      events.push('create-spreadsheet')
      spreadsheetStarted.resolve(undefined)
      return pendingSpreadsheet.promise
    },
  }
  const initialization = createCollaborativeSpreadsheetLifecycle(
    createOptions(factories, events, controller.signal),
  )

  await spreadsheetStarted.promise
  controller.abort()
  pendingSpreadsheet.resolve(createFakeSpreadsheetSession(events))
  await assert.rejects(initialization, { name: 'AbortError' })
  assert.deepEqual(events, [
    'create-collaboration',
    'subscribe-awareness',
    'receive-awareness',
    'read-workbook',
    'create-spreadsheet',
    'dispose-spreadsheet',
    'unsubscribe-awareness',
    'destroy-collaboration',
  ])
}

await verifySuccessfulLifecycle()
await verifyReadonlyOptionForwarding()
await verifyInitializationStatusForwarding()
await verifyPerformanceMilestones()
await verifyFailedSpreadsheetInitialization()
await verifyAbortDuringCollaborationInitialization()
await verifyAbortDuringSpreadsheetInitialization()

// A paused newcomer must initialize read-only without replacing its Y.Doc;
// notifications from a disposed session must never affect the next editor.
const suspensionEvents: string[] = []
let notifyStatus: NonNullable<import('../src/features/collaborative-sheet/collaboration').CreateWebsocketCollaborationSessionOptions['onPersistenceStatus']> = () => undefined
const pausedLifecycle = await createCollaborativeSpreadsheetLifecycle({
  ...createOptions({
    async createCollaborationSession(options) {
      notifyStatus = options.onPersistenceStatus!
      notifyStatus('paused')
      return createFakeCollaborationSession(suspensionEvents)
    },
    async createSpreadsheetSession() { return createFakeSpreadsheetSession(suspensionEvents) },
  }, suspensionEvents),
  onPersistenceStatus(status) { suspensionEvents.push(`persistence:${status}`) },
})
assert.ok(suspensionEvents.includes('editing-paused:true'))
assert.ok(!suspensionEvents.includes('destroy-collaboration'))
pausedLifecycle.recoverPersistence()
assert.ok(suspensionEvents.includes('recover-persistence'))
notifyStatus('recovering')
notifyStatus('healthy')
assert.ok(suspensionEvents.includes('editing-paused:false'))
pausedLifecycle.dispose()
const eventsAfterDisposal = [...suspensionEvents]
notifyStatus('paused')
assert.deepEqual(suspensionEvents, eventsAfterDisposal)

console.log(
  'Collaborative lifecycle verification passed: success, failure cleanup, idempotent disposal, and initialization abort races.',
)
