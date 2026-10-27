import type { IDisposable, IRange } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import type { SheetInterceptorService } from '@univerjs/sheets'
import type { ISheetClipboardService } from '@univerjs/sheets-ui'
import type {
  CollaborationAwareness,
  CollaborationAwarenessSnapshot,
  CollaborationEditingCell,
  CollaborationPresence,
} from '../collaboration/collaboration-awareness'
import { createUuidV4 } from '../collaboration/random-uuid'
import type { UniverYjsRemoteApplyGuard } from './univer-yjs-remote-apply-guard'
import { getEditLockTargets, matrixTouchesRange, rangesOverlap } from './spreadsheet-edit-lock-targets'

interface RemoteEditLock {
  clientId: number
  name: string
  editingCell: CollaborationEditingCell
}

export interface UniverCellEditLockAdapterOptions {
  awareness: CollaborationAwareness
  univerAPI: FUniver
  workbookId: string
  readOnly?: boolean
  remoteApplyGuard?: UniverYjsRemoteApplyGuard
  clipboard: Pick<ISheetClipboardService, 'addClipboardHook'>
  sheetInterceptor: Pick<SheetInterceptorService, 'interceptBeforeCommand'>
  notify(message: string): void
}

/** Advisory online UI lock, not a permission rule or a server-side mutex. */
export class UniverCellEditLockAdapter implements IDisposable {
  private readonly listeners: IDisposable[] = []
  private readonly unsubscribeAwareness: () => void
  private remoteLocks: RemoteEditLock[] = []
  private localClientId = -1
  private connected = false
  private enabled: boolean
  private activeEdit: CollaborationEditingCell | null = null
  private invalidated = false
  private aborting = false
  private releaseTimer: ReturnType<typeof setTimeout> | undefined
  private lastNotice = ''
  private lastNoticeAt = -Infinity
  private disposed = false

  constructor(private readonly options: UniverCellEditLockAdapterOptions) {
    this.enabled = !options.readOnly
    const { univerAPI: api } = options
    this.listeners.push(
      api.addEvent(api.Event.BeforeSheetEditStart, event => {
        if (event.workbook.getId() !== options.workbookId) return
        if (!this.enabled) { event.cancel = true; return }
        const claim = this.makeClaim(event.worksheet.getSheetId(), event.row, event.column)
        const blocker = claim && this.blocker(claim.sheetId, claim.range)
        if (blocker) { event.cancel = true; this.warn(blocker.name) }
      }),
      api.addEvent(api.Event.SheetEditStarted, event => {
        if (event.workbook.getId() !== options.workbookId || !this.enabled) return
        this.clearReleaseTimer()
        this.activeEdit = this.makeClaim(event.worksheet.getSheetId(), event.row, event.column)
        this.invalidated = false
        if (this.connected) options.awareness.updateEditingCell(this.activeEdit)
      }),
      api.addEvent(api.Event.BeforeSheetEditEnd, event => {
        if (event.workbook.getId() === options.workbookId && this.invalidated && event.isConfirm) {
          event.cancel = true
        }
      }),
      api.addEvent(api.Event.SheetEditEnded, event => {
        if (event.workbook.getId() !== options.workbookId) return
        const claim = this.activeEdit
        this.clearReleaseTimer()
        // Let the native synchronous value command and Yjs observers finish
        // before publishing release. Never release a newer, rapidly opened edit.
        this.releaseTimer = setTimeout(() => {
          this.releaseTimer = undefined
          if (!this.disposed && this.activeEdit === claim && !this.workbook()?.isCellEditing()) this.release()
        }, 0)
      }),
      api.addEvent(api.Event.BeforeCommandExecute, event => {
        if (event.options?.fromCollab || event.options?.fromFormula || event.options?.applyFormulaCalculationResult) return
        if (!this.canExecute(event.id, event.params)) event.cancel = true
      }),
      // Native cut/paste calls this public interceptor without executing the
      // MoveRange command itself. Cancel before *any* paste mutations are built.
      options.sheetInterceptor.interceptBeforeCommand({
        priority: 1000,
        performCheck: async info => info.id !== 'sheet.command.move-range' || this.canExecute(info.id, info.params),
      }),
      options.clipboard.addClipboardHook({
        id: 'weaveoffice-cell-edit-lock', priority: 1000,
        onBeforePaste: target => {
          const blocker = target.unitId === options.workbookId ? this.discreteBlocker(target.subUnitId, target.range) : undefined
          if (blocker) this.warn(blocker.name)
          return !blocker
        },
      }),
    )
    this.unsubscribeAwareness = options.awareness.subscribe(snapshot => this.onAwareness(snapshot))
  }

  private workbook() { return this.options.univerAPI.getWorkbook(this.options.workbookId) }

  private canExecute(id: string, params: unknown): boolean {
    if (this.disposed || !this.connected || this.options.remoteApplyGuard?.isApplying ||
      (this.remoteLocks.length === 0 && !this.activeEdit)) return true
    const sheet = this.workbook()?.getActiveSheet()
    if (!sheet) return true
    const plan = getEditLockTargets(id, params, this.options.workbookId, sheet.getSheetId(), () =>
      sheet.getSelection()?.getActiveRangeList().map(range => range.getRange()) ?? [])
    if (!plan) return true
    if (plan.structural && this.activeEdit && plan.targets.some(target =>
      target.unitId === this.options.workbookId && target.sheetId === this.activeEdit?.sheetId)) {
      this.options.notify('请先结束当前单元格编辑，再调整工作表结构。')
      return false
    }
    const blocker = this.blockingLocks().find(lock => plan.global || plan.targets.some(target =>
      target.unitId === this.options.workbookId && target.sheetId === lock.editingCell.sheetId &&
      (plan.structural || ('matrix' in target ? matrixTouchesRange(target.matrix, lock.editingCell.range)
        : !target.range || rangesOverlap(target.range, lock.editingCell.range)))))
    if (blocker) this.warn(blocker.name)
    return !blocker
  }

  private makeClaim(sheetId: string, row: number, column: number): CollaborationEditingCell | null {
    const sheet = this.workbook()?.getSheetBySheetId(sheetId)?.getSheet()
    if (!sheet) return null
    const range = sheet.getMergedCell(row, column) ?? {
      startRow: row, endRow: row, startColumn: column, endColumn: column,
    }
    return { claimId: createUuidV4(), sheetId, range: { ...range } }
  }

  private blocker(sheetId: string, range: IRange): RemoteEditLock | undefined {
    return this.connected ? this.blockingLocks().find(lock => lock.editingCell.sheetId === sheetId &&
      rangesOverlap(lock.editingCell.range, range)) : undefined
  }

  private blockingLocks(): RemoteEditLock[] {
    const own = this.activeEdit
    return own && !this.invalidated ? this.remoteLocks.filter(lock => !(this.localClientId < lock.clientId &&
      lock.editingCell.sheetId === own.sheetId && rangesOverlap(lock.editingCell.range, own.range))) : this.remoteLocks
  }

  private discreteBlocker(sheetId: string, range: { rows: number[]; cols: number[] }): RemoteEditLock | undefined {
    return this.connected ? this.blockingLocks().find(lock => lock.editingCell.sheetId === sheetId &&
      range.rows.some(row => row >= lock.editingCell.range.startRow && row <= lock.editingCell.range.endRow) &&
      range.cols.some(col => col >= lock.editingCell.range.startColumn && col <= lock.editingCell.range.endColumn)) : undefined
  }

  private onAwareness(snapshot: CollaborationAwarenessSnapshot): void {
    if (this.disposed) return
    const wasConnected = this.connected
    this.connected = snapshot.connectionStatus === 'connected' && snapshot.synced !== false
    this.localClientId = snapshot.connections.find(presence => presence.isLocal)?.clientId ?? -1
    this.remoteLocks = snapshot.connections.filter((presence): presence is CollaborationPresence & {
      editingCell: CollaborationEditingCell
    } => !presence.isLocal && !!presence.editingCell)
      .map(presence => ({ clientId: presence.clientId, name: presence.user.name, editingCell: presence.editingCell }))
    const own = this.activeEdit
    if (!own || !this.connected || this.aborting || this.invalidated) return
    const contenders = this.remoteLocks.filter(lock => lock.editingCell.sheetId === own.sheetId &&
      rangesOverlap(lock.editingCell.range, own.range)).sort((left, right) => left.clientId - right.clientId)
    const blocker = contenders[0]
    // A reconnect must not reclaim an occupied cell. Simultaneous *online*
    // claims use the connection ID, never clocks or timestamps, to converge.
    if (blocker && (!wasConnected || blocker.clientId < this.localClientId)) {
      this.abort(`${blocker.name} 正在编辑该单元格，本次未提交编辑已取消。`)
    } else if (!wasConnected) {
      this.options.awareness.updateEditingCell(own)
    }
  }

  canApplySharedHistory(): boolean {
    if (!this.connected || this.remoteLocks.length === 0) return true
    this.warn(this.remoteLocks[0]!.name, '正在编辑，请待对方结束后再撤销或重做已提交内容。')
    return false
  }

  setEditable(editable: boolean): void {
    this.enabled = editable
    if (!editable && this.activeEdit) this.abort('编辑已暂停，本次未提交编辑已取消。')
  }

  private abort(message: string): void {
    if (this.aborting || !this.activeEdit) return
    this.invalidated = true
    this.aborting = true
    this.options.notify(message)
    void this.workbook()?.abortEditingAsync().catch(() => {
      this.options.notify('未能退出冲突编辑，请按 Esc 取消后重试。')
    }).finally(() => {
      this.aborting = false
      if (!this.workbook()?.isCellEditing()) this.release()
    })
  }

  private warn(name: string, suffix = '正在编辑该单元格，请稍后再试。'): void {
    const message = `${name} ${suffix}`
    const now = performance.now()
    if (message === this.lastNotice && now - this.lastNoticeAt < 1500) return
    this.lastNotice = message
    this.lastNoticeAt = now
    this.options.notify(message)
  }

  private clearReleaseTimer(): void {
    if (this.releaseTimer !== undefined) clearTimeout(this.releaseTimer)
    this.releaseTimer = undefined
  }

  private release(): void {
    this.clearReleaseTimer()
    this.activeEdit = null
    this.invalidated = false
    if (!this.disposed) this.options.awareness.updateEditingCell(null)
  }

  dispose(): void {
    if (this.disposed) return
    this.clearReleaseTimer()
    this.unsubscribeAwareness()
    for (const listener of this.listeners) listener.dispose()
    this.release()
    this.disposed = true
  }
}
