import {
  ICommandService,
  type IDisposable,
  type IFreeze,
} from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import {
  SetFrozenMutation,
  type ISetFrozenMutationParams,
} from '@univerjs/sheets'
import type { FWorksheet } from '@univerjs/sheets/facade'
import type * as Y from 'yjs'

import type {
  LocalCollaborativeSheet,
  LocalCollaborativeWorkbook,
} from '../collaboration'

interface SheetFreezeObservers {
  disposeMoves: () => void
  freeze: Y.Map<unknown>
  freezeHandler: (event: Y.YMapEvent<unknown>, transaction: Y.Transaction) => void
  rowOrder: Y.Array<string>
  rowOrderHandler: (
    event: Y.YArrayEvent<string>,
    transaction: Y.Transaction,
  ) => void
  columnOrder: Y.Array<string>
  columnOrderHandler: (
    event: Y.YArrayEvent<string>,
    transaction: Y.Transaction,
  ) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isIntegerAtLeast(value: unknown, minimum: number): value is number {
  return Number.isSafeInteger(value) && Number(value) >= minimum
}

function toSetFrozenMutationParams(
  value: unknown,
): ISetFrozenMutationParams | undefined {
  if (
    !isRecord(value) ||
    typeof value.unitId !== 'string' ||
    typeof value.subUnitId !== 'string' ||
    !isIntegerAtLeast(value.startRow, -1) ||
    !isIntegerAtLeast(value.startColumn, -1) ||
    !isIntegerAtLeast(value.ySplit, 0) ||
    !isIntegerAtLeast(value.xSplit, 0)
  ) {
    return undefined
  }

  return {
    unitId: value.unitId,
    subUnitId: value.subUnitId,
    startRow: value.startRow,
    startColumn: value.startColumn,
    ySplit: value.ySplit,
    xSplit: value.xSplit,
    resetScroll:
      typeof value.resetScroll === 'boolean' ? value.resetScroll : undefined,
  }
}

function toUnfrozenState(): IFreeze {
  return {
    startRow: -1,
    startColumn: -1,
    ySplit: 0,
    xSplit: 0,
  }
}

export interface UniverYjsFreezeAdapterOptions {
  collaborativeWorkbook: LocalCollaborativeWorkbook
  univerAPI: FUniver
  workbookId: string
}

/** Synchronizes frozen row/column ranges through stable dimension IDs. */
export class UniverYjsFreezeAdapter {
  private readonly localOrigin = Symbol('univer-local-freeze')
  private readonly sheetObservers = new Map<string, SheetFreezeObservers>()
  private readonly sheetsObserver: (
    event: Y.YMapEvent<Y.Map<unknown>>,
  ) => void
  private readonly commandExecutedListener: IDisposable
  private applyingYjsChanges = 0
  private disposed = false

  constructor(private readonly options: UniverYjsFreezeAdapterOptions) {
    this.sheetsObserver = (event) => {
      for (const sheetId of event.keysChanged) {
        this.refreshSheetObservers(sheetId)
      }
    }

    for (const sheetId of options.collaborativeWorkbook.sheets.keys()) {
      this.refreshSheetObservers(sheetId)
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
      this.detachSheetObservers(sheetId)
    }
  }

  private handleUniverCommand(commandId: string, rawParams: unknown): void {
    if (
      this.disposed ||
      this.applyingYjsChanges > 0 ||
      commandId !== SetFrozenMutation.id
    ) {
      return
    }

    const params = toSetFrozenMutationParams(rawParams)

    if (!params || params.unitId !== this.options.workbookId) {
      return
    }

    const sheet = this.options.collaborativeWorkbook.getSheet(params.subUnitId)

    if (!sheet) {
      return
    }

    this.options.collaborativeWorkbook.document.transact(() => {
      sheet.setFreeze(params)
    }, this.localOrigin)
  }

  private refreshSheetObservers(sheetId: string): void {
    this.detachSheetObservers(sheetId)
    const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)

    if (!sheet) {
      return
    }

    const applyChange = (_event: unknown, transaction: Y.Transaction): void => {
      if (!this.shouldIgnoreYjsChange(transaction)) {
        this.applyYjsFreeze(sheetId, sheet)
      }
    }
    const freezeHandler: SheetFreezeObservers['freezeHandler'] = applyChange
    const rowOrderHandler: SheetFreezeObservers['rowOrderHandler'] = applyChange
    const columnOrderHandler: SheetFreezeObservers['columnOrderHandler'] =
      applyChange

    sheet.freeze.observe(freezeHandler)
    sheet.rowOrder.observe(rowOrderHandler)
    sheet.columnOrder.observe(columnOrderHandler)
    this.sheetObservers.set(sheetId, {
      disposeMoves: sheet.observeDimensionMoves(transaction => applyChange(undefined, transaction)),
      freeze: sheet.freeze,
      freezeHandler,
      rowOrder: sheet.rowOrder,
      rowOrderHandler,
      columnOrder: sheet.columnOrder,
      columnOrderHandler,
    })
  }

  private detachSheetObservers(sheetId: string): void {
    const observers = this.sheetObservers.get(sheetId)

    if (!observers) {
      return
    }

    observers.freeze.unobserve(observers.freezeHandler)
    observers.disposeMoves()
    observers.rowOrder.unobserve(observers.rowOrderHandler)
    observers.columnOrder.unobserve(observers.columnOrderHandler)
    this.sheetObservers.delete(sheetId)
  }

  private shouldIgnoreYjsChange(transaction: Y.Transaction): boolean {
    return this.disposed || transaction.origin === this.localOrigin
  }

  private applyYjsFreeze(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
  ): void {
    const workbook = this.options.univerAPI.getWorkbook(this.options.workbookId)
    const worksheet = workbook?.getSheetBySheetId(sheetId)

    if (!worksheet) {
      return
    }

    this.executeFreezeMutation(worksheet, sheet.getFreeze() ?? toUnfrozenState())
  }

  private executeFreezeMutation(worksheet: FWorksheet, freeze: IFreeze): void {
    this.applyingYjsChanges += 1

    try {
      worksheet
        .getInject()
        .get(ICommandService)
        .syncExecuteCommand(
          SetFrozenMutation.id,
          {
            unitId: this.options.workbookId,
            subUnitId: worksheet.getSheetId(),
            ...freeze,
          } satisfies ISetFrozenMutationParams,
          { onlyLocal: true },
        )
    } finally {
      this.applyingYjsChanges -= 1
    }
  }
}

export function createUniverYjsFreezeAdapter(
  options: UniverYjsFreezeAdapterOptions,
): UniverYjsFreezeAdapter {
  return new UniverYjsFreezeAdapter(options)
}
