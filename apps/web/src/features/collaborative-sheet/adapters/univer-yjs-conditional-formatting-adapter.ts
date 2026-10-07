import type { IRange } from '@univerjs/core'
import { ICommandService } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import {
  AddConditionalRuleMutation,
  ConditionalFormattingRuleModel,
  DeleteConditionalRuleMutation,
  SetConditionalRuleMutation,
  type IConditionalFormattingRuleConfig,
  type IConditionFormattingRule,
} from '@univerjs/sheets-conditional-formatting'
import type * as Y from 'yjs'

import {
  isSpreadsheetConditionalFormattingRuleType,
  type CollaborativeSpreadsheetConditionalFormattingRule,
  type SpreadsheetConditionalFormattingValue,
} from '@weaveoffice/shared'
import type {
  LocalCollaborativeSheet,
  LocalCollaborativeWorkbook,
} from '../collaboration'
import type { UniverYjsRemoteApplyGuard } from './univer-yjs-remote-apply-guard'

interface SheetConditionalFormattingObservers {
  disposeMoves: () => void
  columnOrderHandler: (event: Y.YArrayEvent<string>, transaction: Y.Transaction) => void
  rulesHandler: (
    event: Y.YMapEvent<CollaborativeSpreadsheetConditionalFormattingRule>,
    transaction: Y.Transaction,
  ) => void
  rowOrderHandler: (event: Y.YArrayEvent<string>, transaction: Y.Transaction) => void
  sheet: LocalCollaborativeSheet
}

type CoordinateRule = Omit<
  CollaborativeSpreadsheetConditionalFormattingRule,
  'ranges'
> & { ranges: IRange[] }

function normalizeSerializableValue(
  value: unknown,
): SpreadsheetConditionalFormattingValue | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeSerializableValue(item) ?? null)
  }
  if (typeof value !== 'object') return undefined

  const normalized: Record<string, SpreadsheetConditionalFormattingValue> = {}
  for (const key of Object.keys(value).sort()) {
    const item = normalizeSerializableValue(
      (value as Record<string, unknown>)[key],
    )
    if (item !== undefined) normalized[key] = item
  }
  return normalized
}

function sanitizeNativeRule(
  rule: IConditionFormattingRule,
  priority: number,
): CoordinateRule | undefined {
  if (
    typeof rule.cfId !== 'string' ||
    !rule.cfId ||
    !Array.isArray(rule.ranges) ||
    !Number.isSafeInteger(priority) ||
    priority < 0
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

  const config = normalizeSerializableValue(rule.rule)
  if (
    !config ||
    typeof config !== 'object' ||
    Array.isArray(config) ||
    !isSpreadsheetConditionalFormattingRuleType(config.type)
  ) {
    return undefined
  }

  return {
    cfId: rule.cfId,
    priority,
    ranges: structuredClone(ranges),
    rule: config as CoordinateRule['rule'],
    stopIfTrue: rule.stopIfTrue === true,
  }
}

function stableSerialize(value: unknown): string {
  return JSON.stringify(normalizeSerializableValue(value))
}

function toNativeRule(rule: CoordinateRule): IConditionFormattingRule {
  return {
    cfId: rule.cfId,
    ranges: structuredClone(rule.ranges),
    rule: structuredClone(
      rule.rule,
    ) as unknown as IConditionalFormattingRuleConfig,
    stopIfTrue: rule.stopIfTrue,
  }
}

export interface UniverYjsConditionalFormattingAdapterOptions {
  collaborativeWorkbook: LocalCollaborativeWorkbook
  remoteApplyGuard: UniverYjsRemoteApplyGuard
  univerAPI: FUniver
  workbookId: string
}

/** Synchronizes Univer-native conditional-formatting rules through stable Yjs ranges. */
export class UniverYjsConditionalFormattingAdapter {
  private readonly localOrigin = Symbol('univer-local-conditional-formatting')
  private readonly model: ConditionalFormattingRuleModel
  private readonly modelSubscription: { unsubscribe(): void }
  private readonly sheetObservers = new Map<
    string,
    SheetConditionalFormattingObservers
  >()
  private readonly pendingReconciliations = new Set<string>()
  private readonly sheetsObserver: (event: Y.YMapEvent<Y.Map<unknown>>) => void
  private disposed = false

  constructor(
    private readonly options: UniverYjsConditionalFormattingAdapterOptions,
  ) {
    const worksheet = options.univerAPI.getWorkbook(options.workbookId)?.getSheets()[0]
    if (!worksheet) {
      throw new Error(
        'Cannot initialize collaborative conditional formatting without a sheet.',
      )
    }
    this.model = worksheet.getInject().get(ConditionalFormattingRuleModel)
    this.sheetsObserver = (event) => {
      for (const sheetId of event.keysChanged) this.refreshSheetObserver(sheetId)
    }
    for (const sheetId of options.collaborativeWorkbook.sheets.keys()) {
      this.refreshSheetObserver(sheetId)
    }
    options.collaborativeWorkbook.sheets.observe(this.sheetsObserver)
    this.modelSubscription = this.model.$ruleChange.subscribe((change) => {
      if (
        this.disposed ||
        change.unitId !== this.options.workbookId ||
        this.options.remoteApplyGuard.isApplying
      ) {
        return
      }
      this.persistNativeRules(change.subUnitId)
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

  private persistNativeRules(sheetId: string): void {
    const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)
    if (!sheet) return
    const nativeRules = this.model.getSubunitRules(this.options.workbookId, sheetId) ?? []
    const rules = nativeRules.flatMap((rule, priority) => {
      const sanitized = sanitizeNativeRule(rule, priority)
      return sanitized ? [sanitized] : []
    })
    const current = new Map(
      sheet.getConditionalFormattingRules().map((rule) => [rule.cfId, rule]),
    )
    const nextIds = new Set(rules.map((rule) => rule.cfId))

    this.options.collaborativeWorkbook.document.transact(() => {
      for (const ruleId of sheet.conditionalFormats.keys()) {
        if (!nextIds.has(ruleId)) sheet.deleteConditionalFormattingRule(ruleId)
      }
      for (const rule of rules) {
        if (stableSerialize(current.get(rule.cfId)) !== stableSerialize(rule)) {
          sheet.setConditionalFormattingRule(rule)
        }
      }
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
    const rulesHandler: SheetConditionalFormattingObservers['rulesHandler'] = schedule
    const rowOrderHandler: SheetConditionalFormattingObservers['rowOrderHandler'] = schedule
    const columnOrderHandler: SheetConditionalFormattingObservers['columnOrderHandler'] = schedule
    sheet.conditionalFormats.observe(rulesHandler)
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
    observers.sheet.conditionalFormats.unobserve(observers.rulesHandler)
    observers.disposeMoves()
    observers.sheet.rowOrder.unobserve(observers.rowOrderHandler)
    observers.sheet.columnOrder.unobserve(observers.columnOrderHandler)
    this.sheetObservers.delete(sheetId)
  }

  private scheduleReconciliation(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
  ): void {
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
    const desired = sheet.getConditionalFormattingRules()
    const current = (this.model.getSubunitRules(this.options.workbookId, sheetId) ?? [])
      .flatMap((rule, priority) => {
        const sanitized = sanitizeNativeRule(rule, priority)
        return sanitized ? [sanitized] : []
      })
    if (stableSerialize(current) === stableSerialize(desired)) return

    const commandService = worksheet.getInject().get(ICommandService)
    this.options.remoteApplyGuard.run(() => {
      // Native setRule preserves priority. Only use it when identity/order are
      // unchanged; add/remove/reorder still use the established rebuild path.
      if (current.length === desired.length && current.every((rule, index) => rule.cfId === desired[index]?.cfId)) {
        desired.forEach((rule, index) => {
          if (stableSerialize(rule) === stableSerialize(current[index])) return
          commandService.syncExecuteCommand(
            SetConditionalRuleMutation.id,
            {
              unitId: this.options.workbookId,
              subUnitId: sheetId,
              cfId: rule.cfId,
              rule: toNativeRule(rule),
            },
            { onlyLocal: true, fromCollab: true },
          )
        })
        return
      }
      for (const rule of [...current].reverse()) {
        commandService.syncExecuteCommand(
          DeleteConditionalRuleMutation.id,
          {
            unitId: this.options.workbookId,
            subUnitId: sheetId,
            cfId: rule.cfId,
          },
          { onlyLocal: true, fromCollab: true },
        )
      }
      // Univer inserts a new rule at the front, so reverse insertion restores
      // the shared priority order without creating a second ordering protocol.
      for (const rule of [...desired].reverse()) {
        commandService.syncExecuteCommand(
          AddConditionalRuleMutation.id,
          {
            unitId: this.options.workbookId,
            subUnitId: sheetId,
            rule: toNativeRule(rule),
          },
          { onlyLocal: true, fromCollab: true },
        )
      }
    })
  }
}

export function createUniverYjsConditionalFormattingAdapter(
  options: UniverYjsConditionalFormattingAdapterOptions,
): UniverYjsConditionalFormattingAdapter {
  return new UniverYjsConditionalFormattingAdapter(options)
}
