import type { DocumentType } from '@weaveoffice/shared'
import type { DocumentAccess } from '../features/auth/auth-client.js'
import type { DetailEditorPreparationTiming } from './detail-editor-preparation-timing.js'
export type { DetailEditorPreparationTiming } from './detail-editor-preparation-timing.js'

export class EditorResourceLoadError extends Error {
  constructor() {
    super('无法加载编辑器资源，请重新加载页面。')
    this.name = 'EditorResourceLoadError'
  }
}

// Dynamic imports cannot be cancelled. Observe both outcomes immediately and
// race waiting against cancellation, without caching access or failed imports.
function waitUnlessAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'))
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException('Aborted', 'AbortError'))
    signal.addEventListener('abort', abort, { once: true })
    promise.then(
      value => { signal.removeEventListener('abort', abort); resolve(value) },
      error => { signal.removeEventListener('abort', abort); reject(error) },
    )
  })
}

export async function prepareDetailEditor<T>(options: {
  loadAccess(signal: AbortSignal): Promise<DocumentAccess | null>
  loadEditor(): Promise<T>
  expectedType: DocumentType
  signal: AbortSignal
  now?: () => number
}): Promise<{ access: DocumentAccess | null; editor: T | null; timing: DetailEditorPreparationTiming }> {
  const { signal } = options
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
  const now = options.now ?? (() => performance.now())
  const startedAt = now()
  // Dispatch the permission request before resource parsing can occupy the main
  // thread. Neither resource loading nor its module evaluation mounts an editor.
  const accessPromise = Promise.resolve().then(() => options.loadAccess(signal))
  const editorPromise = Promise.resolve().then(options.loadEditor).then(
    editor => ({ ok: true as const, editor, elapsedMs: now() - startedAt }),
    () => ({ ok: false as const }),
  )
  const access = await waitUnlessAborted(accessPromise, signal)
  const documentAccessMs = now() - startedAt
  // A denial wins over a resource failure. A type redirect must not wait for an
  // unrelated editor download; its late result is already safely observed.
  if (access && access.document.type !== options.expectedType) {
    return { access, editor: null, timing: { startedAt, documentAccessMs, editorResourcesMs: 0, totalMs: now() - startedAt } }
  }
  const result = await waitUnlessAborted(editorPromise, signal)
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
  if (!result.ok) throw new EditorResourceLoadError()
  return {
    access, editor: result.editor,
    timing: { startedAt, documentAccessMs, editorResourcesMs: result.elapsedMs, totalMs: now() - startedAt },
  }
}
