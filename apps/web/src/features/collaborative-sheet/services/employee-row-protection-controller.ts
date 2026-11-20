import type { IDisposable, IRange } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import type { SheetInterceptorService } from '@univerjs/sheets'
import type { ISheetClipboardService } from '@univerjs/sheets-ui'
import type { CollaborationAwareness, LocalCollaborativeWorkbook } from '../collaboration'
import type { UniverYjsRemoteApplyGuard } from '../adapters/univer-yjs-remote-apply-guard'
import { getEditLockTargets, matrixTouchesRange, rangesOverlap } from '../adapters/spreadsheet-edit-lock-targets'
import {
  disableEmployeeProtection, employeeProtectionColumn, enableEmployeeProtection, inspectEmployeeProtection,
  isEmployeeProtectionRule, type EmployeeProtectionInspection,
} from './employee-row-protection'

interface Options {
  api: FUniver
  workbook: LocalCollaborativeWorkbook
  workbookId: string
  ownerId: string
  canManage: boolean
  isPaused(): boolean
  awareness?: CollaborationAwareness
  remoteApplyGuard: UniverYjsRemoteApplyGuard
  clipboard: Pick<ISheetClipboardService, 'addClipboardHook'>
  sheetInterceptor: Pick<SheetInterceptorService, 'interceptBeforeCommand'>
  notify(message: string): void
  onPolicyChange(): void
}

/** Frontend-only policy. Permission rules remain native; no server authorization is implied. */
export class EmployeeRowProtectionController implements IDisposable {
  private readonly policies = new Map<string, { column: number; signature: string }>()
  private readonly observers = new Map<string, () => void>()
  private readonly listeners = new Set<() => void>()
  private readonly subscriptions: IDisposable[] = []
  private disposed = false
  private lastNoticeAt = -Infinity
  private readonly sheetsChanged = (): void => this.bindSheets()

  constructor(private readonly options: Options) {
    this.bindSheets()
    options.workbook.sheets.observe(this.sheetsChanged)
    const api = options.api
    this.subscriptions.push(
      api.addEvent(api.Event.BeforeSheetEditStart, event => {
        if (event.workbook.getId() !== options.workbookId) return
        const policy = this.policies.get(event.worksheet.getSheetId())
        if (policy && (event.row === 0 || event.column === policy.column || policy.column < 0)) {
          event.cancel = true
          this.warn()
        }
      }),
      api.addEvent(api.Event.BeforeCommandExecute, event => {
        if (event.options?.fromCollab || event.options?.fromFormula || event.options?.applyFormulaCalculationResult ||
          options.remoteApplyGuard.isApplying) return
        if (!this.allows(event.id, event.params)) { event.cancel = true; this.warn() }
      }),
      options.clipboard.addClipboardHook({
        id: 'weaveoffice-employee-row-protection', priority: 1100,
        onBeforePaste: target => target.unitId !== options.workbookId ||
          this.allowsPaste(target.subUnitId, target.range.rows, target.range.cols),
      }),
      options.sheetInterceptor.interceptBeforeCommand({
        priority: 1100,
        performCheck: async info => info.id !== 'sheet.command.move-range' || this.checkMove(info.id, info.params),
      }),
    )
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  inspect(): EmployeeProtectionInspection {
    this.assertOwner()
    const sheetId = this.options.api.getWorkbook(this.options.workbookId)?.getActiveSheet()?.getSheetId()
    const sheet = sheetId && this.options.workbook.getSheet(sheetId)
    if (!sheetId || !sheet) throw new Error('表格尚未就绪，请稍后重试。')
    return inspectEmployeeProtection(sheetId, sheet)
  }

  enable(sheetId: string, column: number): void {
    this.assertWritable(sheetId)
    const nativeSheet = this.options.api.getWorkbook(this.options.workbookId)!.getSheetBySheetId(sheetId)!
    enableEmployeeProtection(this.options.workbook, sheetId, column, this.options.ownerId,
      (row, col) => nativeSheet.getRange(row, col).getDisplayValue())
  }

  disable(sheetId: string): void {
    this.assertWritable(sheetId)
    disableEmployeeProtection(this.options.workbook, sheetId)
  }

  private assertOwner(): void {
    if (this.disposed || !this.options.canManage) throw new Error('只有文档所有者可以配置一键防护。')
  }

  private assertWritable(sheetId: string): void {
    this.assertOwner()
    const book = this.options.api.getWorkbook(this.options.workbookId)
    if (this.options.isPaused()) throw new Error('文档保存异常，暂时不能修改防护配置。')
    if (book?.getActiveSheet()?.getSheetId() !== sheetId) throw new Error('当前工作表已切换，请重新打开防护配置。')
    if (book.isCellEditing()) throw new Error('请先结束当前单元格编辑，再配置防护。')
    const presence = this.options.awareness?.getSnapshot()
    if (presence && (presence.connectionStatus !== 'connected' || presence.synced === false)) {
      throw new Error('协作连接尚未就绪，请连接成功后再配置。')
    }
    if (presence?.connections.some(item => item.editingCell?.sheetId === sheetId)) {
      throw new Error('当前工作表仍有成员正在输入，请待单元格编辑结束后再配置。')
    }
  }

  private bindSheets(): void {
    for (const [sheetId, dispose] of this.observers) {
      if (!this.options.workbook.sheets.has(sheetId)) { dispose(); this.observers.delete(sheetId); this.policies.delete(sheetId) }
    }
    for (const sheetId of this.options.workbook.sheets.keys()) {
      if (this.observers.has(sheetId)) continue
      const sheet = this.options.workbook.getSheet(sheetId)
      if (!sheet) continue
      const changed = () => this.refresh(sheetId)
      sheet.permissionRules.observeDeep(changed)
      this.observers.set(sheetId, () => sheet.permissionRules.unobserveDeep(changed))
      this.refresh(sheetId)
    }
  }

  private refresh(sheetId: string): void {
    if (this.disposed) return
    const sheet = this.options.workbook.getSheet(sheetId)
    const rules = sheet?.getPermissionRules().filter(isEmployeeProtectionRule) ?? []
    const signature = rules.map(rule => rule.permissionId).sort().join('|')
    const previous = this.policies.get(sheetId)
    if (signature === (previous?.signature ?? '')) return
    if (signature && sheet) this.policies.set(sheetId, { column: employeeProtectionColumn(sheet) ?? -1, signature })
    else this.policies.delete(sheetId)
    // Old shared undo could otherwise restore a different employee ID or row order.
    // Normal edits made after the boundary keep their usual collaborative history.
    this.options.onPolicyChange()
    for (const listener of this.listeners) listener()
  }

  private allows(id: string, params: unknown): boolean {
    if (this.disposed || this.policies.size === 0 || !id.startsWith('sheet.')) return true
    const book = this.options.api.getWorkbook(this.options.workbookId), active = book?.getActiveSheet()
    if (!active) return true
    const data = params && typeof params === 'object' ? params as Record<string, unknown> : {}
    const sheetId = typeof data.subUnitId === 'string' ? data.subUnitId : active.getSheetId()
    const unitId = typeof data.unitId === 'string' ? data.unitId : this.options.workbookId
    const scoped = unitId === this.options.workbookId && this.policies.has(sheetId)
    if (scoped && (/(?:permission|protection)/u.test(id) ||
      /^sheet\.(?:command|mutation)\.(?:(?:insert|remove|delete|move|reorder|sort|copy|duplicate)-(?:multi-)?(?:row|col|column|range|sheet)|(?:add|remove)-worksheet-merge)/u.test(id))) return false
    const targets = getEditLockTargets(id, params, this.options.workbookId, active.getSheetId(), () =>
      active.getSelection()?.getActiveRangeList().map(item => item.getRange()) ?? [])
    if (!targets) return true
    if (targets.global) return false
    return !targets.targets.some(target => {
      const policy = target.unitId === this.options.workbookId && this.policies.get(target.sheetId)
      if (!policy) return false
      if (targets.structural || policy.column < 0) return true
      const protectedAreas: IRange[] = [
        { startRow: 0, endRow: 0, startColumn: 0, endColumn: Infinity },
        { startRow: 0, endRow: Infinity, startColumn: policy.column, endColumn: policy.column },
      ]
      return protectedAreas.some(area => 'matrix' in target ? matrixTouchesRange(target.matrix, area)
        : !target.range || rangesOverlap(target.range, area))
    })
  }

  /** Clipboard hooks also cover native cut/move paths that don't execute a public command. */
  allowsPaste(sheetId: string, rows: number[], columns: number[]): boolean {
    const policy = this.policies.get(sheetId)
    const allowed = !policy || (!rows.includes(0) && policy.column >= 0 && !columns.includes(policy.column))
    if (!allowed) this.warn()
    return allowed
  }

  checkMove(id: string, params: unknown): boolean {
    const allowed = this.allows(id, params)
    if (!allowed) this.warn()
    return allowed
  }

  private warn(): void {
    if (Date.now() - this.lastNoticeAt < 1_000) return
    this.lastNoticeAt = Date.now()
    this.options.notify('一键防护已开启。修改表头、工号、行列结构、排序或保护配置前，请先关闭一键防护。')
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.options.workbook.sheets.unobserve(this.sheetsChanged)
    for (const dispose of this.observers.values()) dispose()
    for (const subscription of this.subscriptions) subscription.dispose()
    this.observers.clear(); this.policies.clear(); this.listeners.clear()
  }
}
