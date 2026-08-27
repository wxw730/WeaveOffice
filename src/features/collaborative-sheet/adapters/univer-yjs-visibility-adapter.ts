import {
  ICommandService,
  type IDisposable,
  type IRange,
} from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import {
  SetColHiddenMutation,
  SetColVisibleMutation,
  SetRowHiddenMutation,
  SetRowVisibleMutation,
} from '@univerjs/sheets'
import type { FWorksheet } from '@univerjs/sheets/facade'
import type * as Y from 'yjs'

import type {
  CollaborativeColumnData,
  CollaborativeRowData,
  LocalCollaborativeSheet,
  LocalCollaborativeWorkbook,
} from '../collaboration'

interface VisibilityMutationParams {
  unitId: string
  subUnitId: string
  ranges: IRange[]
}

interface VisibilityRun {
  start: number
  count: number
  hidden: boolean
}

interface SheetVisibilityObservers {
  rows: Y.Map<CollaborativeRowData>
  rowHandler: (
    event: Y.YMapEvent<CollaborativeRowData>,
    transaction: Y.Transaction,
  ) => void
  columns: Y.Map<CollaborativeColumnData>
  columnHandler: (
    event: Y.YMapEvent<CollaborativeColumnData>,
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

function toVisibilityMutationParams(
  value: unknown,
): VisibilityMutationParams | undefined {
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

function isHidden(
  data: CollaborativeRowData | CollaborativeColumnData | undefined,
): boolean {
  return data?.hd === 1
}

function createVisibilityRuns(
  changes: ReadonlyMap<number, boolean>,
): VisibilityRun[] {
  const runs: VisibilityRun[] = []

  for (const [index, hidden] of [...changes.entries()].sort(
    ([left], [right]) => left - right,
  )) {
    const currentRun = runs.at(-1)

    if (
      currentRun &&
      currentRun.hidden === hidden &&
      currentRun.start + currentRun.count === index
    ) {
      currentRun.count += 1
    } else {
      runs.push({ start: index, count: 1, hidden })
    }
  }

  return runs
}

export interface UniverYjsVisibilityAdapterOptions {
  collaborativeWorkbook: LocalCollaborativeWorkbook
  univerAPI: FUniver
  workbookId: string
}

/** Synchronizes hidden and visible row/column state through stable IDs. */
export class UniverYjsVisibilityAdapter {
  private readonly localOrigin = Symbol('univer-local-visibility')
  private readonly sheetObservers = new Map<
    string,
    SheetVisibilityObservers
  >()
  private readonly sheetsObserver: (
    event: Y.YMapEvent<Y.Map<unknown>>,
  ) => void
  private readonly commandExecutedListener: IDisposable
  private applyingYjsChanges = 0
  private disposed = false

  constructor(private readonly options: UniverYjsVisibilityAdapterOptions) {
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
    if (this.disposed || this.applyingYjsChanges > 0) {
      return
    }

    const isRowHidden = commandId === SetRowHiddenMutation.id
    const isRowVisible = commandId === SetRowVisibleMutation.id
    const isColumnHidden = commandId === SetColHiddenMutation.id
    const isColumnVisible = commandId === SetColVisibleMutation.id

    if (
      !isRowHidden &&
      !isRowVisible &&
      !isColumnHidden &&
      !isColumnVisible
    ) {
      return
    }

    const params = toVisibilityMutationParams(rawParams)

    if (!params || params.unitId !== this.options.workbookId) {
      return
    }

    const sheet = this.options.collaborativeWorkbook.getSheet(params.subUnitId)

    if (!sheet) {
      return
    }

    const isRow = isRowHidden || isRowVisible
    const hidden = isRowHidden || isColumnHidden

    this.options.collaborativeWorkbook.document.transact(() => {
      for (const range of params.ranges) {
        const start = isRow ? range.startRow : range.startColumn
        const end = isRow ? range.endRow : range.endColumn

        for (let index = start; index <= end; index += 1) {
          if (isRow) {
            sheet.setRowHidden(index, hidden)
          } else {
            sheet.setColumnHidden(index, hidden)
          }
        }
      }
    }, this.localOrigin)
  }

  private refreshSheetObservers(sheetId: string): void {
    this.detachSheetObservers(sheetId)
    const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)

    if (!sheet) {
      return
    }

    const rowHandler = (
      event: Y.YMapEvent<CollaborativeRowData>,
      transaction: Y.Transaction,
    ): void => {
      if (!this.shouldIgnoreYjsChange(transaction)) {
        this.applyYjsVisibilityChanges(sheetId, sheet, event, true)
      }
    }
    const columnHandler = (
      event: Y.YMapEvent<CollaborativeColumnData>,
      transaction: Y.Transaction,
    ): void => {
      if (!this.shouldIgnoreYjsChange(transaction)) {
        this.applyYjsVisibilityChanges(sheetId, sheet, event, false)
      }
    }

    sheet.rows.observe(rowHandler)
    sheet.columns.observe(columnHandler)
    this.sheetObservers.set(sheetId, {
      rows: sheet.rows,
      rowHandler,
      columns: sheet.columns,
      columnHandler,
    })
  }

  private detachSheetObservers(sheetId: string): void {
    const observers = this.sheetObservers.get(sheetId)

    if (!observers) {
      return
    }

    observers.rows.unobserve(observers.rowHandler)
    observers.columns.unobserve(observers.columnHandler)
    this.sheetObservers.delete(sheetId)
  }

  private shouldIgnoreYjsChange(transaction: Y.Transaction): boolean {
    return this.disposed || transaction.origin === this.localOrigin
  }

  private applyYjsVisibilityChanges(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
    event:
      | Y.YMapEvent<CollaborativeRowData>
      | Y.YMapEvent<CollaborativeColumnData>,
    isRow: boolean,
  ): void {
    const indexes = new Map(
      (isRow ? sheet.rowOrder : sheet.columnOrder)
        .toArray()
        .map((id, index) => [id, index]),
    )
    const data = isRow ? sheet.rows : sheet.columns
    const changes = new Map<number, boolean>()

    for (const key of event.keysChanged) {
      const index = indexes.get(key)

      if (index === undefined) {
        continue
      }

      const previousData = event.changes.keys.get(key)?.oldValue
      const previousHidden = isHidden(previousData)
      const currentHidden = isHidden(data.get(key))

      if (previousHidden !== currentHidden) {
        changes.set(index, currentHidden)
      }
    }

    this.applyVisibilityRuns(
      sheetId,
      createVisibilityRuns(changes),
      isRow,
    )
  }

  private applyVisibilityRuns(
    sheetId: string,
    runs: readonly VisibilityRun[],
    isRow: boolean,
  ): void {
    if (runs.length === 0) {
      return
    }

    const workbook = this.options.univerAPI.getWorkbook(this.options.workbookId)
    const worksheet = workbook?.getSheetBySheetId(sheetId)

    if (!worksheet) {
      return
    }

    this.applyingYjsChanges += 1

    try {
      for (const run of runs) {
        this.executeVisibilityMutation(worksheet, run, isRow)
      }
    } finally {
      this.applyingYjsChanges -= 1
    }
  }

  private executeVisibilityMutation(
    worksheet: FWorksheet,
    run: VisibilityRun,
    isRow: boolean,
  ): void {
    const range: IRange = isRow
      ? {
          startRow: run.start,
          endRow: run.start + run.count - 1,
          startColumn: 0,
          endColumn: Math.max(worksheet.getSheet().getColumnCount() - 1, 0),
        }
      : {
          startRow: 0,
          endRow: Math.max(worksheet.getSheet().getRowCount() - 1, 0),
          startColumn: run.start,
          endColumn: run.start + run.count - 1,
        }
    const commandId = isRow
      ? run.hidden
        ? SetRowHiddenMutation.id
        : SetRowVisibleMutation.id
      : run.hidden
        ? SetColHiddenMutation.id
        : SetColVisibleMutation.id

    worksheet
      .getInject()
      .get(ICommandService)
      .syncExecuteCommand(
        commandId,
        {
          unitId: this.options.workbookId,
          subUnitId: worksheet.getSheetId(),
          ranges: [range],
        },
        { onlyLocal: true },
      )
  }
}

export function createUniverYjsVisibilityAdapter(
  options: UniverYjsVisibilityAdapterOptions,
): UniverYjsVisibilityAdapter {
  return new UniverYjsVisibilityAdapter(options)
}
