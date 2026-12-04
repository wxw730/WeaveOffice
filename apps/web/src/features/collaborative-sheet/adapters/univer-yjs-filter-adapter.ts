import {
  ICommandService,
  IUndoRedoService,
  type IDisposable,
  type IRange,
} from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import {
  FormulaCalculationTriggerService,
  SetTriggerFormulaCalculationStartMutation,
} from '@univerjs/engine-formula'
import {
  ReCalcSheetsFilterMutation,
  RemoveSheetsFilterMutation,
  SetSheetsFilterCriteriaMutation,
  SetSheetsFilterRangeMutation,
  SheetsFilterService,
  SheetsFilterSyncController,
  type IFilterColumn,
} from '@univerjs/sheets-filter'
import type * as Y from 'yjs'

import type {
  CollaborativeSpreadsheetFilterColumn,
  LocalCollaborativeSheet,
  LocalCollaborativeWorkbook,
} from '../collaboration'
import type { UniverYjsRemoteApplyGuard } from './univer-yjs-remote-apply-guard'
import { recalculateFilterVisibility } from './recalculate-filter-visibility'

const CUSTOM_FILTER_OPERATORS = new Set([
  'equal',
  'greaterThan',
  'greaterThanOrEqual',
  'lessThan',
  'lessThanOrEqual',
  'notEqual',
])

interface SheetFilterObservers {
  disposeMoves: () => void
  columnOrderHandler: (
    event: Y.YArrayEvent<string>,
    transaction: Y.Transaction,
  ) => void
  filterHandler: (
    events: Y.YEvent<Y.AbstractType<unknown>>[],
    transaction: Y.Transaction,
  ) => void
  rowOrderHandler: (
    event: Y.YArrayEvent<string>,
    transaction: Y.Transaction,
  ) => void
  sheet: LocalCollaborativeSheet
}

interface FilterMutationTarget {
  subUnitId: string
  unitId: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toMutationTarget(value: unknown): FilterMutationTarget | undefined {
  return isRecord(value) &&
    typeof value.unitId === 'string' &&
    typeof value.subUnitId === 'string'
    ? { unitId: value.unitId, subUnitId: value.subUnitId }
    : undefined
}

function isRangeEqual(left: IRange, right: IRange): boolean {
  return (
    left.startRow === right.startRow &&
    left.endRow === right.endRow &&
    left.startColumn === right.startColumn &&
    left.endColumn === right.endColumn
  )
}

function toCollaborativeCriteria(
  criteria: IFilterColumn,
): CollaborativeSpreadsheetFilterColumn {
  return structuredClone({
    ...(criteria.filters ? { filters: criteria.filters } : {}),
    ...(criteria.colorFilters ? { colorFilters: criteria.colorFilters } : {}),
    ...(criteria.customFilters
      ? { customFilters: criteria.customFilters }
      : {}),
  })
}

function toStringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
    ? [...value]
    : undefined
}

function sanitizeCollaborativeCriteria(
  value: unknown,
): CollaborativeSpreadsheetFilterColumn | undefined {
  if (!isRecord(value)) {
    return undefined
  }

  const criteria: CollaborativeSpreadsheetFilterColumn = {}

  if (value.filters !== undefined) {
    if (!isRecord(value.filters)) {
      return undefined
    }

    const filters = toStringArray(value.filters.filters)
    if (value.filters.filters !== undefined && !filters) {
      return undefined
    }
    if (value.filters.blank !== undefined && value.filters.blank !== true) {
      return undefined
    }
    criteria.filters = {
      ...(value.filters.blank === true ? { blank: true } : {}),
      ...(filters ? { filters } : {}),
    }
  }

  if (value.colorFilters !== undefined) {
    if (!isRecord(value.colorFilters)) {
      return undefined
    }

    const cellTextColors = toStringArray(value.colorFilters.cellTextColors)
    const cellFillColors = value.colorFilters.cellFillColors
    if (
      value.colorFilters.cellTextColors !== undefined &&
      !cellTextColors
    ) {
      return undefined
    }
    if (
      cellFillColors !== undefined &&
      (!Array.isArray(cellFillColors) ||
        !cellFillColors.every(
          (entry) => entry === null || typeof entry === 'string',
        ))
    ) {
      return undefined
    }
    criteria.colorFilters = {
      ...(cellFillColors
        ? { cellFillColors: [...cellFillColors] as Array<string | null> }
        : {}),
      ...(cellTextColors ? { cellTextColors } : {}),
    }
  }

  if (value.customFilters !== undefined) {
    if (
      !isRecord(value.customFilters) ||
      !Array.isArray(value.customFilters.customFilters) ||
      value.customFilters.customFilters.length < 1 ||
      value.customFilters.customFilters.length > 2 ||
      (value.customFilters.and !== undefined && value.customFilters.and !== 1)
    ) {
      return undefined
    }

    const customFilters = value.customFilters.customFilters.map((entry) => {
      if (
        !isRecord(entry) ||
        (typeof entry.val !== 'string' && typeof entry.val !== 'number') ||
        (entry.operator !== undefined &&
          (typeof entry.operator !== 'string' ||
            !CUSTOM_FILTER_OPERATORS.has(entry.operator)))
      ) {
        return undefined
      }

      return {
        val: entry.val,
        ...(typeof entry.operator === 'string'
          ? { operator: entry.operator }
          : {}),
      }
    })

    if (customFilters.some((entry) => entry === undefined)) {
      return undefined
    }

    criteria.customFilters = {
      ...(value.customFilters.and === 1 ? { and: 1 as const } : {}),
      customFilters: customFilters as Array<{
        val: string | number
        operator?: string
      }>,
    }
  }

  return criteria
}

function toUniverCriteria(
  column: number,
  value: unknown,
): IFilterColumn | undefined {
  const criteria = sanitizeCollaborativeCriteria(value)

  return criteria
    ? ({ colId: column, ...criteria } as IFilterColumn)
    : undefined
}

export interface UniverYjsFilterAdapterOptions {
  collaborativeWorkbook: LocalCollaborativeWorkbook
  remoteApplyGuard: UniverYjsRemoteApplyGuard
  univerAPI: FUniver
  workbookId: string
}

/** Synchronizes Univer filters while keeping personal mode entirely local. */
export class UniverYjsFilterAdapter {
  private readonly localOrigin = Symbol('univer-local-shared-filter')
  private readonly sheetObservers = new Map<string, SheetFilterObservers>()
  private readonly pendingRecalculations = new Set<string>()
  private readonly pendingPersists = new Map<string, FilterMutationTarget>()
  private readonly pendingStructureSyncs = new Set<string>()
  private readonly sheetsObserver: (
    event: Y.YMapEvent<Y.Map<unknown>>,
  ) => void
  private readonly commandExecutedListener: IDisposable
  private readonly filterSyncController: SheetsFilterSyncController
  private readonly syncModeSubscription: { unsubscribe(): void }
  private readonly undoRedoService: IUndoRedoService
  private readonly valueChangedListener: IDisposable
  private sharedModeEnabled: boolean
  private disposed = false

  constructor(private readonly options: UniverYjsFilterAdapterOptions) {
    const firstWorksheet = options.univerAPI
      .getWorkbook(options.workbookId)
      ?.getSheets()[0]

    if (!firstWorksheet) {
      throw new Error('Cannot initialize collaborative filters without a sheet.')
    }

    this.filterSyncController = firstWorksheet
      .getInject()
      .get(SheetsFilterSyncController)
    this.undoRedoService = firstWorksheet.getInject().get(IUndoRedoService)
    this.sharedModeEnabled = this.filterSyncController.enabled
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
      (event) => {
        if (
          this.sharedModeEnabled &&
          !this.options.remoteApplyGuard.isApplying &&
          event.options?.onlyLocal !== true &&
          event.options?.fromCollab !== true &&
          (event.id === SetSheetsFilterRangeMutation.id ||
            event.id === SetSheetsFilterCriteriaMutation.id ||
            event.id === RemoveSheetsFilterMutation.id)
        ) {
          this.schedulePersistUniverFilter(event.params as unknown)
        }
      },
    )
    this.valueChangedListener = options.univerAPI.addEvent(
      options.univerAPI.Event.SheetValueChanged,
      (event) => {
        for (const range of event.effectedRanges) {
          if (range.getUnitId() === options.workbookId) {
            this.scheduleRecalculation(range.getSheetId())
          }
        }
      },
    )
    this.syncModeSubscription = this.filterSyncController.enabled$.subscribe(
      (enabled) => {
        const changed = enabled !== this.sharedModeEnabled
        this.sharedModeEnabled = enabled

        if (!changed || this.disposed) {
          return
        }

        // The native undo stack must contain only one mode at a time. Shared
        // changes are undone by Y.UndoManager, while personal changes stay in
        // Univer's local undo stack.
        this.undoRedoService.clearUndoRedo(this.options.workbookId)

        if (enabled) {
          this.pendingPersists.clear()
          for (const [sheetId, observers] of this.sheetObservers) {
            this.applySharedFilter(sheetId, observers.sheet)
          }
        }
      },
    )
  }

  getTransactionOrigin(): unknown {
    return this.localOrigin
  }

  isSharedModeEnabled(): boolean {
    return this.sharedModeEnabled
  }

  dispose(): void {
    if (this.disposed) {
      return
    }

    this.disposed = true
    this.syncModeSubscription.unsubscribe()
    this.valueChangedListener.dispose()
    this.commandExecutedListener.dispose()
    this.options.collaborativeWorkbook.sheets.unobserve(this.sheetsObserver)

    for (const sheetId of [...this.sheetObservers.keys()]) {
      this.detachSheetObserver(sheetId)
    }
  }

  private schedulePersistUniverFilter(rawParams: unknown): void {
    const target = toMutationTarget(rawParams)

    if (!target || target.unitId !== this.options.workbookId) {
      return
    }

    this.pendingPersists.set(target.subUnitId, target)
    queueMicrotask(() => {
      const pendingTarget = this.pendingPersists.get(target.subUnitId)

      if (!pendingTarget || this.disposed) {
        return
      }

      this.pendingPersists.delete(target.subUnitId)
      this.persistUniverFilter(pendingTarget)
    })
  }

  private persistUniverFilter(target: FilterMutationTarget): void {

    const sheet = this.options.collaborativeWorkbook.getSheet(target.subUnitId)
    const worksheet = this.options.univerAPI
      .getWorkbook(target.unitId)
      ?.getSheetBySheetId(target.subUnitId)

    if (!sheet || !worksheet) {
      return
    }

    const filterModel = worksheet
      .getInject()
      .get(SheetsFilterService)
      .getFilterModel(target.unitId, target.subUnitId)

    this.options.collaborativeWorkbook.document.transact(() => {
      if (!filterModel) {
        sheet.clearSharedFilter()
        return
      }

      const filter = filterModel.serialize()
      sheet.setSharedFilterRange(filter.ref)
      const desiredColumnIds = new Set<string>()

      for (const criteria of filter.filterColumns ?? []) {
        const columnId = sheet.getColumnId(criteria.colId)

        if (!columnId) {
          continue
        }

        desiredColumnIds.add(columnId)
        sheet.setSharedFilterCriteria(
          criteria.colId,
          toCollaborativeCriteria(criteria),
        )
      }

      for (const columnId of [...sheet.sharedFilterCriteria.keys()]) {
        if (!desiredColumnIds.has(columnId)) {
          sheet.sharedFilterCriteria.delete(columnId)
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

    const filterHandler: SheetFilterObservers['filterHandler'] = (
      _events,
      transaction,
    ) => {
      if (
        this.sharedModeEnabled &&
        transaction.origin !== this.localOrigin
      ) {
        this.applySharedFilter(sheetId, sheet)
      }
    }
    const scheduleStructureSync = (_event: unknown, transaction: Y.Transaction) => {
      if (transaction.origin !== this.localOrigin) {
        this.scheduleStructureSync(sheetId, sheet)
      }
    }
    const rowOrderHandler: SheetFilterObservers['rowOrderHandler'] =
      scheduleStructureSync
    const columnOrderHandler: SheetFilterObservers['columnOrderHandler'] =
      scheduleStructureSync

    sheet.sharedFilter.observeDeep(filterHandler)
    sheet.rowOrder.observe(rowOrderHandler)
    sheet.columnOrder.observe(columnOrderHandler)
    this.sheetObservers.set(sheetId, {
      disposeMoves: sheet.observeDimensionMoves(transaction => scheduleStructureSync(undefined, transaction)),
      sheet,
      filterHandler,
      rowOrderHandler,
      columnOrderHandler,
    })
    this.applySharedFilter(sheetId, sheet)
  }

  private detachSheetObserver(sheetId: string): void {
    const observers = this.sheetObservers.get(sheetId)

    if (!observers) {
      return
    }

    observers.sheet.sharedFilter.unobserveDeep(observers.filterHandler)
    observers.disposeMoves()
    observers.sheet.rowOrder.unobserve(observers.rowOrderHandler)
    observers.sheet.columnOrder.unobserve(observers.columnOrderHandler)
    this.sheetObservers.delete(sheetId)
  }

  private scheduleStructureSync(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
  ): void {
    if (this.pendingStructureSyncs.has(sheetId)) {
      return
    }

    this.pendingStructureSyncs.add(sheetId)
    queueMicrotask(() => {
      this.pendingStructureSyncs.delete(sheetId)
      if (!this.disposed && this.sheetObservers.get(sheetId)?.sheet === sheet) {
        this.applySharedFilter(sheetId, sheet, true)
      }
    })
  }

  private scheduleRecalculation(sheetId: string): void {
    if (this.pendingRecalculations.has(sheetId)) {
      return
    }

    this.pendingRecalculations.add(sheetId)
    queueMicrotask(() => {
      this.pendingRecalculations.delete(sheetId)
      if (this.disposed) {
        return
      }

      const worksheet = this.options.univerAPI
        .getWorkbook(this.options.workbookId)
        ?.getSheetBySheetId(sheetId)

      const filterModel = worksheet
        ?.getInject()
        .get(SheetsFilterService)
        .getFilterModel(this.options.workbookId, sheetId)

      if (!worksheet || !filterModel) {
        return
      }

      this.options.remoteApplyGuard.run(() => {
        const injector = worksheet.getInject()
        const commandService = injector.get(ICommandService)
        const formulaTrigger = injector.get(FormulaCalculationTriggerService)
        recalculateFilterVisibility({
          getFilteredOutRows: () => filterModel.filteredOutRows,
          withoutFormulaTrigger: operation => formulaTrigger.runWithoutTriggering(operation),
          recalculate: () => commandService.syncExecuteCommand(
            ReCalcSheetsFilterMutation.id,
            { unitId: this.options.workbookId, subUnitId: sheetId },
            { onlyLocal: true, fromCollab: true },
          ),
          onVisibilityChanged: () => {
            const { startRow, endRow } = filterModel.getRange()
            // Match Univer's filter dirty range, but only when visibility
            // changed. Manual criteria/range mutations keep their native path.
            commandService.syncExecuteCommand(
              SetTriggerFormulaCalculationStartMutation.id,
              {
                dirtyRanges: [{
                  unitId: this.options.workbookId,
                  sheetId,
                  range: { startRow, endRow, startColumn: 0, endColumn: worksheet.getMaxColumns() - 1 },
                }],
                clearDependencyTreeCache: { [this.options.workbookId]: { [sheetId]: '1' } },
              },
              { onlyLocal: true },
            )
          },
        })
      })
    })
  }

  private applySharedFilter(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
    normalizeInvalidAnchors = false,
  ): void {
    if (this.disposed) {
      return
    }

    const rangeData = sheet.getSharedFilterRangeData()
    const range = sheet.getSharedFilterRange()

    if (rangeData && !range && normalizeInvalidAnchors) {
      this.options.collaborativeWorkbook.document.transact(() => {
        sheet.clearSharedFilter()
      }, this.localOrigin)
    }

    if (!this.sharedModeEnabled) {
      return
    }

    const workbook = this.options.univerAPI.getWorkbook(this.options.workbookId)
    const worksheet = workbook?.getSheetBySheetId(sheetId)

    if (!worksheet) {
      return
    }

    const commandService = worksheet.getInject().get(ICommandService)
    const filterService = worksheet.getInject().get(SheetsFilterService)

    this.options.remoteApplyGuard.run(() => {
      let filterModel = filterService.getFilterModel(
        this.options.workbookId,
        sheetId,
      )

      if (!range) {
        if (filterModel) {
          commandService.syncExecuteCommand(
            RemoveSheetsFilterMutation.id,
            { unitId: this.options.workbookId, subUnitId: sheetId },
            { onlyLocal: true, fromCollab: true },
          )
        }
        return
      }

      if (!filterModel || !isRangeEqual(filterModel.getRange(), range)) {
        commandService.syncExecuteCommand(
          SetSheetsFilterRangeMutation.id,
          { unitId: this.options.workbookId, subUnitId: sheetId, range },
          { onlyLocal: true, fromCollab: true },
        )
        filterModel = filterService.getFilterModel(
          this.options.workbookId,
          sheetId,
        )
      }

      if (!filterModel) {
        return
      }

      const desiredCriteria = new Map<number, IFilterColumn>()

      for (const [columnId, storedCriteria] of sheet.sharedFilterCriteria) {
        const column = sheet.getColumnIndex(columnId)
        const criteria =
          column === undefined
            ? undefined
            : toUniverCriteria(column, storedCriteria)

        if (
          column !== undefined &&
          column >= range.startColumn &&
          column <= range.endColumn &&
          criteria
        ) {
          desiredCriteria.set(column, criteria)
        }
      }

      for (const [column] of filterModel.getAllFilterColumns()) {
        if (!desiredCriteria.has(column)) {
          commandService.syncExecuteCommand(
            SetSheetsFilterCriteriaMutation.id,
            {
              unitId: this.options.workbookId,
              subUnitId: sheetId,
              col: column,
              criteria: null,
              reCalc: false,
            },
            { onlyLocal: true, fromCollab: true },
          )
        }
      }

      for (const [column, criteria] of desiredCriteria) {
        commandService.syncExecuteCommand(
          SetSheetsFilterCriteriaMutation.id,
          {
            unitId: this.options.workbookId,
            subUnitId: sheetId,
            col: column,
            criteria,
            reCalc: false,
          },
          { onlyLocal: true, fromCollab: true },
        )
      }

      commandService.syncExecuteCommand(
        ReCalcSheetsFilterMutation.id,
        { unitId: this.options.workbookId, subUnitId: sheetId },
        { onlyLocal: true, fromCollab: true },
      )
    })
  }
}

export function createUniverYjsFilterAdapter(
  options: UniverYjsFilterAdapterOptions,
): UniverYjsFilterAdapter {
  return new UniverYjsFilterAdapter(options)
}
