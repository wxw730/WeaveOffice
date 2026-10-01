import { ICommandService, type IDisposable, type IRange } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import {
  AddWorksheetMergeMutation,
  RemoveWorksheetMergeMutation,
} from '@univerjs/sheets'
import type { FWorksheet } from '@univerjs/sheets/facade'
import type * as Y from 'yjs'

import type {
  CollaborativeMergeData,
  LocalCollaborativeSheet,
  LocalCollaborativeWorkbook,
} from '../collaboration'
import type { UniverYjsRemoteApplyGuard } from './univer-yjs-remote-apply-guard'

interface MergeMutationParams {
  unitId: string
  subUnitId: string
  ranges: IRange[]
}

interface SheetMergeObserver {
  disposeMoves: () => void
  merges: Y.Map<CollaborativeMergeData>
  handler: (
    event: Y.YMapEvent<CollaborativeMergeData>,
    transaction: Y.Transaction,
  ) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isDimensionIndex(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0
}

function isRange(value: unknown): value is IRange {
  return (
    isRecord(value) &&
    isDimensionIndex(value.startRow) &&
    isDimensionIndex(value.endRow) &&
    isDimensionIndex(value.startColumn) &&
    isDimensionIndex(value.endColumn) &&
    value.startRow <= value.endRow &&
    value.startColumn <= value.endColumn
  )
}

function toMergeMutationParams(value: unknown): MergeMutationParams | undefined {
  if (
    !isRecord(value) ||
    typeof value.unitId !== 'string' ||
    typeof value.subUnitId !== 'string' ||
    !Array.isArray(value.ranges) ||
    !value.ranges.every(isRange)
  ) {
    return undefined
  }

  return {
    unitId: value.unitId,
    subUnitId: value.subUnitId,
    ranges: value.ranges,
  }
}

export interface UniverYjsMergeAdapterOptions {
  collaborativeWorkbook: LocalCollaborativeWorkbook
  univerAPI: FUniver
  workbookId: string
  remoteApplyGuard: UniverYjsRemoteApplyGuard
}

/** Synchronizes merged ranges while keeping their corners tied to stable IDs. */
export class UniverYjsMergeAdapter {
  private readonly localOrigin = Symbol('univer-local-merges')
  private readonly sheetObservers = new Map<string, SheetMergeObserver>()
  private readonly sheetsObserver: (
    event: Y.YMapEvent<Y.Map<unknown>>,
  ) => void
  private readonly commandExecutedListener: IDisposable
  private applyingYjsChanges = 0
  private disposed = false
  private readonly pending = new Set<string>()

  constructor(private readonly options: UniverYjsMergeAdapterOptions) {
    this.sheetsObserver = (event) => {
      for (const sheetId of event.keysChanged) {
        this.refreshSheetObserver(sheetId)
      }
    }

    for (const sheetId of options.collaborativeWorkbook.sheets.keys()) {
      this.refreshSheetObserver(sheetId)
    }

    options.collaborativeWorkbook.sheets.observe(this.sheetsObserver)
    this.commandExecutedListener = options.univerAPI.addEvent(
      options.univerAPI.Event.CommandExecuted,
      (event) => this.handleUniverCommand(event.id, event.params as unknown),
    )
  }

  getTransactionOrigin(): unknown {
    return this.localOrigin
  }

  dispose(): void {
    if (this.disposed) {
      return
    }

    this.disposed = true
    this.commandExecutedListener.dispose()
    this.options.collaborativeWorkbook.sheets.unobserve(this.sheetsObserver)

    for (const sheetId of [...this.sheetObservers.keys()]) {
      this.detachSheetObserver(sheetId)
    }
  }

  private handleUniverCommand(commandId: string, rawParams: unknown): void {
    if (this.disposed || this.applyingYjsChanges > 0 || this.options.remoteApplyGuard.isApplying) {
      return
    }

    const isAdd = commandId === AddWorksheetMergeMutation.id
    const isRemove = commandId === RemoveWorksheetMergeMutation.id

    if (!isAdd && !isRemove) {
      return
    }

    const params = toMergeMutationParams(rawParams)

    if (!params || params.unitId !== this.options.workbookId) {
      return
    }

    const sheet = this.options.collaborativeWorkbook.getSheet(params.subUnitId)

    if (!sheet) {
      return
    }

    this.options.collaborativeWorkbook.document.transact(() => {
      if (isAdd) {
        sheet.addMerges(params.ranges)
      } else {
        sheet.removeMerges(params.ranges)
      }
    }, this.localOrigin)
  }

  private refreshSheetObserver(sheetId: string): void {
    this.detachSheetObserver(sheetId)
    const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)

    if (!sheet) {
      return
    }

    const handler = (
      _event: Y.YMapEvent<CollaborativeMergeData>,
      transaction: Y.Transaction,
    ): void => {
      if (this.disposed || transaction.origin === this.localOrigin) {
        return
      }

      this.scheduleReconcile(sheetId, sheet)
    }

    sheet.merges.observe(handler)
    this.sheetObservers.set(sheetId, { merges: sheet.merges, handler,
      disposeMoves: sheet.observeDimensionMoves(() => this.scheduleReconcile(sheetId, sheet)),
    })
  }

  private detachSheetObserver(sheetId: string): void {
    const observer = this.sheetObservers.get(sheetId)

    if (!observer) {
      return
    }

    observer.merges.unobserve(observer.handler)
    observer.disposeMoves()
    this.sheetObservers.delete(sheetId)
  }

  private scheduleReconcile(sheetId: string, sheet: LocalCollaborativeSheet): void {
    if (this.pending.has(sheetId)) return
    this.pending.add(sheetId)
    queueMicrotask(() => {
      this.pending.delete(sheetId)
      if (!this.disposed && this.sheetObservers.get(sheetId)?.merges === sheet.merges) {
        this.applyYjsMergeChanges(sheetId, sheet)
      }
    })
  }

  private applyYjsMergeChanges(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
  ): void {
    const workbook = this.options.univerAPI.getWorkbook(this.options.workbookId)
    const worksheet = workbook?.getSheetBySheetId(sheetId)

    if (!worksheet) {
      return
    }

    const removedRanges = worksheet.getSheet().getMergeData()
    const addedRanges = sheet.getMergeRanges()
    const key = (range: IRange) => `${range.startRow}:${range.endRow}:${range.startColumn}:${range.endColumn}`
    if (removedRanges.map(key).sort().join(';') === addedRanges.map(key).sort().join(';')) return

    this.applyingYjsChanges += 1

    try {
      this.options.remoteApplyGuard.run(() => {
        this.executeMergeMutation(
          worksheet,
          RemoveWorksheetMergeMutation.id,
          removedRanges,
        )
        this.executeMergeMutation(
          worksheet,
          AddWorksheetMergeMutation.id,
          addedRanges,
        )
      })
    } finally {
      this.applyingYjsChanges -= 1
    }
  }

  private executeMergeMutation(
    worksheet: FWorksheet,
    commandId: string,
    ranges: readonly IRange[],
  ): void {
    if (ranges.length === 0) {
      return
    }

    worksheet
      .getInject()
      .get(ICommandService)
      .syncExecuteCommand(
        commandId,
        {
          unitId: this.options.workbookId,
          subUnitId: worksheet.getSheetId(),
          ranges: ranges.map((range) => ({ ...range })),
        },
        { onlyLocal: true, fromCollab: true },
      )
  }
}

export function createUniverYjsMergeAdapter(
  options: UniverYjsMergeAdapterOptions,
): UniverYjsMergeAdapter {
  return new UniverYjsMergeAdapter(options)
}
