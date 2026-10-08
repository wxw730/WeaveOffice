import type {
  IDocumentBody,
  IDrawingParam,
  IDisposable,
  IDocumentData,
  IFooterData,
  IHeaderData,
  JSONXActions,
} from '@univerjs/core'
import { JSONX, TextX } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import type { IDrawingManagerService } from '@univerjs/drawing'
import {
  RichTextEditingMutation,
  type IRichTextEditingMutationParams,
} from '@univerjs/docs'
import type * as Y from 'yjs'
import { DocumentListsMetadataError } from '@weaveoffice/shared'

import type { LocalCollaborativeDocument } from '../collaboration/local-collaborative-document'
import {
  materializeDocumentImageDocument,
  normalizeDocumentImageDocument,
  persistDocumentImageDocument,
  type DocumentImageStorageContext,
} from '../../documents/document-image-model'

function createDocumentBodyFragment(
  body: IDocumentBody,
  startIndex: number,
  length: number,
): IDocumentBody {
  const endIndex = startIndex + length
  return {
    dataStream: body.dataStream.slice(startIndex, endIndex),
    textRuns: (body.textRuns ?? [])
      .filter((run) => run.ed > startIndex && run.st < endIndex)
      .map((run) => ({
        ...run,
        st: Math.max(run.st, startIndex) - startIndex,
        ed: Math.min(run.ed, endIndex) - startIndex,
      })),
    paragraphs: (body.paragraphs ?? [])
      .filter(
        (paragraph) =>
          paragraph.startIndex >= startIndex && paragraph.startIndex < endIndex,
      )
      .map((paragraph) => ({
        ...paragraph,
        startIndex: paragraph.startIndex - startIndex,
      })),
    sectionBreaks: (body.sectionBreaks ?? [])
      .filter(
        (sectionBreak) =>
          sectionBreak.startIndex >= startIndex &&
          sectionBreak.startIndex < endIndex,
      )
      .map((sectionBreak) => ({
        ...sectionBreak,
        startIndex: sectionBreak.startIndex - startIndex,
      })),
    tables: (body.tables ?? [])
      .filter(
        (table) =>
          table.startIndex >= startIndex && table.endIndex <= endIndex,
      )
      .map((table) => ({
        ...table,
        startIndex: table.startIndex - startIndex,
        endIndex: table.endIndex - startIndex,
      })),
    customBlocks: (body.customBlocks ?? [])
      .filter(
        (customBlock) =>
          customBlock.startIndex >= startIndex &&
          customBlock.startIndex < endIndex,
      )
      .map((customBlock) => ({
        ...customBlock,
        startIndex: customBlock.startIndex - startIndex,
      })),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function findTextDifference(
  previousValue: string,
  nextValue: string,
): { index: number; deleteCount: number; insertText: string } | null {
  if (previousValue === nextValue) return null

  let prefixLength = 0
  const maximumPrefixLength = Math.min(previousValue.length, nextValue.length)
  while (
    prefixLength < maximumPrefixLength &&
    previousValue[prefixLength] === nextValue[prefixLength]
  ) {
    prefixLength += 1
  }

  let suffixLength = 0
  while (
    suffixLength < previousValue.length - prefixLength &&
    suffixLength < nextValue.length - prefixLength &&
    previousValue[previousValue.length - suffixLength - 1] ===
      nextValue[nextValue.length - suffixLength - 1]
  ) {
    suffixLength += 1
  }

  return {
    index: prefixLength,
    deleteCount: previousValue.length - prefixLength - suffixLength,
    insertText: nextValue.slice(prefixLength, nextValue.length - suffixLength),
  }
}

function valuesEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

type DocumentReferenceSegment = IHeaderData | IFooterData
type DocumentReferenceSegmentKind = 'headers' | 'footers'

const DOCUMENT_BODY_METADATA_KEYS = [
  'renderedPageBreaks',
  'textRuns',
  'paragraphs',
  'sectionBreaks',
  'customBlocks',
  'docxRawCustomBlocks',
  'docxRawBlocks',
  'docxExportExcludedRanges',
  'tables',
  'columnGroups',
  'blockRanges',
  'customRanges',
  'customDecorations',
  'payloads',
] as const satisfies ReadonlyArray<Exclude<keyof IDocumentBody, 'dataStream'>>

export interface UniverYjsDocumentAdapterOptions {
  collaborativeDocument: LocalCollaborativeDocument
  documentId: string
  drawingManagerService?: IDrawingManagerService
  imageStorage?: DocumentImageStorageContext
  onMetadataError?(error: DocumentListsMetadataError): void
  univerAPI: FUniver
}

export class UniverYjsDocumentAdapter {
  private readonly localOrigin = Symbol('univer-document-local')
  private readonly commandListener: IDisposable
  private readonly contentObserver: (
    event: Y.YTextEvent,
    transaction: Y.Transaction,
  ) => void
  private readonly propertiesObserver: (
    event: Y.YMapEvent<unknown>,
    transaction: Y.Transaction,
  ) => void
  private readonly tablesObserver: (
    events: Y.YEvent<Y.AbstractType<unknown>>[],
    transaction: Y.Transaction,
  ) => void
  private readonly drawingsObserver: (
    events: Y.YEvent<Y.AbstractType<unknown>>[],
    transaction: Y.Transaction,
  ) => void
  private readonly drawingOrderObserver: (
    event: Y.YArrayEvent<string>,
    transaction: Y.Transaction,
  ) => void
  private readonly headersObserver: (
    events: Y.YEvent<Y.AbstractType<unknown>>[],
    transaction: Y.Transaction,
  ) => void
  private readonly footersObserver: (
    events: Y.YEvent<Y.AbstractType<unknown>>[],
    transaction: Y.Transaction,
  ) => void
  private applyingRemoteChanges = 0
  private remoteSyncScheduled = false
  private localDrawingSyncScheduled = false
  private readonly pendingDrawingUpdates = new Map<string, IDrawingParam>()
  private disposed = false
  private metadataFailed = false
  private readonly drawingSubscriptions: Array<{ unsubscribe(): void }> = []

  constructor(private readonly options: UniverYjsDocumentAdapterOptions) {
    this.contentObserver = (_event, transaction) => {
      this.scheduleRemoteSync(transaction)
    }
    this.propertiesObserver = (_event, transaction) => {
      this.scheduleRemoteSync(transaction)
    }
    this.tablesObserver = (_events, transaction) => {
      this.scheduleRemoteSync(transaction)
    }
    this.drawingsObserver = (_events, transaction) => {
      this.scheduleRemoteSync(transaction)
    }
    this.drawingOrderObserver = (_event, transaction) => {
      this.scheduleRemoteSync(transaction)
    }
    this.headersObserver = (_events, transaction) => {
      this.scheduleRemoteSync(transaction)
    }
    this.footersObserver = (_events, transaction) => {
      this.scheduleRemoteSync(transaction)
    }
    options.collaborativeDocument.content.observe(this.contentObserver)
    options.collaborativeDocument.properties.observe(this.propertiesObserver)
    options.collaborativeDocument.tables.observeDeep(this.tablesObserver)
    options.collaborativeDocument.drawings.observeDeep(this.drawingsObserver)
    options.collaborativeDocument.drawingOrder.observe(
      this.drawingOrderObserver,
    )
    options.collaborativeDocument.headers.observeDeep(this.headersObserver)
    options.collaborativeDocument.footers.observeDeep(this.footersObserver)
    this.commandListener = options.univerAPI.addEvent(
      options.univerAPI.Event.CommandExecuted,
      (command) => {
        if (command.id !== RichTextEditingMutation.id) return
        this.runWithMetadataGuard(() => this.captureLocalMutation(command.params))
      },
    )
    if (options.drawingManagerService) {
      this.drawingSubscriptions.push(
        options.drawingManagerService.featurePluginUpdate$.subscribe(
          (drawings) => {
            const documentDrawings = drawings.filter(
              (drawing) => drawing.unitId === options.documentId,
            )
            if (documentDrawings.length > 0) {
              this.scheduleLocalDrawingSync(documentDrawings)
            }
          },
        ),
        options.drawingManagerService.featurePluginOrderUpdate$.subscribe(
          (drawingOrder) => {
            if (drawingOrder.unitId === options.documentId) {
              this.scheduleLocalDrawingSync()
            }
          },
        ),
      )
    }
  }

  getTransactionOrigin(): unknown {
    return this.localOrigin
  }

  isApplyingRemoteState(): boolean {
    return this.applyingRemoteChanges > 0
  }

  private runWithMetadataGuard(operation: () => void): void {
    if (this.disposed || this.metadataFailed) return
    try {
      operation()
    } catch (error) {
      if (!(error instanceof DocumentListsMetadataError)) throw error
      this.metadataFailed = true
      this.pendingDrawingUpdates.clear()
      // The native mutation may already have executed locally. Stop all
      // subsequent writes/replay and let the host pause editing and report it.
      // Never reconcile a stale/empty list dictionary back into Yjs.
      if (!this.options.onMetadataError) throw error
      this.options.onMetadataError(error)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.commandListener.dispose()
    this.options.collaborativeDocument.content.unobserve(this.contentObserver)
    this.options.collaborativeDocument.properties.unobserve(
      this.propertiesObserver,
    )
    this.options.collaborativeDocument.tables.unobserveDeep(this.tablesObserver)
    this.options.collaborativeDocument.drawings.unobserveDeep(
      this.drawingsObserver,
    )
    this.options.collaborativeDocument.drawingOrder.unobserve(
      this.drawingOrderObserver,
    )
    this.options.collaborativeDocument.headers.unobserveDeep(
      this.headersObserver,
    )
    this.options.collaborativeDocument.footers.unobserveDeep(
      this.footersObserver,
    )
    this.drawingSubscriptions.splice(0).forEach((subscription) => {
      subscription.unsubscribe()
    })
  }

  private captureLocalMutation(params: unknown): void {
    if (
      this.disposed ||
      this.applyingRemoteChanges > 0 ||
      (isRecord(params) && params.isSync === true)
    ) {
      return
    }

    const snapshot = this.getSnapshot()
    if (!snapshot?.body) return

    this.options.collaborativeDocument.applyDocumentData(
      this.prepareSnapshotForPersistence(snapshot),
      this.localOrigin,
    )
  }

  private scheduleLocalDrawingSync(drawings: IDrawingParam[] = []): void {
    if (this.disposed || this.metadataFailed) return
    drawings.forEach((drawing) => {
      this.pendingDrawingUpdates.set(drawing.drawingId, drawing)
    })
    if (
      this.disposed ||
      this.applyingRemoteChanges > 0 ||
      this.localDrawingSyncScheduled
    ) {
      return
    }
    this.localDrawingSyncScheduled = true
    queueMicrotask(() => {
      this.localDrawingSyncScheduled = false
      if (this.disposed || this.metadataFailed || this.applyingRemoteChanges > 0) return
      this.runWithMetadataGuard(() => this.syncLocalDrawings())
    })
  }

  private syncLocalDrawings(): void {
    const snapshot = this.getSnapshot()
    if (!snapshot) return
    const nextDrawings = structuredClone(snapshot.drawings ?? {})
    for (const [drawingId, drawingUpdate] of this.pendingDrawingUpdates) {
      const currentDrawing = nextDrawings[drawingId]
      if (!currentDrawing) continue
      nextDrawings[drawingId] = {
        ...currentDrawing,
        ...structuredClone(drawingUpdate),
      }
    }
    this.pendingDrawingUpdates.clear()
    const nextSnapshot = { ...snapshot, drawings: nextDrawings }

    if (!valuesEqual(snapshot.drawings ?? {}, nextDrawings)) {
      const action = JSONX.getInstance().replaceOp(
        ['drawings'],
        snapshot.drawings ?? {},
        nextDrawings,
      )
      if (action) {
        this.applyingRemoteChanges += 1
        try {
          this.executeRemoteMutation(action)
        } finally {
          this.applyingRemoteChanges -= 1
        }
      }
    }
    this.options.collaborativeDocument.applyDocumentData(
      this.prepareSnapshotForPersistence(nextSnapshot),
      this.localOrigin,
    )
  }

  private scheduleRemoteSync(transaction: Y.Transaction): void {
    if (
      this.disposed ||
      this.metadataFailed ||
      transaction.origin === this.localOrigin ||
      this.remoteSyncScheduled
    ) {
      return
    }

    this.remoteSyncScheduled = true
    queueMicrotask(() => {
      this.remoteSyncScheduled = false
      this.runWithMetadataGuard(() => this.applyRemoteState())
    })
  }

  private getSnapshot(): IDocumentData | undefined {
    return this.options.univerAPI
      .getDocument(this.options.documentId)
      ?.save()
  }

  private prepareSnapshotForPersistence(
    snapshot: IDocumentData,
  ): IDocumentData {
    if (!this.options.imageStorage) return snapshot

    const persistedSnapshot = this.options.collaborativeDocument.readImageReferences()
    return persistDocumentImageDocument(
      snapshot,
      persistedSnapshot,
      this.options.imageStorage,
    )
  }

  private executeRemoteMutation(
    actions: JSONXActions,
    segmentId = '',
  ): void {
    const params: IRichTextEditingMutationParams = {
      unitId: this.options.documentId,
      actions,
      textRanges: null,
      segmentId,
      noHistory: true,
      noNeedSetTextRange: true,
      isSync: true,
    }
    this.options.univerAPI.syncExecuteCommand(
      RichTextEditingMutation.id,
      params,
      // Native permissions must reject local viewer edits, not remote updates.
      // Keep replay local and out of the document's collaboration/history path.
      { onlyLocal: true, fromCollab: true },
    )
  }

  private applyRemoteState(): void {
    const currentSnapshot = this.getSnapshot()
    if (!currentSnapshot?.body) return

    const collaborativeSnapshot =
      this.options.collaborativeDocument.toDocumentData(currentSnapshot)
    const targetSnapshot: IDocumentData = this.options.imageStorage
      ? materializeDocumentImageDocument(
          collaborativeSnapshot,
          this.options.imageStorage,
        )
      : normalizeDocumentImageDocument(collaborativeSnapshot)
    const targetBody = targetSnapshot.body
    if (!targetBody) return

    this.applyingRemoteChanges += 1
    try {
      const jsonX = JSONX.getInstance()
      const structuralActions: JSONXActions[] = []
      const difference = findTextDifference(
        currentSnapshot.body.dataStream,
        targetBody.dataStream,
      )
      if (difference) {
        const textX = new TextX()
        if (difference.index > 0) textX.retain(difference.index)
        if (difference.deleteCount > 0) textX.delete(difference.deleteCount)
        if (difference.insertText) {
          textX.insert(
            difference.insertText.length,
            createDocumentBodyFragment(
              targetBody,
              difference.index,
              difference.insertText.length,
            ),
          )
        }
        structuralActions.push(
          jsonX.editOp(textX.serialize(), ['body']),
        )
      }
      if (
        !valuesEqual(
          currentSnapshot.tableSource ?? {},
          targetSnapshot.tableSource ?? {},
        )
      ) {
        const tableSourceAction = jsonX.replaceOp(
          ['tableSource'],
          currentSnapshot.tableSource ?? {},
          targetSnapshot.tableSource ?? {},
        )
        if (tableSourceAction) structuralActions.push(tableSourceAction)
      }
      const currentDrawings = currentSnapshot.drawings ?? {}
      const targetDrawings = targetSnapshot.drawings ?? {}
      for (const drawingId of Object.keys(currentDrawings)) {
        if (targetDrawings[drawingId]) continue
        const drawingAction = jsonX.removeOp(
          ['drawings', drawingId],
          currentDrawings[drawingId],
        )
        if (drawingAction) structuralActions.push(drawingAction)
      }
      for (const drawingId of Object.keys(targetDrawings)) {
        if (currentDrawings[drawingId]) continue
        const drawingAction = jsonX.insertOp(
          ['drawings', drawingId],
          targetDrawings[drawingId],
        )
        if (drawingAction) structuralActions.push(drawingAction)
      }
      if (
        !valuesEqual(
          currentSnapshot.drawingsOrder ?? [],
          targetSnapshot.drawingsOrder ?? [],
        )
      ) {
        const drawingOrderAction = jsonX.replaceOp(
          ['drawingsOrder'],
          currentSnapshot.drawingsOrder ?? [],
          targetSnapshot.drawingsOrder ?? [],
        )
        if (drawingOrderAction) structuralActions.push(drawingOrderAction)
      }
      this.appendReferenceSegmentStructureActions(
        jsonX,
        'headers',
        currentSnapshot.headers ?? {},
        targetSnapshot.headers ?? {},
        structuralActions,
      )
      this.appendReferenceSegmentStructureActions(
        jsonX,
        'footers',
        currentSnapshot.footers ?? {},
        targetSnapshot.footers ?? {},
        structuralActions,
      )
      if (structuralActions.length > 0) {
        const actions = structuralActions.reduce((combined, action) =>
          combined ? JSONX.compose(combined, action) : action,
        )
        this.executeRemoteMutation(actions)
      }

      const updatedSnapshot = structuralActions.length > 0 ? this.getSnapshot() : currentSnapshot
      if (!updatedSnapshot?.body) return

      const metadataActions: JSONXActions[] = []
      const appendReplacement = (
        path: string[],
        previousValue: unknown,
        nextValue: unknown,
      ): void => {
        if (valuesEqual(previousValue, nextValue)) return
        const action = jsonX.replaceOp(path, previousValue, nextValue)
        if (action) metadataActions.push(action)
      }

      appendReplacement(
        ['body', 'textRuns'],
        updatedSnapshot.body.textRuns ?? [],
        targetBody.textRuns ?? [],
      )
      appendReplacement(
        ['body', 'paragraphs'],
        updatedSnapshot.body.paragraphs ?? [],
        targetBody.paragraphs ?? [],
      )
      appendReplacement(
        ['body', 'sectionBreaks'],
        updatedSnapshot.body.sectionBreaks ?? [],
        targetBody.sectionBreaks ?? [],
      )
      appendReplacement(
        ['body', 'tables'],
        updatedSnapshot.body.tables ?? [],
        targetBody.tables ?? [],
      )
      appendReplacement(
        ['body', 'customBlocks'],
        updatedSnapshot.body.customBlocks ?? [],
        targetBody.customBlocks ?? [],
      )
      appendReplacement(
        ['lists'],
        updatedSnapshot.lists ?? {},
        targetSnapshot.lists ?? {},
      )
      appendReplacement(
        ['documentStyle'],
        updatedSnapshot.documentStyle,
        targetSnapshot.documentStyle,
      )
      appendReplacement(
        ['tableSource'],
        updatedSnapshot.tableSource ?? {},
        targetSnapshot.tableSource ?? {},
      )
      appendReplacement(
        ['drawings'],
        updatedSnapshot.drawings ?? {},
        targetSnapshot.drawings ?? {},
      )
      appendReplacement(
        ['drawingsOrder'],
        updatedSnapshot.drawingsOrder ?? [],
        targetSnapshot.drawingsOrder ?? [],
      )
      appendReplacement(
        ['headerFooterDrawingsOrder'],
        updatedSnapshot.headerFooterDrawingsOrder ?? [],
        targetSnapshot.headerFooterDrawingsOrder ?? [],
      )

      if (metadataActions.length > 0) {
        const actions = metadataActions.reduce((combined, action) =>
          combined ? JSONX.compose(combined, action) : action,
        )
        this.executeRemoteMutation(actions)
      }

      this.applyRemoteReferenceSegments(
        jsonX,
        'headers',
        targetSnapshot.headers ?? {},
      )
      this.applyRemoteReferenceSegments(
        jsonX,
        'footers',
        targetSnapshot.footers ?? {},
      )
    } finally {
      this.applyingRemoteChanges -= 1
    }
  }

  private appendReferenceSegmentStructureActions(
    jsonX: JSONX,
    kind: DocumentReferenceSegmentKind,
    currentSegments: Record<string, DocumentReferenceSegment>,
    targetSegments: Record<string, DocumentReferenceSegment>,
    actions: JSONXActions[],
  ): void {
    for (const [segmentId, currentSegment] of Object.entries(currentSegments)) {
      if (targetSegments[segmentId]) continue
      const action = jsonX.removeOp([kind, segmentId], currentSegment)
      if (action) actions.push(action)
    }
    for (const [segmentId, targetSegment] of Object.entries(targetSegments)) {
      if (currentSegments[segmentId]) continue
      const action = jsonX.insertOp([kind, segmentId], targetSegment)
      if (action) actions.push(action)
    }
  }

  private applyRemoteReferenceSegments(
    jsonX: JSONX,
    kind: DocumentReferenceSegmentKind,
    targetSegments: Record<string, DocumentReferenceSegment>,
  ): void {
    for (const [segmentId, targetSegment] of Object.entries(targetSegments)) {
      const currentSegment = this.getReferenceSegment(kind, segmentId)
      if (!currentSegment) continue

      const difference = findTextDifference(
        currentSegment.body.dataStream,
        targetSegment.body.dataStream,
      )
      if (difference) {
        const textX = new TextX()
        if (difference.index > 0) textX.retain(difference.index)
        if (difference.deleteCount > 0) textX.delete(difference.deleteCount)
        if (difference.insertText) {
          textX.insert(
            difference.insertText.length,
            createDocumentBodyFragment(
              targetSegment.body,
              difference.index,
              difference.insertText.length,
            ),
          )
        }
        this.executeRemoteMutation(
          jsonX.editOp(textX.serialize(), [kind, segmentId, 'body']),
          segmentId,
        )
      }

      const updatedSegment = this.getReferenceSegment(kind, segmentId)
      if (!updatedSegment) continue
      const metadataActions: JSONXActions[] = []
      for (const key of DOCUMENT_BODY_METADATA_KEYS) {
        this.appendPropertyAction(
          jsonX,
          [kind, segmentId, 'body', key],
          updatedSegment.body[key],
          targetSegment.body[key],
          metadataActions,
        )
      }
      const segmentMetadataKeys = new Set([
        ...Object.keys(updatedSegment),
        ...Object.keys(targetSegment),
      ])
      segmentMetadataKeys.delete('body')
      for (const key of segmentMetadataKeys) {
        this.appendPropertyAction(
          jsonX,
          [kind, segmentId, key],
          (updatedSegment as unknown as Record<string, unknown>)[key],
          (targetSegment as unknown as Record<string, unknown>)[key],
          metadataActions,
        )
      }
      if (metadataActions.length === 0) continue
      const actions = metadataActions.reduce((combined, action) =>
        combined ? JSONX.compose(combined, action) : action,
      )
      this.executeRemoteMutation(actions, segmentId)
    }
  }

  private getReferenceSegment(
    kind: DocumentReferenceSegmentKind,
    segmentId: string,
  ): DocumentReferenceSegment | undefined {
    // A segment read must not serialize all resources and clone the whole unit.
    // Read afresh after each native mutation and detach the returned segment.
    const snapshot = this.options.univerAPI.getDocument(this.options.documentId)?.getDocumentDataModel().getSnapshot()
    const segment = kind === 'headers'
      ? snapshot?.headers?.[segmentId]
      : snapshot?.footers?.[segmentId]
    return segment ? structuredClone(segment) : undefined
  }

  private appendPropertyAction(
    jsonX: JSONX,
    path: string[],
    previousValue: unknown,
    nextValue: unknown,
    actions: JSONXActions[],
  ): void {
    if (valuesEqual(previousValue, nextValue)) return
    const action =
      previousValue === undefined
        ? jsonX.insertOp(path, nextValue)
        : nextValue === undefined
          ? jsonX.removeOp(path, previousValue)
          : jsonX.replaceOp(path, previousValue, nextValue)
    if (action) actions.push(action)
  }
}

export function createUniverYjsDocumentAdapter(
  options: UniverYjsDocumentAdapterOptions,
): UniverYjsDocumentAdapter {
  return new UniverYjsDocumentAdapter(options)
}
