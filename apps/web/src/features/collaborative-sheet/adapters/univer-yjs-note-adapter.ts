import { ICommandService, type IDisposable } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import {
  RemoveNoteMutation,
  SheetsNoteModel,
  UpdateNoteMutation,
  type ISheetNote,
} from '@univerjs/sheets-note'
import type * as Y from 'yjs'

import type {
  CollaborationUserIdentity,
  CollaborativeSpreadsheetNote,
  CollaborativeSpreadsheetNoteAuthor,
  LocalCollaborativeSheet,
  LocalCollaborativeWorkbook,
} from '../collaboration'
import type { UniverYjsRemoteApplyGuard } from './univer-yjs-remote-apply-guard'

const DEFAULT_NOTE_WIDTH = 160
const DEFAULT_NOTE_HEIGHT = 72

interface SheetNoteObservers {
  disposeMoves: () => void
  columnOrderHandler: (
    event: Y.YArrayEvent<string>,
    transaction: Y.Transaction,
  ) => void
  notesHandler: (
    event: Y.YMapEvent<CollaborativeSpreadsheetNote>,
    transaction: Y.Transaction,
  ) => void
  rowOrderHandler: (
    event: Y.YArrayEvent<string>,
    transaction: Y.Transaction,
  ) => void
  sheet: LocalCollaborativeSheet
}

interface NativeNoteTarget {
  col: number
  note: ISheetNote
  row: number
  sheetId: string
  unitId: string
}

interface NativeNoteRemovalTarget {
  col?: number
  noteId?: string
  row?: number
  sheetId: string
  unitId: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0
}

function isPositiveDimension(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= 10_000
  )
}

function toNativeNoteTarget(value: unknown): NativeNoteTarget | undefined {
  if (
    !isRecord(value) ||
    typeof value.unitId !== 'string' ||
    typeof value.sheetId !== 'string' ||
    !isNonNegativeInteger(value.row) ||
    !isNonNegativeInteger(value.col) ||
    !isRecord(value.note) ||
    typeof value.note.id !== 'string' ||
    value.note.id.length === 0 ||
    typeof value.note.note !== 'string'
  ) {
    return undefined
  }

  return {
    col: value.col,
    note: {
      id: value.note.id,
      row: value.row,
      col: value.col,
      note: value.note.note,
      width: isPositiveDimension(value.note.width)
        ? value.note.width
        : DEFAULT_NOTE_WIDTH,
      height: isPositiveDimension(value.note.height)
        ? value.note.height
        : DEFAULT_NOTE_HEIGHT,
      ...(value.note.show === true ? { show: true } : {}),
    },
    row: value.row,
    sheetId: value.sheetId,
    unitId: value.unitId,
  }
}

function toNativeNoteRemovalTarget(
  value: unknown,
): NativeNoteRemovalTarget | undefined {
  if (
    !isRecord(value) ||
    typeof value.unitId !== 'string' ||
    typeof value.sheetId !== 'string'
  ) {
    return undefined
  }

  const noteId = typeof value.noteId === 'string' ? value.noteId : undefined
  const row = isNonNegativeInteger(value.row) ? value.row : undefined
  const col = isNonNegativeInteger(value.col) ? value.col : undefined

  return noteId || (row !== undefined && col !== undefined)
    ? { unitId: value.unitId, sheetId: value.sheetId, noteId, row, col }
    : undefined
}

function sanitizeAuthor(
  value: unknown,
): CollaborativeSpreadsheetNoteAuthor | undefined {
  if (
    !isRecord(value) ||
    typeof value.userId !== 'string' ||
    value.userId.length === 0 ||
    value.userId.length > 128 ||
    typeof value.userName !== 'string' ||
    value.userName.length === 0 ||
    value.userName.length > 120
  ) {
    return undefined
  }

  return { userId: value.userId, userName: value.userName }
}

function sanitizeCollaborativeNote(
  value: unknown,
): CollaborativeSpreadsheetNote | undefined {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    value.id.length === 0 ||
    value.id.length > 128 ||
    typeof value.content !== 'string' ||
    !isPositiveDimension(value.width) ||
    !isPositiveDimension(value.height) ||
    typeof value.createdAt !== 'number' ||
    !Number.isFinite(value.createdAt) ||
    value.createdAt < 0 ||
    typeof value.updatedAt !== 'number' ||
    !Number.isFinite(value.updatedAt) ||
    value.updatedAt < 0
  ) {
    return undefined
  }

  const createdBy = sanitizeAuthor(value.createdBy)
  const updatedBy = sanitizeAuthor(value.updatedBy)

  return createdBy && updatedBy
    ? {
        id: value.id,
        content: value.content,
        width: value.width,
        height: value.height,
        createdAt: value.createdAt,
        createdBy,
        updatedAt: value.updatedAt,
        updatedBy,
      }
    : undefined
}

function isNativeNoteEqual(
  nativeNote: ISheetNote | null | undefined | void,
  collaborativeNote: CollaborativeSpreadsheetNote,
): boolean {
  return Boolean(
    nativeNote &&
      nativeNote.id === collaborativeNote.id &&
      nativeNote.note === collaborativeNote.content &&
      nativeNote.width === collaborativeNote.width &&
      nativeNote.height === collaborativeNote.height,
  )
}

export interface UniverYjsNoteAdapterOptions {
  collaborativeWorkbook: LocalCollaborativeWorkbook
  remoteApplyGuard: UniverYjsRemoteApplyGuard
  univerAPI: FUniver
  user?: CollaborationUserIdentity
  workbookId: string
}

/** Synchronizes Univer cell notes with stable-cell Yjs records. */
export class UniverYjsNoteAdapter {
  private readonly localOrigin = Symbol('univer-local-note')
  private readonly actor: CollaborativeSpreadsheetNoteAuthor
  private readonly commandExecutedListener: IDisposable
  private readonly pendingReconciliations = new Set<string>()
  private readonly sheetObservers = new Map<string, SheetNoteObservers>()
  private readonly sheetsObserver: (
    event: Y.YMapEvent<Y.Map<unknown>>,
  ) => void
  private disposed = false

  constructor(private readonly options: UniverYjsNoteAdapterOptions) {
    this.actor = {
      userId: options.user?.id ?? 'local-user',
      userName: options.user?.name ?? '本地用户',
    }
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
          this.disposed ||
          this.options.remoteApplyGuard.isApplying ||
          event.options?.fromCollab === true
        ) {
          return
        }

        if (event.id === UpdateNoteMutation.id) {
          const target = toNativeNoteTarget(event.params as unknown)
          if (target) {
            this.persistNativeNote(target)
          }
        } else if (event.id === RemoveNoteMutation.id) {
          const target = toNativeNoteRemovalTarget(event.params as unknown)
          if (target) {
            this.removeCollaborativeNote(target)
          }
        }
      },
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

    for (const sheetId of [...this.sheetObservers.keys()]) {
      this.detachSheetObserver(sheetId)
    }
  }

  private persistNativeNote(target: NativeNoteTarget): void {
    if (target.unitId !== this.options.workbookId) {
      return
    }

    const sheet = this.options.collaborativeWorkbook.getSheet(target.sheetId)
    if (!sheet) {
      return
    }

    const previous = sheet.getNote(target.row, target.col)
    const now = Date.now()
    const note: CollaborativeSpreadsheetNote = {
      id: target.note.id,
      content: target.note.note,
      width: target.note.width,
      height: target.note.height,
      createdAt: previous?.createdAt ?? now,
      createdBy: previous?.createdBy ?? this.actor,
      updatedAt: now,
      updatedBy: this.actor,
    }

    this.options.collaborativeWorkbook.document.transact(() => {
      sheet.setNote(target.row, target.col, note)
    }, this.localOrigin)
  }

  private removeCollaborativeNote(target: NativeNoteRemovalTarget): void {
    if (target.unitId !== this.options.workbookId) {
      return
    }

    const sheet = this.options.collaborativeWorkbook.getSheet(target.sheetId)
    if (!sheet) {
      return
    }

    this.options.collaborativeWorkbook.document.transact(() => {
      if (target.noteId) {
        sheet.deleteNoteById(target.noteId)
      } else if (target.row !== undefined && target.col !== undefined) {
        sheet.deleteNote(target.row, target.col)
      }
    }, this.localOrigin)
  }

  private refreshSheetObserver(sheetId: string): void {
    this.detachSheetObserver(sheetId)
    const sheet = this.options.collaborativeWorkbook.getSheet(sheetId)
    if (!sheet) {
      return
    }

    const notesHandler: SheetNoteObservers['notesHandler'] = (
      _event,
      transaction,
    ) => {
      if (transaction.origin !== this.localOrigin) {
        this.reconcileSheet(sheetId, sheet)
      }
    }
    const scheduleReconciliation = (
      _event: unknown,
      transaction: Y.Transaction,
    ) => {
      if (transaction.origin !== this.localOrigin) {
        this.scheduleReconciliation(sheetId, sheet)
      }
    }
    const rowOrderHandler: SheetNoteObservers['rowOrderHandler'] =
      scheduleReconciliation
    const columnOrderHandler: SheetNoteObservers['columnOrderHandler'] =
      scheduleReconciliation

    sheet.notes.observe(notesHandler)
    sheet.rowOrder.observe(rowOrderHandler)
    sheet.columnOrder.observe(columnOrderHandler)
    this.sheetObservers.set(sheetId, {
      disposeMoves: sheet.observeDimensionMoves(transaction => scheduleReconciliation(undefined, transaction)),
      sheet,
      notesHandler,
      rowOrderHandler,
      columnOrderHandler,
    })
    this.reconcileSheet(sheetId, sheet)
  }

  private detachSheetObserver(sheetId: string): void {
    const observers = this.sheetObservers.get(sheetId)
    if (!observers) {
      return
    }

    observers.sheet.notes.unobserve(observers.notesHandler)
    observers.disposeMoves()
    observers.sheet.rowOrder.unobserve(observers.rowOrderHandler)
    observers.sheet.columnOrder.unobserve(observers.columnOrderHandler)
    this.sheetObservers.delete(sheetId)
  }

  private scheduleReconciliation(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
  ): void {
    if (this.pendingReconciliations.has(sheetId)) {
      return
    }

    this.pendingReconciliations.add(sheetId)
    queueMicrotask(() => {
      this.pendingReconciliations.delete(sheetId)
      if (!this.disposed && this.sheetObservers.get(sheetId)?.sheet === sheet) {
        this.reconcileSheet(sheetId, sheet)
      }
    })
  }

  private reconcileSheet(
    sheetId: string,
    sheet: LocalCollaborativeSheet,
  ): void {
    if (this.disposed) {
      return
    }

    const worksheet = this.options.univerAPI
      .getWorkbook(this.options.workbookId)
      ?.getSheetBySheetId(sheetId)
    if (!worksheet) {
      return
    }

    const injector = worksheet.getInject()
    const commandService = injector.get(ICommandService)
    const noteModel = injector.get(SheetsNoteModel)
    const desiredByCell = new Map<
      string,
      { row: number; col: number; note: CollaborativeSpreadsheetNote }
    >()

    for (const entry of sheet.getNoteEntries()) {
      const note = sanitizeCollaborativeNote(entry.note)
      if (note) {
        desiredByCell.set(`${entry.row}:${entry.column}`, {
          row: entry.row,
          col: entry.column,
          note,
        })
      }
    }

    this.options.remoteApplyGuard.run(() => {
      const currentNotes = [
        ...(noteModel.getSheetNotes(this.options.workbookId, sheetId)?.values() ??
          []),
      ]

      for (const current of currentNotes) {
        const desired = desiredByCell.get(`${current.row}:${current.col}`)
        if (!desired || desired.note.id !== current.id) {
          commandService.syncExecuteCommand(
            RemoveNoteMutation.id,
            {
              unitId: this.options.workbookId,
              sheetId,
              noteId: current.id,
            },
            { onlyLocal: true, fromCollab: true },
          )
        }
      }

      for (const { row, col, note } of desiredByCell.values()) {
        const current = noteModel.getNote(this.options.workbookId, sheetId, {
          row,
          col,
        })
        if (isNativeNoteEqual(current, note)) {
          continue
        }

        commandService.syncExecuteCommand(
          UpdateNoteMutation.id,
          {
            unitId: this.options.workbookId,
            sheetId,
            row,
            col,
            note: {
              id: note.id,
              row,
              col,
              note: note.content,
              width: note.width,
              height: note.height,
              ...(current?.show === true ? { show: true } : {}),
            },
          },
          { onlyLocal: true, fromCollab: true },
        )
      }
    })
  }
}

export function createUniverYjsNoteAdapter(
  options: UniverYjsNoteAdapterOptions,
): UniverYjsNoteAdapter {
  return new UniverYjsNoteAdapter(options)
}
