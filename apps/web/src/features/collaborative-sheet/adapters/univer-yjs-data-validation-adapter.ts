import type { IDataValidationRule, IRange } from '@univerjs/core'
import { ICommandService } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import {
  AddDataValidationMutation,
  DataValidationModel,
  RemoveDataValidationMutation,
  UpdateDataValidationMutation,
  UpdateRuleType,
  type IRuleChange,
} from '@univerjs/data-validation'
import type * as Y from 'yjs'

import {
  isSpreadsheetDataValidationType,
  type CollaborativeSpreadsheetDataValidationRule,
} from '@weaveoffice/shared'
import type {
  LocalCollaborativeSheet,
  LocalCollaborativeWorkbook,
} from '../collaboration'
import type { UniverYjsRemoteApplyGuard } from './univer-yjs-remote-apply-guard'

interface SheetDataValidationObservers {
  disposeMoves: () => void
  columnOrderHandler: (event: Y.YArrayEvent<string>, transaction: Y.Transaction) => void
  rulesHandler: (
    event: Y.YMapEvent<CollaborativeSpreadsheetDataValidationRule>,
    transaction: Y.Transaction,
  ) => void
  rowOrderHandler: (event: Y.YArrayEvent<string>, transaction: Y.Transaction) => void
  sheet: LocalCollaborativeSheet
}

type CoordinateRule = Omit<
  CollaborativeSpreadsheetDataValidationRule,
  'ranges'
> & { ranges: IRange[] }

const VALID_OPERATORS = new Set([
  'between',
  'equal',
  'greaterThan',
  'greaterThanOrEqual',
  'lessThan',
  'lessThanOrEqual',
  'notBetween',
  'notEqual',
])

function sanitizeRule(rule: IDataValidationRule): CoordinateRule | undefined {
  if (
    typeof rule.uid !== 'string' ||
    !rule.uid ||
    !isSpreadsheetDataValidationType(rule.type) ||
    !Array.isArray(rule.ranges)
  ) {
    return undefined
  }

  const ranges = rule.ranges.filter(
    (range): range is IRange =>
      typeof range === 'object' &&
      range !== null &&
      Number.isSafeInteger(range.startRow) &&
      Number.isSafeInteger(range.endRow) &&
      Number.isSafeInteger(range.startColumn) &&
      Number.isSafeInteger(range.endColumn) &&
      range.startRow >= 0 &&
      range.endRow >= range.startRow &&
      range.startColumn >= 0 &&
      range.endColumn >= range.startColumn,
  )
  if (ranges.length === 0) return undefined

  return structuredClone({
    uid: rule.uid,
    type: rule.type,
    ranges,
    ...(typeof rule.allowBlank === 'boolean' ? { allowBlank: rule.allowBlank } : {}),
    ...(typeof rule.formula1 === 'string' ? { formula1: rule.formula1 } : {}),
    ...(typeof rule.formula2 === 'string' ? { formula2: rule.formula2 } : {}),
    ...(typeof rule.operator === 'string' && VALID_OPERATORS.has(rule.operator)
      ? { operator: rule.operator as CoordinateRule['operator'] }
      : {}),
    ...(typeof rule.showDropDown === 'boolean'
      ? { showDropDown: rule.showDropDown }
      : {}),
    ...(typeof rule.showErrorMessage === 'boolean'
      ? { showErrorMessage: rule.showErrorMessage }
      : {}),
    ...(typeof rule.error === 'string' ? { error: rule.error } : {}),
    ...(rule.errorStyle === 0 || rule.errorStyle === 1 || rule.errorStyle === 2
      ? { errorStyle: rule.errorStyle }
      : {}),
    ...(typeof rule.errorTitle === 'string' ? { errorTitle: rule.errorTitle } : {}),
    ...(typeof rule.showInputMessage === 'boolean'
      ? { showInputMessage: rule.showInputMessage }
      : {}),
    ...(typeof rule.prompt === 'string' ? { prompt: rule.prompt } : {}),
    ...(typeof rule.promptTitle === 'string'
      ? { promptTitle: rule.promptTitle }
      : {}),
    ...(rule.renderMode === 0 || rule.renderMode === 1 || rule.renderMode === 2
      ? { renderMode: rule.renderMode }
      : {}),
    ...(rule.bizInfo && typeof rule.bizInfo.showTime === 'boolean'
      ? { bizInfo: { showTime: rule.bizInfo.showTime } }
      : {}),
  })
}

function sameRule(left: IDataValidationRule, right: CoordinateRule): boolean {
  const normalized = sanitizeRule(left)
  const normalizedRight = sanitizeRule(right as IDataValidationRule)
  return normalized !== undefined &&
    normalizedRight !== undefined &&
    JSON.stringify(normalized) === JSON.stringify(normalizedRight)
}

export interface UniverYjsDataValidationAdapterOptions {
  collaborativeWorkbook: LocalCollaborativeWorkbook
  remoteApplyGuard: UniverYjsRemoteApplyGuard
  univerAPI: FUniver
  workbookId: string
}

/** Synchronizes Univer's native data-validation rules through stable Yjs ranges. */
export class UniverYjsDataValidationAdapter {
  private readonly localOrigin = Symbol('univer-local-data-validation')
  private readonly model: DataValidationModel
  private readonly modelSubscription: { unsubscribe(): void }
  private readonly sheetObservers = new Map<string, SheetDataValidationObservers>()
  private readonly pendingReconciliations = new Set<string>()
  private readonly sheetsObserver: (event: Y.YMapEvent<Y.Map<unknown>>) => void
  private disposed = false

  constructor(private readonly options: UniverYjsDataValidationAdapterOptions) {
    const worksheet = options.univerAPI.getWorkbook(options.workbookId)?.getSheets()[0]
    if (!worksheet) {
      throw new Error('Cannot initialize collaborative data validation without a sheet.')
    }
    this.model = worksheet.getInject().get(DataValidationModel)
    this.sheetsObserver = (event) => {
      for (const sheetId of event.keysChanged) this.refreshSheetObserver(sheetId)
    }
    for (const sheetId of options.collaborativeWorkbook.sheets.keys()) {
      this.refreshSheetObserver(sheetId)
    }
    options.collaborativeWorkbook.sheets.observe(this.sheetsObserver)
    this.modelSubscription = this.model.ruleChange$.subscribe((change) => {
      this.persistNativeChange(change)
    })
  }

  getTransactionOrigin(): unknown {
    return this.localOrigin
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.modelSubscription.unsubscribe()
    this.options.collaborativeWorkbook.sheets.unobserve(this.sheetsObserver)
    for (const sheetId of [...this.sheetObservers.keys()]) {
      this.detachSheetObserver(sheetId)
    }
  }

  private persistNativeChange(change: IRuleChange): void {
    if (
      this.disposed ||
      change.unitId !== this.options.workbookId ||
      this.options.remoteApplyGuard.isApplying
    ) {
      return
    }
    const sheet = this.options.collaborativeWorkbook.getSheet(change.subUnitId)
    if (!sheet) return
    this.options.collaborativeWorkbook.document.transact(() => {
      if (change.type === 'remove') {
        sheet.deleteDataValidationRule(change.rule.uid)
        return
      }
      const rule = sanitizeRule(change.rule)
      if (rule) sheet.setDataValidationRule(rule)
    }, this.localOrigin)
  }

  private refreshSheetObserver(sheetId: string): void {
    this.detachSheetObserver(sheetId)
    const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)
    if (!sheet) return
    const schedule = (_event: unknown, transaction: Y.Transaction) => {
      if (transaction.origin !== this.localOrigin) {
        this.scheduleReconciliation(sheetId, sheet)
      }
    }
    const rulesHandler: SheetDataValidationObservers['rulesHandler'] = schedule
    const rowOrderHandler: SheetDataValidationObservers['rowOrderHandler'] = schedule
    const columnOrderHandler: SheetDataValidationObservers['columnOrderHandler'] = schedule
    sheet.dataValidations.observe(rulesHandler)
    sheet.rowOrder.observe(rowOrderHandler)
    sheet.columnOrder.observe(columnOrderHandler)
    this.sheetObservers.set(sheetId, {
      disposeMoves: sheet.observeDimensionMoves(transaction => schedule(undefined, transaction)),
      sheet,
      rulesHandler,
      rowOrderHandler,
      columnOrderHandler,
    })
    this.reconcileSheet(sheetId, sheet)
  }

  private detachSheetObserver(sheetId: string): void {
    const observers = this.sheetObservers.get(sheetId)
    if (!observers) return
    observers.sheet.dataValidations.unobserve(observers.rulesHandler)
    observers.disposeMoves()
    observers.sheet.rowOrder.unobserve(observers.rowOrderHandler)
    observers.sheet.columnOrder.unobserve(observers.columnOrderHandler)
    this.sheetObservers.delete(sheetId)
  }

  private scheduleReconciliation(sheetId: string, sheet: LocalCollaborativeSheet): void {
    if (this.pendingReconciliations.has(sheetId)) return
    this.pendingReconciliations.add(sheetId)
    queueMicrotask(() => {
      this.pendingReconciliations.delete(sheetId)
      if (!this.disposed && this.sheetObservers.get(sheetId)?.sheet === sheet) {
        this.reconcileSheet(sheetId, sheet)
      }
    })
  }

  private reconcileSheet(sheetId: string, sheet: LocalCollaborativeSheet): void {
    if (this.disposed) return
    const worksheet = this.options.univerAPI
      .getWorkbook(this.options.workbookId)
      ?.getSheetBySheetId(sheetId)
    if (!worksheet) return
    const commandService = worksheet.getInject().get(ICommandService)
    const desired = new Map(sheet.getDataValidationRules().map((rule) => [rule.uid, rule]))
    const current = new Map(
      this.model
        .getRules(this.options.workbookId, sheetId)
        .map((rule) => [rule.uid, rule]),
    )

    this.options.remoteApplyGuard.run(() => {
      for (const ruleId of current.keys()) {
        if (!desired.has(ruleId)) {
          commandService.syncExecuteCommand(RemoveDataValidationMutation.id, {
            unitId: this.options.workbookId,
            subUnitId: sheetId,
            ruleId,
            source: 'patched',
          })
        }
      }
      for (const rule of desired.values()) {
        const existing = current.get(rule.uid)
        if (!existing) {
          commandService.syncExecuteCommand(AddDataValidationMutation.id, {
            unitId: this.options.workbookId,
            subUnitId: sheetId,
            rule: rule as IDataValidationRule,
            source: 'patched',
          })
        } else if (!sameRule(existing, rule)) {
          const { uid: _uid, ...payload } = rule
          commandService.syncExecuteCommand(UpdateDataValidationMutation.id, {
            unitId: this.options.workbookId,
            subUnitId: sheetId,
            ruleId: rule.uid,
            payload: { type: UpdateRuleType.ALL, payload },
            source: 'patched',
          })
        }
      }
    })
  }
}

export function createUniverYjsDataValidationAdapter(
  options: UniverYjsDataValidationAdapterOptions,
): UniverYjsDataValidationAdapter {
  return new UniverYjsDataValidationAdapter(options)
}
