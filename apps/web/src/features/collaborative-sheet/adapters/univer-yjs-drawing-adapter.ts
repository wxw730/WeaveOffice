import { DrawingTypeEnum, ICommandService, type IDrawingSearch } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import type { IDrawingJsonUndo1 } from '@univerjs/drawing'
import {
  DrawingApplyType,
  SetDrawingApplyMutation,
  type ISheetDrawingService,
  type ISheetImage,
} from '@univerjs/sheets-drawing'
import type * as Y from 'yjs'

import type {
  CollaborativeDrawingData,
  LocalCollaborativeSheet,
  LocalCollaborativeWorkbook,
} from '../collaboration'
import {
  materializeDocumentImageDrawing,
  normalizeDocumentImageDrawing,
  persistDocumentImageDrawing,
  type DocumentImageStorageContext,
} from '../../documents/document-image-model'

interface SheetDrawingObserver {
  drawings: Y.Map<CollaborativeDrawingData>
  handler: (
    event: Y.YMapEvent<CollaborativeDrawingData>,
    transaction: Y.Transaction,
  ) => void
}

interface Unsubscribable {
  unsubscribe(): void
}

export interface UniverYjsDrawingAdapterOptions {
  collaborativeWorkbook: LocalCollaborativeWorkbook
  drawingService: ISheetDrawingService
  imageStorage?: DocumentImageStorageContext
  readOnly?: boolean
  univerAPI: FUniver
  workbookId: string
}

/** Synchronizes floating spreadsheet images, including their position and size. */
export class UniverYjsDrawingAdapter {
  private readonly localOrigin = Symbol('univer-local-drawings')
  private readonly sheetObservers = new Map<string, SheetDrawingObserver>()
  private readonly sheetsObserver: (
    event: Y.YMapEvent<Y.Map<unknown>>,
  ) => void
  private readonly subscriptions: Unsubscribable[]
  private applyingYjsChanges = 0
  private disposed = false

  constructor(private readonly options: UniverYjsDrawingAdapterOptions) {
    this.sheetsObserver = (event) => {
      for (const sheetId of event.keysChanged) {
        this.refreshSheetObserver(sheetId)
      }
    }

    for (const sheetId of options.collaborativeWorkbook.sheets.keys()) {
      this.refreshSheetObserver(sheetId)
    }

    options.collaborativeWorkbook.sheets.observe(this.sheetsObserver)
    this.subscriptions = [
      options.drawingService.add$.subscribe((drawings) => {
        this.persistDrawings(drawings)
      }),
      options.drawingService.update$.subscribe((drawings) => {
        this.persistDrawings(drawings)
      }),
      options.drawingService.remove$.subscribe((drawings) => {
        this.persistRemovedDrawings(drawings)
      }),
    ]
  }

  getTransactionOrigin(): unknown {
    return this.localOrigin
  }

  dispose(): void {
    if (this.disposed) return

    this.disposed = true
    for (const subscription of this.subscriptions) subscription.unsubscribe()
    this.options.collaborativeWorkbook.sheets.unobserve(this.sheetsObserver)

    for (const sheetId of [...this.sheetObservers.keys()]) {
      this.detachSheetObserver(sheetId)
    }
  }

  private persistDrawings(drawings: readonly IDrawingSearch[]): void {
    if (
      this.disposed ||
      this.options.readOnly ||
      this.applyingYjsChanges > 0
    ) {
      return
    }

    this.options.collaborativeWorkbook.document.transact(() => {
      for (const drawingSearch of drawings) {
        if (drawingSearch.unitId !== this.options.workbookId) continue

        const sheet = this.options.collaborativeWorkbook.getSheet(
          drawingSearch.subUnitId,
        )
        const drawing = this.options.drawingService.getDrawingByParam(
          drawingSearch,
        )

        if (
          !sheet ||
          !drawing ||
          drawing.drawingType !== DrawingTypeEnum.DRAWING_IMAGE
        ) {
          continue
        }

        const clonedDrawing = structuredClone(drawing) as ISheetImage
        const persistedDrawing = sheet.getDrawing(drawingSearch.drawingId)
        sheet.setDrawing(
          this.options.imageStorage
            ? persistDocumentImageDrawing(
                clonedDrawing,
                persistedDrawing,
                this.options.imageStorage,
              )
            : normalizeDocumentImageDrawing(clonedDrawing),
        )
      }
    }, this.localOrigin)
  }

  private persistRemovedDrawings(drawings: readonly IDrawingSearch[]): void {
    if (
      this.disposed ||
      this.options.readOnly ||
      this.applyingYjsChanges > 0
    ) {
      return
    }

    this.options.collaborativeWorkbook.document.transact(() => {
      for (const drawing of drawings) {
        if (drawing.unitId !== this.options.workbookId) continue
        // Native remove$ also unmounts images when switching sheets or hiding
        // the renderer. Only a real deletion removes the drawing model first
        // (SetDrawingApplyMutation applies its JSON operation before notifying).
        if (this.options.drawingService.getDrawingByParam(drawing)) continue
        this.options.collaborativeWorkbook
          .getSheet(drawing.subUnitId)
          ?.deleteDrawing(drawing.drawingId)
      }
    }, this.localOrigin)
  }

  private refreshSheetObserver(sheetId: string): void {
    this.detachSheetObserver(sheetId)
    const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)
    if (!sheet) return

    const handler = (
      event: Y.YMapEvent<CollaborativeDrawingData>,
      transaction: Y.Transaction,
    ) => {
      if (
        this.disposed ||
        transaction.origin === this.localOrigin ||
        event.keysChanged.size === 0
      ) {
        return
      }

      this.applyYjsDrawingChanges(sheetId, sheet, event.keysChanged)
    }

    sheet.drawings.observe(handler)
    this.sheetObservers.set(sheetId, { drawings: sheet.drawings, handler })
    this.applyYjsDrawingChanges(sheetId, sheet, new Set(sheet.drawings.keys()))
  }

  private detachSheetObserver(sheetId: string): void {
    const observer = this.sheetObservers.get(sheetId)
    if (!observer) return

    observer.drawings.unobserve(observer.handler)
    this.sheetObservers.delete(sheetId)
  }

  private applyYjsDrawingChanges(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
    changedDrawingIds: ReadonlySet<string>,
  ): void {
    const worksheet = this.options.univerAPI
      .getWorkbook(this.options.workbookId)
      ?.getSheetBySheetId(sheetId)
    if (!worksheet) return
    const commandService = worksheet.getInject().get(ICommandService)

    const replay = (operation: IDrawingJsonUndo1, type: DrawingApplyType): void => {
      // Remote state is a mutation, not a local user command. Do not invoke
      // insertImages/updateImages/deleteImages: those check the viewer's edit
      // permission and also add remote changes to Univer's local undo stack.
      commandService.syncExecuteCommand(SetDrawingApplyMutation.id, {
        unitId: this.options.workbookId,
        subUnitId: sheetId,
        op: operation.redo,
        objects: operation.objects,
        type,
      }, { onlyLocal: true, fromCollab: true })
    }

    this.applyingYjsChanges += 1
    try {
      for (const drawingId of changedDrawingIds) {
        const drawing = sheet.getDrawing(drawingId)
        const search = {
          unitId: this.options.workbookId,
          subUnitId: sheetId,
          drawingId,
        }
        const existingImage = this.options.drawingService.getDrawingByParam(search)

        if (drawing) {
          const materialized = this.options.imageStorage
            ? materializeDocumentImageDrawing(
                drawing,
                this.options.imageStorage,
              )
            : normalizeDocumentImageDrawing(drawing)
          // Match the Facade's identity normalization, including copied sheets.
          const renderedDrawing = { ...materialized, ...search }
          if (existingImage) {
            replay(
              this.options.drawingService.getBatchUpdateOp([renderedDrawing]),
              DrawingApplyType.UPDATE,
            )
          } else {
            replay(
              this.options.drawingService.getBatchAddOp([renderedDrawing]) as IDrawingJsonUndo1,
              DrawingApplyType.INSERT,
            )
          }
        } else if (existingImage) {
          replay(
            this.options.drawingService.getBatchRemoveOp([search]) as IDrawingJsonUndo1,
            DrawingApplyType.REMOVE,
          )
        }
      }
    } finally {
      this.applyingYjsChanges -= 1
    }
  }
}

export function createUniverYjsDrawingAdapter(
  options: UniverYjsDrawingAdapterOptions,
): UniverYjsDrawingAdapter {
  return new UniverYjsDrawingAdapter(options)
}
