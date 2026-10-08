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
import { visitUniqueRangeCells } from './visit-range-cells'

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
const MAX_STAGED_CELL_CHANGES = 128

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

    const rangesBySheet = new Map<string, IRange[]>()

    for (const range of event.effectedRanges) {
      if (range.getUnitId() !== this.options.workbookId) {
        continue
      }

      const ranges = rangesBySheet.get(range.getSheetId()) ?? []
      ranges.push(range.getRange())
      rangesBySheet.set(range.getSheetId(), ranges)
    }

    this.captureRangeCells(rangesBySheet)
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

    this.captureRangeCells(new Map([[sheetId, [...ranges]]]))
  }

  private captureRangeCells(rangesBySheet: ReadonlyMap<string, readonly IRange[]>): void {
    if (rangesBySheet.size === 0) return
    const workbook = this.options.univerAPI.getWorkbook(this.options.workbookId)
    const styles = workbook?.getWorkbook().getStyles()
    if (!workbook) return
    const groups = [...rangesBySheet].flatMap(([sheetId, ranges]) => {
      const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)
      const worksheet = workbook.getSheetBySheetId(sheetId)?.getSheet()
      return sheet && worksheet ? [{ sheet, worksheet, ranges,
        rowCount: worksheet.getRowCount(), columnCount: worksheet.getColumnCount() }] : []
    })
    if (groups.length === 0) return
    const visit = (consume: (sheet: LocalCollaborativeSheet, change: ChangedCell) => void): void => {
      for (const { sheet, worksheet, ranges, rowCount, columnCount } of groups) {
        visitUniqueRangeCells(ranges, (row, column) => {
          if (row >= rowCount || column >= columnCount) throw new RangeError('Collaborative cell range exceeds worksheet bounds.')
          const raw = worksheet.getCellRaw(row, column)
          const data = raw == null ? null : toCollaborativeCellData(
            this.options.imageStorage ? persistDocumentImageCellData(raw, sheet.getCell(row, column), this.options.imageStorage) : raw,
            styles?.getStyleByCell(raw) ?? undefined,
          )
          consume(sheet, { row, column, data })
        })
      }
    }
    // Preflight normalization before any Yjs writes: transact does not roll
    // back on an exception. Keep small operations single-pass with a bounded
    // staging buffer; large operations trade a second scan for bounded memory.
    let staged: Array<{ sheet: LocalCollaborativeSheet; change: ChangedCell }> | undefined = []
    visit((sheet, change) => {
      if (!staged) return
      if (staged.length < MAX_STAGED_CELL_CHANGES) staged.push({ sheet, change })
      else staged = undefined
    })
    const apply = (sheet: LocalCollaborativeSheet, { row, column, data }: ChangedCell): void => {
      if (data === null) sheet.deleteCell(row, column)
      else sheet.setCell(row, column, data)
    }
    this.options.collaborativeWorkbook.document.transact(() => {
      if (staged) for (const { sheet, change } of staged) apply(sheet, change)
      else visit(apply)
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
