import {
  CommandType,
  IUndoRedoService,
  type IDisposable,
} from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'

import type { CollaborativeUndoManager } from '../collaboration'

export interface UniverYjsUndoRedoAdapterOptions {
  collaborativeUndoManager: CollaborativeUndoManager
  canUndoRedo?: () => boolean
  shouldUseNativeUndoRedo?: () => boolean
  univerAPI: FUniver
  workbookId: string
}

/** Routes Univer undo/redo commands to the current client's Yjs history. */
export class UniverYjsUndoRedoAdapter {
  private readonly undoRedoService: IUndoRedoService
  private readonly beforeUndoListener: IDisposable
  private readonly beforeRedoListener: IDisposable
  private readonly commandExecutedListener: IDisposable
  private disposed = false

  constructor(options: UniverYjsUndoRedoAdapterOptions) {
    const worksheet = options.univerAPI
      .getWorkbook(options.workbookId)
      ?.getSheets()[0]

    if (!worksheet) {
      throw new Error('Cannot initialize collaborative undo without a sheet.')
    }

    this.undoRedoService = worksheet.getInject().get(IUndoRedoService)
    this.beforeUndoListener = options.univerAPI.addEvent(
      options.univerAPI.Event.BeforeUndo,
      (event) => {
        if (options.canUndoRedo?.() === false) { event.cancel = true; return }
        if (options.shouldUseNativeUndoRedo?.()) {
          return
        }

        event.cancel = true
        if (options.collaborativeUndoManager.undo()) {
          this.undoRedoService.popUndoToRedo()
        }
      },
    )
    this.beforeRedoListener = options.univerAPI.addEvent(
      options.univerAPI.Event.BeforeRedo,
      (event) => {
        if (options.canUndoRedo?.() === false) { event.cancel = true; return }
        if (options.shouldUseNativeUndoRedo?.()) {
          return
        }

        event.cancel = true
        if (options.collaborativeUndoManager.redo()) {
          this.undoRedoService.popRedoToUndo()
        }
      },
    )
    this.commandExecutedListener = options.univerAPI.addEvent(
      options.univerAPI.Event.CommandExecuted,
      (event) => {
        if (
          !this.disposed &&
          event.type === CommandType.COMMAND &&
          event.options?.onlyLocal !== true &&
          event.options?.fromCollab !== true
        ) {
          options.collaborativeUndoManager.stopCapturing()
        }
      },
    )
  }

  dispose(): void {
    if (this.disposed) {
      return
    }

    this.disposed = true
    this.commandExecutedListener.dispose()
    this.beforeRedoListener.dispose()
    this.beforeUndoListener.dispose()
  }
}

export function createUniverYjsUndoRedoAdapter(
  options: UniverYjsUndoRedoAdapterOptions,
): UniverYjsUndoRedoAdapter {
  return new UniverYjsUndoRedoAdapter(options)
}
