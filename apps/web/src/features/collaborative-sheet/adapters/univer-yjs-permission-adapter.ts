import type { IDisposable, IRange } from '@univerjs/core'
import { UnitObject } from '@univerjs/protocol'
import {
  EditStateEnum,
  RangeProtectionRuleModel,
  type SheetPermissionInitController,
  type IRangeProtectionRule,
  type IWorksheetProtectionRule,
  ViewStateEnum,
  WorksheetProtectionRuleModel,
} from '@univerjs/sheets'
import type { Subscription } from 'rxjs'
import type * as Y from 'yjs'

import type {
  CollaborativeSpreadsheetPermissionRule,
  LocalCollaborativeSheet,
  LocalCollaborativeWorkbook,
} from '../collaboration'
import { WeaveOfficeSpreadsheetAuthzService } from './weaveoffice-spreadsheet-authz.service'

interface SheetPermissionObserver {
  disposeMoves: () => void
  handler: Parameters<Y.Map<Y.Map<unknown>>['observeDeep']>[0]
  permissionRules: Y.Map<Y.Map<unknown>>
}

export interface SpreadsheetPermissionRuleSnapshot {
  allowedUserIds: string[]
  description: string
  editUserIds: string[]
  nativeRuleId: string
  permissionId: string
  ranges: IRange[]
  sheetId: string
  unitType: 'range' | 'worksheet'
  viewMode: CollaborativeSpreadsheetPermissionRule['viewMode']
  viewUserIds: string[]
}

export interface UniverYjsPermissionAdapterOptions {
  authzService: WeaveOfficeSpreadsheetAuthzService
  collaborativeWorkbook: LocalCollaborativeWorkbook
  permissionInitController: Pick<
    SheetPermissionInitController,
    'refreshPermission'
  >
  rangeRuleModel: RangeProtectionRuleModel
  userId?: string
  workbookId: string
  worksheetRuleModel: WorksheetProtectionRuleModel
}

function rangeRuleEqual(
  left: IRangeProtectionRule,
  right: IRangeProtectionRule,
): boolean {
  return (
    left.permissionId === right.permissionId &&
    left.description === right.description &&
    left.editState === right.editState &&
    left.viewState === right.viewState &&
    JSON.stringify(left.ranges) === JSON.stringify(right.ranges)
  )
}

function worksheetRuleEqual(
  left: IWorksheetProtectionRule,
  right: IWorksheetProtectionRule,
): boolean {
  return (
    left.permissionId === right.permissionId &&
    left.description === right.description &&
    left.editState === right.editState &&
    left.viewState === right.viewState
  )
}

function toNativeViewState(
  viewMode: CollaborativeSpreadsheetPermissionRule['viewMode'],
): ViewStateEnum {
  return viewMode === 'allMembers'
    ? ViewStateEnum.OthersCanView
    : ViewStateEnum.NoOneElseCanView
}

function fromNativeViewState(
  viewState: ViewStateEnum,
): CollaborativeSpreadsheetPermissionRule['viewMode'] {
  return viewState === ViewStateEnum.OthersCanView
    ? 'allMembers'
    : 'ownerOnly'
}

/**
 * Mirrors Univer native protection rules into Yjs and back.
 * Univer still owns the panel, commands, highlighting and edit restrictions.
 */
export class UniverYjsPermissionAdapter implements IDisposable {
  private readonly localOrigin = Symbol('univer-native-permission')
  private readonly subscriptions: Subscription[] = []
  private readonly sheetObservers = new Map<string, SheetPermissionObserver>()
  private readonly sheetsObserver: (
    event: Y.YMapEvent<Y.Map<unknown>>,
    transaction: Y.Transaction,
  ) => void
  private readonly unsubscribeAuthz: () => void
  private applyingCollaborativeRules = false
  private reconcileScheduled = false
  private disposed = false

  constructor(private readonly options: UniverYjsPermissionAdapterOptions) {
    this.sheetsObserver = (event, transaction) => {
      for (const sheetId of event.keysChanged) this.refreshSheetObserver(sheetId)
      if (transaction.origin !== this.localOrigin) this.scheduleReconcile()
    }

    for (const sheetId of options.collaborativeWorkbook.sheets.keys()) {
      this.refreshSheetObserver(sheetId)
    }
    options.collaborativeWorkbook.sheets.observe(this.sheetsObserver)

    this.subscriptions.push(
      options.rangeRuleModel.ruleChange$.subscribe(({ oldRule, rule, type }) => {
        if (this.applyingCollaborativeRules) return
        if (type === 'delete') {
          this.deleteNativeRule(rule.subUnitId, rule.permissionId)
        } else {
          this.persistRangeRule(rule, oldRule)
        }
      }),
      options.worksheetRuleModel.ruleChange$.subscribe(
        ({ oldRule, rule, type }) => {
          if (this.applyingCollaborativeRules) return
          if (type === 'delete') {
            this.deleteNativeRule(rule.subUnitId, rule.permissionId)
          } else {
            this.persistWorksheetRule(rule, oldRule)
          }
        },
      ),
    )

    this.unsubscribeAuthz = options.authzService.subscribe((permissionId) => {
      if (!this.applyingCollaborativeRules) {
        this.persistAuthorizationChange(permissionId)
      }
    })
  }

  static create(
    options: UniverYjsPermissionAdapterOptions,
  ): UniverYjsPermissionAdapter {
    const adapter = new UniverYjsPermissionAdapter(options)
    adapter.reconcileAll()
    return adapter
  }

  getRules(): SpreadsheetPermissionRuleSnapshot[] {
    return this.options.collaborativeWorkbook.sheetOrder
      .toArray()
      .flatMap((sheetId) => {
        const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)
        if (!sheet) return []
        return sheet.getPermissionRules().map((rule) => ({
          allowedUserIds: rule.editSubjects.flatMap((subject) =>
            subject.type === 'user' ? [subject.id] : [],
          ),
          editUserIds: rule.editSubjects.flatMap((subject) =>
            subject.type === 'user' ? [subject.id] : [],
          ),
          description: rule.description,
          nativeRuleId: rule.nativeRuleId,
          permissionId: rule.permissionId,
          ranges: sheet.getPermissionRuleRanges(rule),
          sheetId,
          unitType: rule.unitType,
          viewMode: rule.viewMode,
          viewUserIds: rule.viewSubjects.flatMap((subject) =>
            subject.type === 'user' ? [subject.id] : [],
          ),
        }))
      })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.options.collaborativeWorkbook.sheets.unobserve(this.sheetsObserver)
    this.unsubscribeAuthz()
    for (const subscription of this.subscriptions) subscription.unsubscribe()
    for (const sheetId of [...this.sheetObservers.keys()]) {
      this.detachSheetObserver(sheetId)
    }
  }

  private persistRangeRule(
    rule: IRangeProtectionRule,
    oldRule?: IRangeProtectionRule,
  ): void {
    const sheet = this.options.collaborativeWorkbook.getSheet(rule.subUnitId)
    if (!sheet) return
    this.options.authzService.commitPermissionViewDraft(rule.permissionId)
    const authorization = this.options.authzService.getPermissionState(
      rule.permissionId,
    )
    this.options.collaborativeWorkbook.document.transact(() => {
      if (
        oldRule?.permissionId &&
        oldRule.permissionId !== rule.permissionId
      ) {
        sheet.deletePermissionRule(oldRule.permissionId)
      }
      const existing = sheet.getPermissionRule(rule.permissionId)
      sheet.setPermissionRule({
        createdBy: existing?.createdBy ?? this.options.userId ?? 'local-owner',
        description: rule.description ?? '',
        editSubjects:
          authorization?.editSubjects ?? existing?.editSubjects ?? [],
        editState: authorization?.editState ?? rule.editState,
        nativeRuleId: rule.id,
        permissionId: rule.permissionId,
        ranges: rule.ranges,
        strategies: authorization?.strategies ?? [],
        unitType: 'range',
        viewMode:
          authorization?.viewMode ?? fromNativeViewState(rule.viewState),
        viewSubjects:
          authorization?.viewSubjects ?? existing?.viewSubjects ?? [],
      })
    }, this.localOrigin)
    if (
      oldRule?.permissionId &&
      oldRule.permissionId !== rule.permissionId
    ) {
      this.options.authzService.deleteCollaborativeRule(oldRule.permissionId)
    }
  }

  private persistWorksheetRule(
    rule: IWorksheetProtectionRule,
    oldRule?: IWorksheetProtectionRule,
  ): void {
    const sheet = this.options.collaborativeWorkbook.getSheet(rule.subUnitId)
    if (!sheet) return
    this.options.authzService.commitPermissionViewDraft(rule.permissionId)
    const authorization = this.options.authzService.getPermissionState(
      rule.permissionId,
    )
    this.options.collaborativeWorkbook.document.transact(() => {
      if (
        oldRule?.permissionId &&
        oldRule.permissionId !== rule.permissionId
      ) {
        sheet.deletePermissionRule(oldRule.permissionId)
      }
      const existing = sheet.getPermissionRule(rule.permissionId)
      sheet.setPermissionRule({
        createdBy: existing?.createdBy ?? this.options.userId ?? 'local-owner',
        description: rule.description ?? '',
        editSubjects:
          authorization?.editSubjects ?? existing?.editSubjects ?? [],
        editState: authorization?.editState ?? rule.editState,
        nativeRuleId: `worksheet:${rule.subUnitId}`,
        permissionId: rule.permissionId,
        ranges: [],
        strategies: authorization?.strategies ?? [],
        unitType: 'worksheet',
        viewMode:
          authorization?.viewMode ?? fromNativeViewState(rule.viewState),
        viewSubjects:
          authorization?.viewSubjects ?? existing?.viewSubjects ?? [],
      })
    }, this.localOrigin)
    if (
      oldRule?.permissionId &&
      oldRule.permissionId !== rule.permissionId
    ) {
      this.options.authzService.deleteCollaborativeRule(oldRule.permissionId)
    }
  }

  private persistAuthorizationChange(permissionId: string): void {
    const state = this.options.authzService.getPermissionState(permissionId)
    if (!state) return
    for (const sheetId of this.options.collaborativeWorkbook.sheetOrder) {
      const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)
      const existing = sheet?.getPermissionRule(permissionId)
      if (!sheet || !existing) continue
      this.options.collaborativeWorkbook.document.transact(() => {
        sheet.setPermissionRule({
          ...existing,
          editSubjects: state.editSubjects,
          ranges: sheet.getPermissionRuleRanges(existing),
          strategies: state.strategies,
          editState: state.editState,
          viewMode: state.viewMode,
          viewSubjects: state.viewSubjects,
        })
      }, this.localOrigin)
      if (existing.unitType === 'range') {
        this.options.rangeRuleModel.ruleRefresh(permissionId)
      } else {
        this.options.worksheetRuleModel.ruleRefresh(permissionId)
      }
      this.options.permissionInitController.refreshPermission(
        this.options.workbookId,
        permissionId,
      )
      return
    }
  }

  private deleteNativeRule(sheetId: string, permissionId: string): void {
    const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)
    if (!sheet) return
    this.options.collaborativeWorkbook.document.transact(() => {
      sheet.deletePermissionRule(permissionId)
    }, this.localOrigin)
    this.options.authzService.deleteCollaborativeRule(permissionId)
  }

  private refreshSheetObserver(sheetId: string): void {
    this.detachSheetObserver(sheetId)
    const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)
    if (!sheet) return
    const handler: SheetPermissionObserver['handler'] = (_events, transaction) => {
      if (transaction.origin !== this.localOrigin) this.scheduleReconcile()
    }
    sheet.permissionRules.observeDeep(handler)
    this.sheetObservers.set(sheetId, {
      disposeMoves: sheet.observeDimensionMoves(() => this.scheduleReconcile()),
      handler,
      permissionRules: sheet.permissionRules,
    })
  }

  private detachSheetObserver(sheetId: string): void {
    const observer = this.sheetObservers.get(sheetId)
    if (!observer) return
    observer.permissionRules.unobserveDeep(observer.handler)
    observer.disposeMoves()
    this.sheetObservers.delete(sheetId)
  }

  private scheduleReconcile(): void {
    if (this.reconcileScheduled || this.disposed) return
    this.reconcileScheduled = true
    queueMicrotask(() => {
      this.reconcileScheduled = false
      this.reconcileAll()
    })
  }

  private reconcileAll(): void {
    if (this.disposed) return
    this.applyingCollaborativeRules = true
    try {
      for (const sheetId of this.options.collaborativeWorkbook.sheetOrder) {
        const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)
        if (sheet) this.reconcileSheet(sheetId, sheet)
      }
    } finally {
      this.applyingCollaborativeRules = false
    }
  }

  private reconcileSheet(sheetId: string, sheet: LocalCollaborativeSheet): void {
    const rules = this.removeDuplicateCollaborativeRules(sheet)
    const rangeRules = rules.filter((rule) => rule.unitType === 'range')
    const worksheetRule = rules.find((rule) => rule.unitType === 'worksheet')

    for (const rule of rules) this.options.authzService.upsertCollaborativeRule(rule)

    const nativeRangeRules = this.options.rangeRuleModel.getSubunitRuleList(
      this.options.workbookId,
      sheetId,
    )
    const collaborativeNativeIds = new Set(
      rangeRules.map((rule) => rule.nativeRuleId),
    )
    for (const nativeRule of nativeRangeRules) {
      if (!collaborativeNativeIds.has(nativeRule.id)) {
        this.options.rangeRuleModel.deleteRule(
          this.options.workbookId,
          sheetId,
          nativeRule.id,
        )
        this.options.authzService.deleteCollaborativeRule(
          nativeRule.permissionId,
        )
      }
    }

    for (const collaborativeRule of rangeRules) {
      const nativeRule = this.toNativeRangeRule(sheetId, sheet, collaborativeRule)
      if (!nativeRule) {
        this.options.collaborativeWorkbook.document.transact(() => {
          sheet.deletePermissionRule(collaborativeRule.permissionId)
        }, this.localOrigin)
        const invalidNativeRule = this.options.rangeRuleModel.getRule(
          this.options.workbookId,
          sheetId,
          collaborativeRule.nativeRuleId,
        )
        if (invalidNativeRule) {
          this.options.rangeRuleModel.deleteRule(
            this.options.workbookId,
            sheetId,
            collaborativeRule.nativeRuleId,
          )
        }
        this.options.authzService.deleteCollaborativeRule(
          collaborativeRule.permissionId,
        )
        continue
      }
      const existing = this.options.rangeRuleModel.getRule(
        this.options.workbookId,
        sheetId,
        nativeRule.id,
      )
      if (!existing) {
        this.options.rangeRuleModel.addRule(
          this.options.workbookId,
          sheetId,
          nativeRule,
        )
      } else if (!rangeRuleEqual(existing, nativeRule)) {
        if (existing.permissionId !== nativeRule.permissionId) {
          this.options.authzService.deleteCollaborativeRule(
            existing.permissionId,
          )
        }
        this.options.rangeRuleModel.setRule(
          this.options.workbookId,
          sheetId,
          nativeRule.id,
          nativeRule,
        )
      }
      this.options.permissionInitController.refreshPermission(
        this.options.workbookId,
        collaborativeRule.permissionId,
      )
      this.options.rangeRuleModel.ruleRefresh(nativeRule.permissionId)
    }

    const existingWorksheetRule = this.options.worksheetRuleModel.getRule(
      this.options.workbookId,
      sheetId,
    )
    if (!worksheetRule && existingWorksheetRule) {
      this.options.worksheetRuleModel.deleteRule(this.options.workbookId, sheetId)
      this.options.authzService.deleteCollaborativeRule(
        existingWorksheetRule.permissionId,
      )
    } else if (worksheetRule) {
      const nativeRule = this.toNativeWorksheetRule(sheetId, worksheetRule)
      if (!existingWorksheetRule) {
        this.options.worksheetRuleModel.addRule(this.options.workbookId, nativeRule)
      } else if (!worksheetRuleEqual(existingWorksheetRule, nativeRule)) {
        if (existingWorksheetRule.permissionId !== nativeRule.permissionId) {
          this.options.authzService.deleteCollaborativeRule(
            existingWorksheetRule.permissionId,
          )
        }
        this.options.worksheetRuleModel.setRule(
          this.options.workbookId,
          sheetId,
          nativeRule,
        )
      }
      this.options.permissionInitController.refreshPermission(
        this.options.workbookId,
        worksheetRule.permissionId,
      )
      this.options.worksheetRuleModel.ruleRefresh(nativeRule.permissionId)
    }
  }

  private removeDuplicateCollaborativeRules(
    sheet: LocalCollaborativeSheet,
  ): CollaborativeSpreadsheetPermissionRule[] {
    const rules = sheet.getPermissionRules()
    const canonicalRuleByNativeId = new Map<
      string,
      CollaborativeSpreadsheetPermissionRule
    >()

    for (const rule of rules) {
      canonicalRuleByNativeId.set(`${rule.unitType}:${rule.nativeRuleId}`, rule)
    }

    const canonicalPermissionIds = new Set(
      [...canonicalRuleByNativeId.values()].map((rule) => rule.permissionId),
    )
    const duplicatePermissionIds = rules
      .filter((rule) => !canonicalPermissionIds.has(rule.permissionId))
      .map((rule) => rule.permissionId)
    if (duplicatePermissionIds.length === 0) return rules

    this.options.collaborativeWorkbook.document.transact(() => {
      for (const permissionId of duplicatePermissionIds) {
        sheet.deletePermissionRule(permissionId)
      }
    }, this.localOrigin)
    for (const permissionId of duplicatePermissionIds) {
      this.options.authzService.deleteCollaborativeRule(permissionId)
    }

    return rules.filter((rule) => canonicalPermissionIds.has(rule.permissionId))
  }

  private toNativeRangeRule(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
    rule: CollaborativeSpreadsheetPermissionRule,
  ): IRangeProtectionRule | undefined {
    const ranges = sheet.getPermissionRuleRanges(rule)
    if (ranges.length === 0) return undefined
    return {
      description: rule.description,
      editState: rule.editState as EditStateEnum,
      id: rule.nativeRuleId,
      permissionId: rule.permissionId,
      ranges,
      subUnitId: sheetId,
      unitId: this.options.workbookId,
      unitType: UnitObject.SelectRange,
      viewState: toNativeViewState(rule.viewMode),
    }
  }

  private toNativeWorksheetRule(
    sheetId: string,
    rule: CollaborativeSpreadsheetPermissionRule,
  ): IWorksheetProtectionRule {
    return {
      description: rule.description,
      editState: rule.editState as EditStateEnum,
      permissionId: rule.permissionId,
      subUnitId: sheetId,
      unitId: this.options.workbookId,
      unitType: UnitObject.Worksheet,
      viewState: toNativeViewState(rule.viewMode),
    }
  }
}

export function createUniverYjsPermissionAdapter(
  options: UniverYjsPermissionAdapterOptions,
): UniverYjsPermissionAdapter {
  return UniverYjsPermissionAdapter.create(options)
}
