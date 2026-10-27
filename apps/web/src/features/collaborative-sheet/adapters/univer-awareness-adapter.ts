import type { IDisposable, IRange } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import type { BaseObject } from '@univerjs/engine-render'
import type { FWorksheet } from '@univerjs/sheets/facade'
import type { ISheetLocationBase, SheetsSelectionsService } from '@univerjs/sheets'
import type { HoverManagerService, IMarkSelectionService, SelectionControl } from '@univerjs/sheets-ui'
import { SHEET_VIEW_KEY } from '@univerjs/sheets-ui'
import type { Subscription } from 'rxjs'

import {
  toCollaborationSelection,
  type CollaborationAwareness,
  type CollaborationPresence,
  type CollaborationSelection,
  type CollaborationUser,
} from '../collaboration/collaboration-awareness'
import { SpreadsheetPresenceLabel } from './spreadsheet-presence-label'

export interface UniverAwarenessAdapterOptions {
  awareness: CollaborationAwareness
  univerAPI: FUniver
  workbookId: string
  container: HTMLElement
  selectionsService: Pick<SheetsSelectionsService, 'selectionChanged$'>
  markSelectionService: Pick<IMarkSelectionService, 'getShapeMap'>
  hoverManager: Pick<HoverManagerService, 'currentPosition$'>
}

const PRESENCE_LABEL_PREFIX = 'weaveoffice-peer-selection:'
const PRESENCE_LABEL_HOLD_MS = 500
const PRESENCE_LABEL_FADE_MS = 300

interface PresenceLabelState {
  signature: string
  shownAt: number
}

interface PresenceLabelBinding {
  presenceId: string
  rangeId: string
  label: SpreadsheetPresenceLabel
  subscription: Subscription
}

interface PresenceLabelHoverState {
  hovered: boolean
  releasedAt: number
}

function hexToTransparentColor(hex: string, alpha: number): string {
  const red = Number.parseInt(hex.slice(1, 3), 16)
  const green = Number.parseInt(hex.slice(3, 5), 16)
  const blue = Number.parseInt(hex.slice(5, 7), 16)
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`
}

function getRangeSize(start: number, end: number): number {
  return end - start + 1
}

function clampSelectionToWorksheet(
  selection: CollaborationSelection,
  rowCount: number,
  columnCount: number,
): CollaborationSelection | null {
  const lastRow = rowCount - 1
  const lastColumn = columnCount - 1

  if (
    lastRow < 0 ||
    lastColumn < 0 ||
    selection.startRow > lastRow ||
    selection.startColumn > lastColumn
  ) {
    return null
  }

  return {
    ...selection,
    endRow: Math.min(selection.endRow, lastRow),
    endColumn: Math.min(selection.endColumn, lastColumn),
  }
}

export class UniverAwarenessAdapter {
  private readonly selectionChangedListener: IDisposable
  private readonly activeSheetChangedListener: IDisposable
  private readonly lifecycleChangedListener: IDisposable
  private readonly unsubscribeAwareness: () => void
  private readonly remoteHighlights: IDisposable[] = []
  private readonly labelUsers = new Map<string, CollaborationUser>()
  private readonly labelStates = new Map<string, PresenceLabelState>()
  private readonly labelBindings = new Map<SelectionControl, PresenceLabelBinding>()
  private readonly labelHoverStates = new Map<string, PresenceLabelHoverState>()
  private readonly hoverSubscription: Subscription
  private gridComponent: BaseObject | null = null
  private gridLeaveListener: Subscription | null = null
  private hoveredCell: ISheetLocationBase | null = null
  private readonly handlePointerExit = (): void => this.updateHoveredCell(null)
  private readonly handlePointerOut = (event: PointerEvent): void => {
    if (event.target instanceof HTMLCanvasElement) this.updateHoveredCell(null)
  }
  private labelTimer: ReturnType<typeof setTimeout> | undefined
  private labelFrame: number | undefined
  private labelRefreshQueued = false
  private disposed = false

  constructor(private readonly options: UniverAwarenessAdapterOptions) {
    // In Univer 1.0.3 the UI Facade SelectionChanged event may never be wired
    // during editor initialization. Subscribe to the native selection model,
    // which is shared by desktop/mobile, mouse, keyboard and Facade operations.
    const selectionSubscription = options.selectionsService.selectionChanged$.subscribe(
      (selections) => {
        const workbook = options.univerAPI.getActiveWorkbook()
        const activeSheet = workbook?.getActiveSheet()
        if (workbook?.getId() !== options.workbookId || !activeSheet) return

        this.updateLocalLocation(
          activeSheet.getSheetId(),
          selections?.map((selection) => selection.range) ?? [],
        )
      },
    )
    this.selectionChangedListener = { dispose: () => selectionSubscription.unsubscribe() }
    // A late joiner's marks can exist before native render controls are ready.
    this.lifecycleChangedListener = options.univerAPI.addEvent(
      options.univerAPI.Event.LifeCycleChanged,
      () => this.scheduleLabelRefresh(),
    )
    this.activeSheetChangedListener = options.univerAPI.addEvent(
      options.univerAPI.Event.ActiveSheetChanged,
      (event) => {
        if (event.workbook.getId() !== options.workbookId) {
          return
        }

        this.updateHoveredCell(null)
        const selections =
          event.activeSheet
            .getSelection()
            ?.getActiveRangeList()
            .map((range) => range.getRange()) ?? []
        this.updateLocalLocation(
          event.activeSheet.getSheetId(),
          selections,
        )
        this.renderRemoteSelections()
      },
    )
    this.unsubscribeAwareness = options.awareness.subscribe(() => {
      this.renderRemoteSelections()
    })
    // Use the non-distinct stream: the same cell must be recognized again
    // after leaving/re-entering the canvas. Dedupe locally below instead.
    this.hoverSubscription = options.hoverManager.currentPosition$.subscribe(
      cell => this.updateHoveredCell(cell?.location ?? null),
    )
    // The native hover service clears on scroll, but not on leaving the canvas.
    // These passive observers only clear local display state; they never pick
    // shapes, cancel events or intercept selection/editing input.
    options.container.addEventListener('pointerout', this.handlePointerOut)
    options.container.addEventListener('pointerleave', this.handlePointerExit)
    options.container.ownerDocument.defaultView?.addEventListener('blur', this.handlePointerExit)

    const activeSheet = options.univerAPI
      .getWorkbook(options.workbookId)
      ?.getActiveSheet()

    if (activeSheet) {
      const selections =
        activeSheet
          .getSelection()
          ?.getActiveRangeList()
          .map((range) => range.getRange()) ?? []
      this.updateLocalLocation(activeSheet.getSheetId(), selections)
    }
  }

  dispose(): void {
    if (this.disposed) {
      return
    }

    this.disposed = true
    this.selectionChangedListener.dispose()
    this.activeSheetChangedListener.dispose()
    this.lifecycleChangedListener.dispose()
    this.unsubscribeAwareness()
    this.hoverSubscription.unsubscribe()
    this.gridLeaveListener?.unsubscribe()
    this.gridLeaveListener = null
    this.gridComponent = null
    this.options.container.removeEventListener('pointerout', this.handlePointerOut)
    this.options.container.removeEventListener('pointerleave', this.handlePointerExit)
    this.options.container.ownerDocument.defaultView?.removeEventListener('blur', this.handlePointerExit)
    this.clearRemoteHighlights()
    this.labelStates.clear()
    this.labelHoverStates.clear()
    this.hoveredCell = null
  }

  private updateLocalLocation(
    selectedSheetId: string,
    selections: readonly IRange[],
  ): void {
    this.options.awareness.updateLocation(
      selectedSheetId,
      selections.map(toCollaborationSelection),
    )
  }

  private renderRemoteSelections(): void {
    if (this.disposed) {
      return
    }

    this.clearRemoteHighlights()
    const connections = this.options.awareness.getSnapshot().connections
    this.updateLabelStates(connections)

    const activeSheet = this.options.univerAPI
      .getWorkbook(this.options.workbookId)
      ?.getActiveSheet()

    if (!activeSheet) {
      return
    }

    const activeSheetId = activeSheet.getSheetId()
    const remoteUsers = connections.filter(
      (presence) =>
        !presence.isLocal &&
        presence.selectedSheetId === activeSheetId &&
        presence.selections.length > 0,
    )

    for (const presence of remoteUsers) {
      this.highlightPresence(activeSheet, presence)
    }
    this.attachRemoteLabels()
  }

  private updateLabelStates(connections: readonly CollaborationPresence[]): void {
    const retained = new Set<string>()
    const now = performance.now()
    for (const presence of connections) {
      if (presence.isLocal) continue
      const id = `${PRESENCE_LABEL_PREFIX}${presence.clientId}`
      retained.add(id)
      // A final selection is published by the native move-end/set event stream.
      // Heartbeats, typing, local selections and native control replacement must
      // not restart the display window. Track off-screen peers as well.
      const signature = JSON.stringify([presence.selectedSheetId, presence.selections])
      if (this.labelStates.get(id)?.signature !== signature) {
        this.labelStates.set(id, { signature, shownAt: now })
      }
    }
    for (const id of this.labelStates.keys()) {
      if (!retained.has(id)) this.labelStates.delete(id)
    }
  }

  private getLabelOpacity(presenceId: string, now: number): number {
    const state = this.labelStates.get(presenceId)
    if (!state) return 0
    return Math.max(0, Math.min(1,
      1 - (now - state.shownAt - PRESENCE_LABEL_HOLD_MS) / PRESENCE_LABEL_FADE_MS))
  }

  private updateHoveredCell(cell: ISheetLocationBase | null): void {
    if (this.disposed) return
    const next = cell?.unitId === this.options.workbookId ? cell : null
    const previous = this.hoveredCell
    if (previous?.unitId === next?.unitId && previous?.subUnitId === next?.subUnitId &&
      previous?.row === next?.row && previous?.col === next?.col) return
    this.hoveredCell = next
    this.refreshLabelAnimation()
  }

  private highlightPresence(
    worksheet: FWorksheet,
    presence: CollaborationPresence,
  ): void {
    const sheet = worksheet.getSheet()
    const ranges = presence.selections
      .map((selection) =>
        clampSelectionToWorksheet(
          selection,
          sheet.getRowCount(),
          sheet.getColumnCount(),
        ),
      )
      .filter(
        (selection): selection is CollaborationSelection => selection !== null,
      )
      .map((selection) =>
        worksheet.getRange(
          selection.startRow,
          selection.startColumn,
          getRangeSize(selection.startRow, selection.endRow),
          getRangeSize(selection.startColumn, selection.endColumn),
        ),
      )

    if (ranges.length === 0) {
      return
    }

    const presenceId = `${PRESENCE_LABEL_PREFIX}${presence.clientId}`
    this.labelUsers.set(presenceId, presence.user)
    this.remoteHighlights.push(
      worksheet.highlightRanges(ranges, {
        id: presenceId,
        stroke: presence.user.color,
        strokeWidth: 2,
        fill: hexToTransparentColor(presence.user.color, 0.12),
        widgets: {},
        widgetSize: 0,
      }),
    )
  }

  private attachRemoteLabels(): void {
    if (this.disposed) return
    const activeSheetId = this.options.univerAPI
      .getWorkbook(this.options.workbookId)?.getActiveSheet()?.getSheetId()
    const cornerLines = new Map<string, number>()

    for (const [id, mark] of this.options.markSelectionService.getShapeMap()) {
      const presenceId = mark.selection.style?.id
      const user = presenceId ? this.labelUsers.get(presenceId) : undefined
      const control = mark.control
      if (!presenceId || !user || !control || mark.unitId !== this.options.workbookId ||
        mark.subUnitId !== activeSheetId) continue

      const grid = control.getScene().getObject(SHEET_VIEW_KEY.MAIN)
      if (grid && grid !== this.gridComponent) {
        this.gridLeaveListener?.unsubscribe()
        this.gridComponent = grid
        // Native grid leave covers headers, corner, scrollbars and drawings
        // inside the same canvas, without adding a hit-testable overlay.
        this.gridLeaveListener = grid.onPointerLeave$.subscribeEvent(this.handlePointerExit)
      }
      const { startX, startY, endX, endY } = control.model
      const corner = `${endX}:${endY}`
      const line = cornerLines.get(corner) ?? 0
      cornerLines.set(corner, line + 1)
      if (this.labelBindings.has(control)) continue
      const { startRow, startColumn, endRow, endColumn } = control.model
      const rangeId = JSON.stringify([presenceId, startRow, startColumn, endRow, endColumn])
      const width = Math.max(48, user.name.length * 12)
      const label = new SpreadsheetPresenceLabel(`${PRESENCE_LABEL_PREFIX}${id}`, user.name, user.color, {
        left: endX - startX - width,
        top: endY - startY + 2 + line * 18,
        width,
        height: 18,
        zIndex: control.zIndex + 1,
      })
      // Native groups share viewport clipping, scrolling, zoom and disposal
      // with their border. Labels never intercept pointer input or write Yjs.
      control.selectionShapeGroup.addObject(label)
      label.setOpacity(this.getLabelOpacity(presenceId, performance.now()))
      control.selectionShapeGroup.makeDirtyNoDebounce(true)
      const subscription = control.dispose$.subscribe(() => {
        this.labelBindings.delete(control)
        // Native mark refresh replaces controls (e.g. after dimension changes).
        // Reattach only to surviving owned marks after that synchronous refresh.
        this.scheduleLabelRefresh()
      })
      this.labelBindings.set(control, { presenceId, rangeId, label, subscription })
    }
    const retained = new Set([...this.labelBindings.values()].map(binding => binding.rangeId))
    for (const id of this.labelHoverStates.keys()) {
      if (!retained.has(id)) this.labelHoverStates.delete(id)
    }
    this.refreshLabelAnimation()
  }

  private stopLabelAnimation(): void {
    if (this.labelTimer !== undefined) clearTimeout(this.labelTimer)
    if (this.labelFrame !== undefined) cancelAnimationFrame(this.labelFrame)
    this.labelTimer = undefined
    this.labelFrame = undefined
  }

  private refreshLabelAnimation(): void {
    this.stopLabelAnimation()
    if (this.disposed) return
    const now = performance.now()
    const activeSheetId = this.options.univerAPI
      .getWorkbook(this.options.workbookId)?.getActiveSheet()?.getSheetId()
    let nextFadeAt = Infinity
    let fading = false
    for (const [control, { presenceId, rangeId, label }] of this.labelBindings) {
      const { startRow, startColumn, endRow, endColumn } = control.model
      const cell = this.hoveredCell
      const hovered = Boolean(cell && cell.subUnitId === activeSheetId &&
        cell.row >= startRow && cell.row <= endRow &&
        cell.col >= startColumn && cell.col <= endColumn)
      let hoverState = this.labelHoverStates.get(rangeId)
      if (hovered) {
        if (!hoverState?.hovered) {
          hoverState = { hovered: true, releasedAt: 0 }
          this.labelHoverStates.set(rangeId, hoverState)
        }
        label.setOpacity(1)
        continue
      }
      if (hoverState?.hovered) {
        hoverState.hovered = false
        hoverState.releasedAt = now
      }
      // After a hover, fade immediately on exit. Native control replacement
      // keeps the stable per-range state, so it cannot restart this fade.
      const opacity = hoverState
        ? Math.max(0, 1 - (now - hoverState.releasedAt) / PRESENCE_LABEL_FADE_MS)
        : this.getLabelOpacity(presenceId, now)
      label.setOpacity(opacity)
      if (opacity === 0) continue
      if (hoverState) {
        fading = true
        continue
      }
      const fadeAt = this.labelStates.get(presenceId)!.shownAt + PRESENCE_LABEL_HOLD_MS
      if (now >= fadeAt) fading = true
      else nextFadeAt = Math.min(nextFadeAt, fadeAt)
    }
    // One shared scheduler per editor, only while a visible label needs it.
    // Hold without repainting; use animation frames only for the short fade.
    if (fading) {
      this.labelFrame = requestAnimationFrame(() => this.refreshLabelAnimation())
    } else if (Number.isFinite(nextFadeAt)) {
      this.labelTimer = setTimeout(() => this.refreshLabelAnimation(), Math.ceil(nextFadeAt - now))
    }
  }

  private scheduleLabelRefresh(): void {
    if (this.disposed || this.labelRefreshQueued) return
    this.labelRefreshQueued = true
    queueMicrotask(() => {
      this.labelRefreshQueued = false
      this.attachRemoteLabels()
    })
  }

  private clearRemoteHighlights(): void {
    this.stopLabelAnimation()
    for (const { subscription } of this.labelBindings.values()) subscription.unsubscribe()
    this.labelBindings.clear()
    this.labelUsers.clear()
    for (const highlight of this.remoteHighlights.splice(0)) {
      highlight.dispose()
    }
  }
}

export function createUniverAwarenessAdapter(
  options: UniverAwarenessAdapterOptions,
): UniverAwarenessAdapter {
  return new UniverAwarenessAdapter(options)
}
