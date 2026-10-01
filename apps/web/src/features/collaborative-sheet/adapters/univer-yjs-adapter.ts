import type { ICellData, IDisposable, IRange } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import type {
  IRemoveNumfmtMutationParams,
  ISetNumfmtMutationParams,
  ISetRangeValuesMutationParams,
} from '@univerjs/sheets'
import type { ISheetValueChangedEventParams } from '@univerjs/sheets/facade'
import type * as Y from 'yjs'

import {
  materializeDocumentImageCellData,
  persistDocumentImageCellData,
  type DocumentImageStorageContext,
} from '../../documents/document-image-model'
import { parseCellIdentityKey } from '../collaboration/cell-key'
import { toCollaborativeCellData } from '../collaboration/collaborative-cell-data'
import type {
  LocalCollaborativeSheet,
  LocalCollaborativeWorkbook,
} from '../collaboration/local-collaborative-workbook'
import type { UniverYjsRemoteApplyGuard } from './univer-yjs-remote-apply-guard'

interface ChangedCell {
  row: number
  column: number
  data: ICellData | null
}

interface SheetCellsObserver {
  cells: Y.Map<ICellData>
  handler: (event: Y.YMapEvent<ICellData>, transaction: Y.Transaction) => void
}

type ResettableCellData = Omit<ICellData, 'custom'> & {
  custom: ICellData['custom'] | null
}

/** Univer mutation used to replay peer values without user-edit checks. */
export const REMOTE_CELL_VALUE_MUTATION_ID = 'sheet.mutation.set-range-values'
export const REMOTE_CELL_VALUE_EXECUTION_OPTIONS = {
  fromCollab: true,
} as const
const SET_NUMFMT_MUTATION_ID = 'sheet.mutation.set.numfmt'
const REMOVE_NUMFMT_MUTATION_ID = 'sheet.mutation.remove.numfmt'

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
  // to remove an existing property, although ICellData omits that null.
  return resettableData as ICellData
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null
}

export interface UniverYjsAdapterOptions {
  beforeApplyYjsChanges?: (sheetId: string) => void
  collaborativeWorkbook: LocalCollaborativeWorkbook
  imageStorage?: DocumentImageStorageContext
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
  private readonly univerCommandExecutedListener: IDisposable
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
    this.univerCommandExecutedListener = options.univerAPI.addEvent(
      options.univerAPI.Event.CommandExecuted,
      (event) => {
        if (event.id === SET_NUMFMT_MUTATION_ID) {
          const params = event.params as ISetNumfmtMutationParams
          this.handleNumfmtMutation(
            params.unitId,
            params.subUnitId,
            Object.values(params.values).flatMap(({ ranges }) => ranges),
          )
        } else if (event.id === REMOVE_NUMFMT_MUTATION_ID) {
          const params = event.params as IRemoveNumfmtMutationParams
          this.handleNumfmtMutation(
            params.unitId,
            params.subUnitId,
            params.ranges,
          )
        }
      },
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
    this.univerCommandExecutedListener.dispose()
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
              data == null
                ? null
                : toCollaborativeCellData(
                    this.options.imageStorage
                      ? persistDocumentImageCellData(
                          data,
                          collaborativeSheet.getCell(row, column),
                          this.options.imageStorage,
                        )
                      : data,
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

  /**
   * Univer 1.x applies number formats through a dedicated service and does not
   * emit `SheetValueChanged` for SetNumfmtMutation/RemoveNumfmtMutation. Read
   * the cells after those native mutations and persist their final resolved
   * style through the same collaborative cell model used by normal edits.
   */
  private handleNumfmtMutation(
    unitId: string,
    sheetId: string,
    ranges: readonly IRange[],
  ): void {
    if (
      this.disposed ||
      unitId !== this.options.workbookId ||
      this.applyingYjsChanges > 0 ||
      this.options.remoteApplyGuard.isApplying
    ) {
      return
    }

    const collaborativeSheet =
      this.options.collaborativeWorkbook.getSheet(sheetId)
    const facadeWorkbook = this.options.univerAPI.getWorkbook(unitId)
    const worksheet = facadeWorkbook?.getSheetBySheetId(sheetId)?.getSheet()
    const styles = facadeWorkbook?.getWorkbook().getStyles()

    if (!collaborativeSheet || !worksheet || !styles) {
      return
    }

    const changedCells = new Map<string, ChangedCell>()

    for (const range of ranges) {
      for (let row = range.startRow; row <= range.endRow; row += 1) {
        for (
          let column = range.startColumn;
          column <= range.endColumn;
          column += 1
        ) {
          const data = worksheet.getCellRaw(row, column)
          changedCells.set(`${row}:${column}`, {
            row,
            column,
            data:
              data == null
                ? null
                : toCollaborativeCellData(
                    this.options.imageStorage
                      ? persistDocumentImageCellData(
                          data,
                          collaborativeSheet.getCell(row, column),
                          this.options.imageStorage,
                        )
                      : data,
                    styles.getStyleByCell(data) ?? undefined,
                  ),
          })
        }
      }
    }

    if (changedCells.size === 0) {
      return
    }

    this.options.collaborativeWorkbook.document.transact(() => {
      for (const { row, column, data } of changedCells.values()) {
        if (data === null) {
          collaborativeSheet.deleteCell(row, column)
        } else {
          collaborativeSheet.setCell(row, column, data)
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
    this.options.beforeApplyYjsChanges?.(sheetId)
    const workbook = this.options.univerAPI.getWorkbook(this.options.workbookId)
    const worksheet = workbook?.getSheetBySheetId(sheetId)

    if (!worksheet) {
      return
    }

    const changedCells: ChangedCell[] = []
    const rowIndexes = new Map(
      collaborativeSheet.getRowIds()
        .map((rowId, index) => [rowId, index]),
    )
    const columnIndexes = new Map(
      collaborativeSheet.getColumnIds()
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
        data: data
          ? this.options.imageStorage
            ? materializeDocumentImageCellData(
                collaborativeSheet.resolveCellData(data),
                this.options.imageStorage,
              )
            : collaborativeSheet.resolveCellData(data)
          : null,
      })
    }

    if (changedCells.length === 0) {
      return
    }

    const cellValue: NonNullable<
      ISetRangeValuesMutationParams['cellValue']
    > = {}

    for (const cell of changedCells) {
      const rowValues = cellValue[cell.row] ?? {}
      rowValues[cell.column] =
        cell.data === null ? null : createOverwriteCellData(cell.data)
      cellValue[cell.row] = rowValues
    }
    this.applyingYjsChanges += 1

    try {
      this.options.remoteApplyGuard.run(() => {
        this.options.univerAPI.syncExecuteCommand<ISetRangeValuesMutationParams>(
          REMOTE_CELL_VALUE_MUTATION_ID,
          {
            unitId: this.options.workbookId,
            subUnitId: sheetId,
            cellValue,
            isOverrideStyle: true,
          },
          REMOTE_CELL_VALUE_EXECUTION_OPTIONS,
        )
      })
    } finally {
      this.applyingYjsChanges -= 1
    }
  }
}

export function createUniverYjsAdapter(
  options: UniverYjsAdapterOptions,
): UniverYjsAdapter {
  return new UniverYjsAdapter(options)
}
