import { DOCUMENT_ACCESS_CHANGED_CLOSE_CODE } from '@weaveoffice/shared'

interface AccessChangeProvider {
  shouldConnect: boolean
  disconnect(): void
}

export function createCollaborationAccessChangeHandler(
  provider: AccessChangeProvider,
  onAccessChanged?: () => void,
) {
  let invalidated = false
  return {
    isInvalidated: () => invalidated,
    handle(event: { code: number } | null): boolean {
      if (event?.code !== DOCUMENT_ACCESS_CHANGED_CLOSE_CODE) return false
      if (!invalidated) {
        invalidated = true
        provider.shouldConnect = false
        provider.disconnect()
        onAccessChanged?.()
      }
      return true
    },
  }
}
