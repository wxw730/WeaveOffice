import type { IDisposable, IRange } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import type { FWorksheet } from '@univerjs/sheets/facade'
import type { SheetsSelectionsService } from '@univerjs/sheets'

import {
  toCollaborationSelection,
  type CollaborationAwareness,
  type CollaborationPresence,
  type CollaborationSelection,
} from '../collaboration/collaboration-awareness'

export interface UniverAwarenessAdapterOptions {
  awareness: CollaborationAwareness
  univerAPI: FUniver
  workbookId: string
  selectionsService: Pick<SheetsSelectionsService, 'selectionChanged$'>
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
  private readonly unsubscribeAwareness: () => void
  private readonly remoteHighlights: IDisposable[] = []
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
    this.activeSheetChangedListener = options.univerAPI.addEvent(
      options.univerAPI.Event.ActiveSheetChanged,
      (event) => {
        if (event.workbook.getId() !== options.workbookId) {
          return
        }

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
    this.unsubscribeAwareness()
    this.clearRemoteHighlights()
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

    const activeSheet = this.options.univerAPI
      .getWorkbook(this.options.workbookId)
      ?.getActiveSheet()

    if (!activeSheet) {
      return
    }

    const activeSheetId = activeSheet.getSheetId()
    const remoteUsers = this.options.awareness
      .getSnapshot()
      .connections.filter(
        (presence) =>
          !presence.isLocal &&
          presence.selectedSheetId === activeSheetId &&
          presence.selections.length > 0,
      )

    for (const presence of remoteUsers) {
      this.highlightPresence(activeSheet, presence)
    }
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

    this.remoteHighlights.push(
      worksheet.highlightRanges(ranges, {
        stroke: presence.user.color,
        strokeWidth: 2,
        fill: hexToTransparentColor(presence.user.color, 0.12),
        widgets: {},
        widgetSize: 0,
      }),
    )
  }

  private clearRemoteHighlights(): void {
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
