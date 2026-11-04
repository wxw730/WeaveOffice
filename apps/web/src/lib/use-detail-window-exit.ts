import { nextTick, onBeforeUnmount, ref } from 'vue'

export function tryCloseDetailWindow(target: Pick<Window, 'self' | 'top' | 'close'> = window): void {
  try {
    // An embedded editor must never close the host's tab or navigate its parent.
    if (target.self !== target.top) return
    // Browsers may silently refuse this call. The exited view is already ready;
    // do not infer success from the return value, opener or history length.
    target.close()
  } catch {
    // Some WebViews throw instead of silently refusing. Keep the exited view.
  }
}

interface DetailWindowExitOptions {
  confirmExit(): Promise<boolean>
  releaseSession(): void
  onError(error: unknown): void
}

export function useDetailWindowExit(options: DetailWindowExitOptions) {
  const exited = ref(false)
  const pending = ref(false)
  let generation = 0

  const reset = (): void => {
    generation += 1
    exited.value = false
    pending.value = false
  }

  const exit = async (): Promise<void> => {
    if (pending.value || exited.value) return
    const attempt = ++generation
    pending.value = true
    try {
      if (!await options.confirmExit() || generation !== attempt) return
      options.releaseSession()
      exited.value = true
      // Flush component unmounts first: destroy the editor/session and remove
      // approved leave warnings even if close() is blocked by the browser.
      await nextTick()
      if (generation === attempt) tryCloseDetailWindow()
    } catch (error) {
      if (generation === attempt) options.onError(error)
    } finally {
      if (generation === attempt) pending.value = false
    }
  }

  const reenter = (): void => {
    if (exited.value && !pending.value) window.location.reload()
  }

  onBeforeUnmount(() => { generation += 1 })
  return { exited, pending, exit, reenter, reset }
}
