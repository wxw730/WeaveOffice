import type { ICellData, IDisposable } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import type {
  FWorksheet,
  ISheetValueChangedEventParams,
} from '@univerjs/sheets/facade'
import type * as Y from 'yjs'

import {
  parseCellIdentityKey,
  toCollaborativeCellData,
  type LocalCollaborativeSheet,
  type LocalCollaborativeWorkbook,
} from '../collaboration'
import type { UniverYjsRemoteApplyGuard } from './univer-yjs-remote-apply-guard'

interface ChangedCell {
  row: number
  column: number
  data: ICellData | null
}

interface ChangedCellRun {
  row: number
  startColumn: number
  cells: ChangedCell[]
}

interface SheetCellsObserver {
  cells: Y.Map<ICellData>
  handler: (event: Y.YMapEvent<ICellData>, transaction: Y.Transaction) => void
}

type ResettableCellData = Omit<ICellData, 'custom'> & {
  custom: ICellData['custom'] | null
}

function createOverwriteCellData(data: ICellData): ICellData {
  const resettableData: ResettableCellData = {
    ...data,
    p: data.p ?? null,
    s: data.s ?? null,
    v: data.v ?? null,
    t: data.t ?? null,
    f: data.f ?? null,
    ref: data.ref ?? null,
    xf: data.xf ?? null,
    si: data.si ?? null,
    custom: data.custom ?? null,
  }

  // Univer accepts null for `custom` when applying a range mutation and uses it
  // to remove an existing property, although ICellData 0.25.1 omits that null.
  return resettableData as ICellData
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null
}

export interface UniverYjsAdapterOptions {
  collaborativeWorkbook: LocalCollaborativeWorkbook
  ignoredValueChangeCommandIds?: ReadonlySet<string>
  remoteApplyGuard: UniverYjsRemoteApplyGuard
  univerAPI: FUniver
  workbookId: string
}

/**
 * Synchronizes fine-grained cell changes between one Univer workbook and one Y.Doc.
 * Workbook structure, formatting outside cells, and awareness are intentionally out
 * of scope for this first adapter iteration.
 */
export class UniverYjsAdapter {
  private readonly localOrigin = Symbol('univer-local')
  private readonly sheetCellsObservers = new Map<string, SheetCellsObserver>()
  private readonly sheetsObserver: (
    event: Y.YMapEvent<Y.Map<unknown>>,
  ) => void
  private readonly univerBeforeCommandListener: IDisposable
  private readonly univerValueChangedListener: IDisposable
  private readonly formulaResultParams = new WeakSet<object>()
  private readonly ignoredValueChangeParams = new WeakSet<object>()
  private applyingYjsChanges = 0
  private disposed = false

  constructor(private readonly options: UniverYjsAdapterOptions) {
    this.sheetsObserver = (event) => {
      for (const sheetId of event.keysChanged) {
        this.refreshSheetObserver(sheetId)
      }
    }

    for (const sheetId of options.collaborativeWorkbook.sheets.keys()) {
      this.refreshSheetObserver(sheetId)
    }

    options.collaborativeWorkbook.sheets.observe(this.sheetsObserver)
    this.univerBeforeCommandListener = options.univerAPI.addEvent(
      options.univerAPI.Event.BeforeCommandExecute,
      (event) => {
        if (
          isObject(event.params) &&
          options.ignoredValueChangeCommandIds?.has(event.id)
        ) {
          this.ignoredValueChangeParams.add(event.params)
        }

        if (
          isObject(event.params) &&
          (event.options?.fromFormula === true ||
            event.options?.applyFormulaCalculationResult === true)
        ) {
          this.formulaResultParams.add(event.params)
        }
      },
    )
    this.univerValueChangedListener = options.univerAPI.addEvent(
      options.univerAPI.Event.SheetValueChanged,
      (event) => this.handleUniverValueChanged(event),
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
    this.univerBeforeCommandListener.dispose()
    this.univerValueChangedListener.dispose()
    this.options.collaborativeWorkbook.sheets.unobserve(this.sheetsObserver)

    for (const sheetId of this.sheetCellsObservers.keys()) {
      this.detachSheetObserver(sheetId)
    }
  }

  private handleUniverValueChanged(event: ISheetValueChangedEventParams): void {
    if (
      this.disposed ||
      this.applyingYjsChanges > 0 ||
      this.options.remoteApplyGuard.isApplying
    ) {
      return
    }

    if (
      isObject(event.payload.params) &&
      this.formulaResultParams.delete(event.payload.params)
    ) {
      return
    }

    if (
      isObject(event.payload.params) &&
      this.ignoredValueChangeParams.delete(event.payload.params)
    ) {
      return
    }

    const changesBySheet = new Map<string, ChangedCell[]>()
    const styles = this.options.univerAPI
      .getWorkbook(this.options.workbookId)
      ?.getWorkbook()
      .getStyles()

    for (const range of event.effectedRanges) {
      if (range.getUnitId() !== this.options.workbookId) {
        continue
      }

      const collaborativeSheet =
        this.options.collaborativeWorkbook.getSheet(range.getSheetId())

      if (!collaborativeSheet) {
        continue
      }

      const sheetChanges = changesBySheet.get(range.getSheetId()) ?? []
      const cellData = range.getCellDataGrid()
      const { startRow, startColumn, endRow, endColumn } = range.getRange()

      for (let row = startRow; row <= endRow; row += 1) {
        for (let column = startColumn; column <= endColumn; column += 1) {
          const data =
            cellData[row - startRow]?.[column - startColumn] ?? null
          sheetChanges.push({
            row,
            column,
            data:
              data === null
                ? null
                : toCollaborativeCellData(
                    data,
                    styles?.getStyleByCell(data) ?? undefined,
                  ),
          })
        }
      }

      changesBySheet.set(range.getSheetId(), sheetChanges)
    }

    if (changesBySheet.size === 0) {
      return
    }

    this.options.collaborativeWorkbook.document.transact(() => {
      for (const [sheetId, changes] of changesBySheet) {
        const collaborativeSheet =
          this.options.collaborativeWorkbook.getSheet(sheetId)

        if (!collaborativeSheet) {
          continue
        }

        for (const change of changes) {
          if (change.data === null) {
            collaborativeSheet.deleteCell(change.row, change.column)
          } else {
            collaborativeSheet.setCell(change.row, change.column, change.data)
          }
        }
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
      event: Y.YMapEvent<ICellData>,
      transaction: Y.Transaction,
    ) => {
      if (
        this.disposed ||
        transaction.origin === this.localOrigin ||
        event.keysChanged.size === 0
      ) {
        return
      }

      this.applyYjsCellChanges(sheetId, sheet, event.keysChanged)
    }

    sheet.cells.observe(handler)
    this.sheetCellsObservers.set(sheetId, {
      cells: sheet.cells,
      handler,
    })
  }

  private detachSheetObserver(sheetId: string): void {
    const observer = this.sheetCellsObservers.get(sheetId)

    if (!observer) {
      return
    }

    observer.cells.unobserve(observer.handler)
    this.sheetCellsObservers.delete(sheetId)
  }

  private applyYjsCellChanges(
    sheetId: string,
    collaborativeSheet: LocalCollaborativeSheet,
    changedKeys: ReadonlySet<string>,
  ): void {
    const workbook = this.options.univerAPI.getWorkbook(this.options.workbookId)
    const worksheet = workbook?.getSheetBySheetId(sheetId)

    if (!worksheet) {
      return
    }

    const changedCells: ChangedCell[] = []
    const rowIndexes = new Map(
      collaborativeSheet.rowOrder
        .toArray()
        .map((rowId, index) => [rowId, index]),
    )
    const columnIndexes = new Map(
      collaborativeSheet.columnOrder
        .toArray()
        .map((columnId, index) => [columnId, index]),
    )

    for (const key of changedKeys) {
      const { rowId, columnId } = parseCellIdentityKey(key)
      const row = rowIndexes.get(rowId)
      const column = columnIndexes.get(columnId)

      if (row === undefined || column === undefined) {
        continue
      }

      const data = collaborativeSheet.cells.get(key)
      changedCells.push({
        row,
        column,
        data: data ? collaborativeSheet.resolveCellData(data) : null,
      })
    }

    const updatedRuns = this.createHorizontalRuns(
      changedCells.filter((cell) => cell.data !== null),
    )
    const deletedRuns = this.createHorizontalRuns(
      changedCells.filter((cell) => cell.data === null),
    )

    this.applyingYjsChanges += 1

    try {
      this.applyUpdatedRuns(worksheet, updatedRuns)
      this.applyDeletedRuns(worksheet, deletedRuns)
    } finally {
      this.applyingYjsChanges -= 1
    }
  }

  private createHorizontalRuns(changes: ChangedCell[]): ChangedCellRun[] {
    const sortedChanges = [...changes].sort(
      (left, right) => left.row - right.row || left.column - right.column,
    )
    const runs: ChangedCellRun[] = []

    for (const change of sortedChanges) {
      const currentRun = runs.at(-1)

      if (
        currentRun &&
        currentRun.row === change.row &&
        currentRun.startColumn + currentRun.cells.length === change.column
      ) {
        currentRun.cells.push(change)
      } else {
        runs.push({
          row: change.row,
          startColumn: change.column,
          cells: [change],
        })
      }
    }

    return runs
  }

  private applyUpdatedRuns(
    worksheet: FWorksheet,
    runs: readonly ChangedCellRun[],
  ): void {
    let runIndex = 0

    while (runIndex < runs.length) {
      const firstRun = runs[runIndex]

      if (!firstRun) {
        break
      }

      const values: ICellData[][] = [
        firstRun.cells.map((cell) =>
          createOverwriteCellData(cell.data as ICellData),
        ),
      ]
      let nextRunIndex = runIndex + 1

      while (nextRunIndex < runs.length) {
        const nextRun = runs[nextRunIndex]

        if (
          !nextRun ||
          nextRun.row !== firstRun.row + values.length ||
          nextRun.startColumn !== firstRun.startColumn ||
          nextRun.cells.length !== firstRun.cells.length
        ) {
          break
        }

        values.push(
          nextRun.cells.map((cell) =>
            createOverwriteCellData(cell.data as ICellData),
          ),
        )
        nextRunIndex += 1
      }

      worksheet
        .getRange(
          firstRun.row,
          firstRun.startColumn,
          values.length,
          firstRun.cells.length,
        )
        .setValues(values)

      runIndex = nextRunIndex
    }
  }

  private applyDeletedRuns(
    worksheet: FWorksheet,
    runs: readonly ChangedCellRun[],
  ): void {
    let runIndex = 0

    while (runIndex < runs.length) {
      const firstRun = runs[runIndex]

      if (!firstRun) {
        break
      }

      let rowCount = 1
      let nextRunIndex = runIndex + 1

      while (nextRunIndex < runs.length) {
        const nextRun = runs[nextRunIndex]

        if (
          !nextRun ||
          nextRun.row !== firstRun.row + rowCount ||
          nextRun.startColumn !== firstRun.startColumn ||
          nextRun.cells.length !== firstRun.cells.length
        ) {
          break
        }

        rowCount += 1
        nextRunIndex += 1
      }

      worksheet
        .getRange(
          firstRun.row,
          firstRun.startColumn,
          rowCount,
          firstRun.cells.length,
        )
        .clear()

      runIndex = nextRunIndex
    }
  }
}

export function createUniverYjsAdapter(
  options: UniverYjsAdapterOptions,
): UniverYjsAdapter {
  return new UniverYjsAdapter(options)
}
