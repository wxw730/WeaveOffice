export interface ReservedDocumentWindow {
  open(href: string): boolean
  cancel(): void
}

/** Reserve during the user gesture so a slow create/import cannot lose popup permission. */
export function reserveDocumentWindow(): ReservedDocumentWindow {
  let target: Window | null = null

  const closePendingWindow = (): void => {
    try {
      target?.close()
    } catch {
      // The browser may already have closed or detached the temporary window.
    }
    target = null
  }

  try {
    target = window.open('about:blank', '_blank')
    if (target) {
      // Keep the handle only for this pending operation; the child cannot control the list.
      target.opener = null
      target.document.title = '正在准备文档…'
      target.document.body.textContent = '正在准备文档，请稍候…'
    }
  } catch {
    closePendingWindow()
  }

  return {
    open(href) {
      if (!target) return false
      try {
        if (target.closed) {
          target = null
          return false
        }
        target.location.replace(href)
        // Once handed to the editor, leaving the list must not close this window.
        target = null
        return true
      } catch {
        closePendingWindow()
        return false
      }
    },
    cancel: closePendingWindow,
  }
}
