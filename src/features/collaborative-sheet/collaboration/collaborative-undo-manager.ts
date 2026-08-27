import * as Y from 'yjs'

export interface CollaborativeUndoManagerOptions {
  captureTimeout?: number
  trackedOrigins: Iterable<unknown>
}

/** Tracks only transactions created by this client; remote updates stay untouched. */
export class CollaborativeUndoManager {
  private readonly manager: Y.UndoManager
  private disposed = false

  constructor(document: Y.Doc, options: CollaborativeUndoManagerOptions) {
    const trackedOrigins = new Set(options.trackedOrigins)

    if (trackedOrigins.size === 0) {
      throw new Error('Collaborative undo requires at least one local origin.')
    }

    this.manager = new Y.UndoManager(document, {
      captureTimeout: options.captureTimeout ?? 500,
      trackedOrigins,
    })
  }

  canUndo(): boolean {
    return !this.disposed && this.manager.canUndo()
  }

  canRedo(): boolean {
    return !this.disposed && this.manager.canRedo()
  }

  getUndoDepth(): number {
    return this.disposed ? 0 : this.manager.undoStack.length
  }

  getRedoDepth(): number {
    return this.disposed ? 0 : this.manager.redoStack.length
  }

  undo(): boolean {
    return !this.disposed && this.manager.undo() !== null
  }

  redo(): boolean {
    return !this.disposed && this.manager.redo() !== null
  }

  stopCapturing(): void {
    if (!this.disposed) {
      this.manager.stopCapturing()
    }
  }

  clear(): void {
    if (!this.disposed) {
      this.manager.clear()
    }
  }

  dispose(): void {
    if (this.disposed) {
      return
    }

    this.disposed = true
    this.manager.destroy()
  }
}

export function createCollaborativeUndoManager(
  document: Y.Doc,
  options: CollaborativeUndoManagerOptions,
): CollaborativeUndoManager {
  return new CollaborativeUndoManager(document, options)
}
