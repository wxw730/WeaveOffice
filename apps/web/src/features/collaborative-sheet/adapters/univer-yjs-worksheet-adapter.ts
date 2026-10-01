import {
  ICommandService,
  mergeWorksheetSnapshotWithDefault,
  type ICellData,
  type IDisposable,
  type IStyleData,
  type IWorksheetData,
  type Nullable,
} from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import {
  InsertSheetMutation,
  RemoveSheetMutation,
  SetWorksheetNameMutation,
  SetWorksheetOrderMutation,
  SetWorksheetHideMutation,
  SetTabColorMutation,
  type IInsertSheetMutationParams,
  type IRemoveSheetMutationParams,
  type ISetWorksheetNameMutationParams,
} from '@univerjs/sheets'
import type { ISetWorksheetOrderMutationParams } from '@univerjs/sheets'
import type * as Y from 'yjs'

import {
  toCollaborativeCellData,
  type LocalCollaborativeWorkbook,
} from '../collaboration'
import { REMOTE_WORKSHEET_INSERT_EXECUTION_OPTIONS } from './worksheet-collaboration-policy'

interface SheetMetaObserver {
  meta: Y.Map<unknown>
  handler: (
    event: Y.YMapEvent<unknown>,
    transaction: Y.Transaction,
  ) => void
}

interface SheetConfigObserver {
  config: Y.Map<unknown>
  handler: (event: Y.YMapEvent<unknown>, transaction: Y.Transaction) => void
}

type StyleResolver = (styleId: string) => Nullable<IStyleData>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSafeIndex(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0
}

function isInsertSheetMutationParams(
  value: unknown,
): value is IInsertSheetMutationParams {
  return (
    isRecord(value) &&
    typeof value.unitId === 'string' &&
    isSafeIndex(value.index) &&
    isRecord(value.sheet) &&
    typeof value.sheet.id === 'string'
  )
}

function isRemoveSheetMutationParams(
  value: unknown,
): value is IRemoveSheetMutationParams {
  return (
    isRecord(value) &&
    typeof value.unitId === 'string' &&
    typeof value.subUnitId === 'string'
  )
}

function isSetWorksheetNameMutationParams(
  value: unknown,
): value is ISetWorksheetNameMutationParams {
  return (
    isRecord(value) &&
    typeof value.unitId === 'string' &&
    typeof value.subUnitId === 'string' &&
    typeof value.name === 'string'
  )
}

function isSetWorksheetOrderMutationParams(
  value: unknown,
): value is ISetWorksheetOrderMutationParams {
  return (
    isRecord(value) &&
    typeof value.unitId === 'string' &&
    typeof value.subUnitId === 'string' &&
    isSafeIndex(value.fromOrder) &&
    isSafeIndex(value.toOrder)
  )
}

function resolveStyleReference(
  style: Nullable<IStyleData | string>,
  resolveStyle: StyleResolver,
): Nullable<IStyleData | string> {
  if (typeof style !== 'string') {
    return style === undefined ? undefined : structuredClone(style)
  }

  const resolvedStyle = resolveStyle(style)
  return resolvedStyle === undefined
    ? style
    : resolvedStyle === null
      ? null
      : structuredClone(resolvedStyle)
}

/** Converts workbook-local style IDs before a complete worksheet enters Yjs. */
function materializeWorksheetStyles(
  worksheetData: IWorksheetData,
  resolveStyle: StyleResolver,
): IWorksheetData {
  const snapshot = structuredClone(worksheetData)

  if (snapshot.defaultStyle !== undefined) {
    snapshot.defaultStyle = resolveStyleReference(
      snapshot.defaultStyle,
      resolveStyle,
    )
  }

  for (const rowCells of Object.values(snapshot.cellData)) {
    if (!rowCells) {
      continue
    }

    for (const columnKey of Object.keys(rowCells)) {
      const column = Number(columnKey)
      const cell = rowCells[column]

      if (!cell) {
        continue
      }

      const resolvedStyle =
        typeof cell.s === 'string' ? resolveStyle(cell.s) : undefined
      rowCells[column] = toCollaborativeCellData(
        cell,
        resolvedStyle ?? undefined,
      ) as ICellData
    }
  }

  for (const row of Object.values(snapshot.rowData)) {
    if (row?.s !== undefined) {
      row.s = resolveStyleReference(row.s, resolveStyle)
    }
  }

  for (const column of Object.values(snapshot.columnData)) {
    if (column?.s !== undefined) {
      column.s = resolveStyleReference(column.s, resolveStyle)
    }
  }

  return snapshot
}

export interface UniverYjsWorksheetAdapterOptions {
  collaborativeWorkbook: LocalCollaborativeWorkbook
  univerAPI: FUniver
  workbookId: string
}

/** Synchronizes worksheet creation, deletion, names, and tab order. */
export class UniverYjsWorksheetAdapter {
  private readonly localOrigin = Symbol('univer-local-worksheets')
  private readonly normalizeOrigin = Symbol('normalize-worksheet-order')
  private readonly sheetMetaObservers = new Map<string, SheetMetaObserver>()
  private readonly sheetConfigObservers = new Map<string, SheetConfigObserver>()
  private readonly commandService: ICommandService
  private readonly sheetsObserver: (
    event: Y.YMapEvent<Y.Map<unknown>>,
    transaction: Y.Transaction,
  ) => void
  private readonly sheetOrderObserver: (
    event: Y.YArrayEvent<string>,
    transaction: Y.Transaction,
  ) => void
  private readonly commandExecutedListener: IDisposable
  private applyingYjsChanges = 0
  private disposed = false

  constructor(private readonly options: UniverYjsWorksheetAdapterOptions) {
    const workbook = options.univerAPI.getWorkbook(options.workbookId)
    const worksheet = workbook?.getSheets()[0]

    if (!worksheet) {
      throw new Error('Cannot initialize worksheet collaboration without a sheet.')
    }

    this.commandService = worksheet.getInject().get(ICommandService)
    this.sheetsObserver = (event, transaction) => {
      for (const sheetId of event.keysChanged) {
        this.refreshSheetMetaObserver(sheetId)
      }

      if (this.shouldIgnoreYjsChange(transaction)) {
        return
      }

      this.applyYjsSheetChanges(event)
    }
    this.sheetOrderObserver = (_event, transaction) => {
      if (transaction.origin !== this.normalizeOrigin) {
        options.collaborativeWorkbook.document.transact(() => {
          options.collaborativeWorkbook.normalizeSheetOrder()
        }, this.normalizeOrigin)
      }

      if (!this.shouldIgnoreYjsChange(transaction)) {
        this.applyYjsSheetOrder()
      }
    }

    for (const sheetId of options.collaborativeWorkbook.sheets.keys()) {
      this.refreshSheetMetaObserver(sheetId)
    }

    options.collaborativeWorkbook.sheets.observe(this.sheetsObserver)
    options.collaborativeWorkbook.sheetOrder.observe(this.sheetOrderObserver)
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
    this.options.collaborativeWorkbook.sheetOrder.unobserve(
      this.sheetOrderObserver,
    )

    for (const sheetId of [...this.sheetMetaObservers.keys()]) {
      this.detachSheetMetaObserver(sheetId)
    }
  }

  private handleUniverCommand(commandId: string, rawParams: unknown): void {
    if (this.disposed || this.applyingYjsChanges > 0) {
      return
    }

    const collaborativeWorkbook = this.options.collaborativeWorkbook

    if (
      (commandId === SetWorksheetHideMutation.id || commandId === SetTabColorMutation.id) &&
      isRecord(rawParams) && rawParams.unitId === this.options.workbookId &&
      typeof rawParams.subUnitId === 'string'
    ) {
      const sheet = collaborativeWorkbook.getSheet(rawParams.subUnitId)
      const key = commandId === SetWorksheetHideMutation.id ? 'hidden' : 'tabColor'
      const value = key === 'hidden' ? rawParams.hidden : rawParams.color
      if (sheet && ((key === 'hidden' && [0, 1, 2].includes(Number(value))) ||
        (key === 'tabColor' && typeof value === 'string'))) {
        collaborativeWorkbook.document.transact(() => {
          sheet.config.set(key, value)
        }, this.localOrigin)
      }
      return
    }

    if (
      commandId === InsertSheetMutation.id &&
      isInsertSheetMutationParams(rawParams) &&
      rawParams.unitId === this.options.workbookId
    ) {
      const styles = this.options.univerAPI
        .getWorkbook(this.options.workbookId)
        ?.getWorkbook()
        .getStyles()
      const worksheetData = materializeWorksheetStyles(
        rawParams.sheet,
        (styleId) => styles?.get(styleId),
      )

      collaborativeWorkbook.document.transact(() => {
        collaborativeWorkbook.createSheet(
          rawParams.sheet.id,
          worksheetData,
          rawParams.index,
        )
      }, this.localOrigin)
      return
    }

    if (
      commandId === RemoveSheetMutation.id &&
      isRemoveSheetMutationParams(rawParams) &&
      rawParams.unitId === this.options.workbookId
    ) {
      collaborativeWorkbook.document.transact(() => {
        collaborativeWorkbook.removeSheet(rawParams.subUnitId)
      }, this.localOrigin)
      return
    }

    if (
      commandId === SetWorksheetNameMutation.id &&
      isSetWorksheetNameMutationParams(rawParams) &&
      rawParams.unitId === this.options.workbookId
    ) {
      collaborativeWorkbook.document.transact(() => {
        collaborativeWorkbook.renameSheet(rawParams.subUnitId, rawParams.name)
      }, this.localOrigin)
      return
    }

    if (
      commandId === SetWorksheetOrderMutation.id &&
      isSetWorksheetOrderMutationParams(rawParams) &&
      rawParams.unitId === this.options.workbookId
    ) {
      collaborativeWorkbook.document.transact(() => {
        collaborativeWorkbook.moveSheet(rawParams.subUnitId, rawParams.toOrder)
      }, this.localOrigin)
    }
  }

  private refreshSheetMetaObserver(sheetId: string): void {
    this.detachSheetMetaObserver(sheetId)
    const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)

    if (!sheet) {
      return
    }

    const handler = (
      event: Y.YMapEvent<unknown>,
      transaction: Y.Transaction,
    ): void => {
      if (
        !event.keysChanged.has('name') ||
        this.shouldIgnoreYjsChange(transaction)
      ) {
        return
      }

      const name = sheet.meta.get('name')
      if (typeof name === 'string') {
        this.applyYjsSheetName(sheetId, name)
      }
    }

    sheet.meta.observe(handler)
    this.sheetMetaObservers.set(sheetId, { meta: sheet.meta, handler })
    const configHandler: SheetConfigObserver['handler'] = (event, transaction) => {
      if (this.disposed) return
      // A late local hide can complete after the peer hide is merged. Apply the
      // deterministic visible-sheet fallback for both origins, without repair writes.
      if (event.keysChanged.has('hidden')) this.reconcileSheetVisibility()
      if (event.keysChanged.has('tabColor') && transaction.origin !== this.localOrigin) {
        this.applyYjsSheetConfig(sheetId, 'tabColor', sheet.config.get('tabColor') ?? '')
      }
    }
    sheet.config.observe(configHandler)
    this.sheetConfigObservers.set(sheetId, { config: sheet.config, handler: configHandler })
  }

  private detachSheetMetaObserver(sheetId: string): void {
    const observer = this.sheetMetaObservers.get(sheetId)

    if (!observer) {
      return
    }

    observer.meta.unobserve(observer.handler)
    this.sheetMetaObservers.delete(sheetId)
    const configObserver = this.sheetConfigObservers.get(sheetId)
    if (configObserver) {
      configObserver.config.unobserve(configObserver.handler)
      this.sheetConfigObservers.delete(sheetId)
    }
  }

  private applyYjsSheetConfig(sheetId: string, key: 'hidden' | 'tabColor', value: unknown): void {
    this.applyingYjsChanges += 1
    try {
      this.commandService.syncExecuteCommand(
        key === 'hidden' ? SetWorksheetHideMutation.id : SetTabColorMutation.id,
        { unitId: this.options.workbookId, subUnitId: sheetId,
          ...(key === 'hidden' ? { hidden: value } : { color: value }) },
        { onlyLocal: true, fromCollab: true },
      )
    } finally {
      this.applyingYjsChanges -= 1
    }
  }

  private reconcileSheetVisibility(): void {
    const workbook = this.options.univerAPI.getWorkbook(this.options.workbookId)
    if (!workbook) return
    const visibility = workbook.getSheets().map(worksheet => ({ worksheet,
      hidden: this.options.collaborativeWorkbook.getEffectiveSheetHidden(worksheet.getSheetId()) }))
      .sort((left, right) => Number(left.hidden !== 0) - Number(right.hidden !== 0))
    // Unhide the deterministic survivor first. Hiding the old visible sheet
    // first briefly leaves zero visible sheets and breaks native layout listeners.
    for (const { worksheet, hidden } of visibility) {
      if (worksheet.getSheet().getConfig().hidden !== hidden) {
        this.applyYjsSheetConfig(worksheet.getSheetId(), 'hidden', hidden)
      }
    }
    const active = workbook.getActiveSheet()
    if (active && this.options.collaborativeWorkbook.getEffectiveSheetHidden(active.getSheetId()) !== 0) {
      const visible = workbook.getSheets().find(sheet =>
        this.options.collaborativeWorkbook.getEffectiveSheetHidden(sheet.getSheetId()) === 0)
      if (visible) workbook.setActiveSheet(visible)
    }
  }

  private shouldIgnoreYjsChange(transaction: Y.Transaction): boolean {
    return this.disposed || transaction.origin === this.localOrigin
  }

  private applyYjsSheetChanges(
    event: Y.YMapEvent<Y.Map<unknown>>,
  ): void {
    const workbook = this.options.univerAPI.getWorkbook(this.options.workbookId)

    if (!workbook) {
      return
    }

    this.applyingYjsChanges += 1

    try {
      for (const sheetId of event.keysChanged) {
        const change = event.changes.keys.get(sheetId)

        if (change?.action === 'delete') {
          const worksheet = workbook.getSheetBySheetId(sheetId)
          if (worksheet) {
            this.commandService.syncExecuteCommand(
              RemoveSheetMutation.id,
              {
                unitId: this.options.workbookId,
                subUnitId: sheetId,
                subUnitName: worksheet.getSheetName(),
              } satisfies IRemoveSheetMutationParams,
              { onlyLocal: true },
            )
          }
          continue
        }

        if (!workbook.getSheetBySheetId(sheetId)) {
          const worksheetData =
            this.options.collaborativeWorkbook.toWorksheetData(sheetId, true)

          if (!worksheetData) {
            continue
          }

          const index = Math.max(
            this.options.collaborativeWorkbook.sheetOrder
              .toArray()
              .indexOf(sheetId),
            0,
          )
          this.commandService.syncExecuteCommand(
            InsertSheetMutation.id,
            {
              unitId: this.options.workbookId,
              index,
              sheet: mergeWorksheetSnapshotWithDefault(worksheetData),
            } satisfies IInsertSheetMutationParams,
            REMOTE_WORKSHEET_INSERT_EXECUTION_OPTIONS,
          )
        }
      }

      this.reconcileSheetOrder()
      this.reconcileSheetVisibility()
    } finally {
      this.applyingYjsChanges -= 1
    }
  }

  private applyYjsSheetName(sheetId: string, name: string): void {
    const worksheet = this.options.univerAPI
      .getWorkbook(this.options.workbookId)
      ?.getSheetBySheetId(sheetId)

    if (!worksheet || worksheet.getSheetName() === name) {
      return
    }

    this.applyingYjsChanges += 1
    try {
      this.commandService.syncExecuteCommand(
        SetWorksheetNameMutation.id,
        {
          unitId: this.options.workbookId,
          subUnitId: sheetId,
          name,
        } satisfies ISetWorksheetNameMutationParams,
        { onlyLocal: true },
      )
    } finally {
      this.applyingYjsChanges -= 1
    }
  }

  private applyYjsSheetOrder(): void {
    this.applyingYjsChanges += 1
    try {
      this.reconcileSheetOrder()
    } finally {
      this.applyingYjsChanges -= 1
    }
  }

  private reconcileSheetOrder(): void {
    const workbook = this.options.univerAPI.getWorkbook(this.options.workbookId)

    if (!workbook) {
      return
    }

    const desiredOrder = this.options.collaborativeWorkbook.sheetOrder
      .toArray()
      .filter((sheetId) => Boolean(workbook.getSheetBySheetId(sheetId)))

    for (let toOrder = 0; toOrder < desiredOrder.length; toOrder += 1) {
      const sheetId = desiredOrder[toOrder] as string
      const fromOrder = workbook
        .getSheets()
        .findIndex((worksheet) => worksheet.getSheetId() === sheetId)

      if (fromOrder < 0 || fromOrder === toOrder) {
        continue
      }

      this.commandService.syncExecuteCommand(
        SetWorksheetOrderMutation.id,
        {
          unitId: this.options.workbookId,
          subUnitId: sheetId,
          fromOrder,
          toOrder,
        } satisfies ISetWorksheetOrderMutationParams,
        { onlyLocal: true },
      )
    }
  }
}

export function createUniverYjsWorksheetAdapter(
  options: UniverYjsWorksheetAdapterOptions,
): UniverYjsWorksheetAdapter {
  return new UniverYjsWorksheetAdapter(options)
}
