import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import type { CollaborationPersistenceStatus } from '@weaveoffice/shared'
import type { RoomIdleTimeoutController } from './room-idle-timeout'

export function usePersistenceSuspension(
  idle: RoomIdleTimeoutController,
  onRecovered: () => void,
  pendingEdit?: {
    hasChanges(): boolean
    discard(): Promise<boolean>
  },
) {
  const status = ref<CollaborationPersistenceStatus>('healthy')
  const forcedReload = ref(false)
  const paused = computed(() => status.value !== 'healthy')
  const needsWarning = computed(() => !forcedReload.value && (paused.value || pendingEdit?.hasChanges() === true))
  const confirmLeave = async (): Promise<boolean> => {
    if (forcedReload.value) return true
    const draft = pendingEdit?.hasChanges() === true
    if (!paused.value && !draft) return true
    const message = [
      draft ? '当前单元格有未提交修改，离开将放弃这些修改。' : '',
      paused.value ? '文档有未保存修改。若所有人离开，未保存修改将被丢弃，可能无法恢复。建议先复制重要内容备份。' : '',
      '确定放弃并离开吗？（取消可继续编辑）',
    ].filter(Boolean).join('\n')
    if (!window.confirm(message)) return false
    // Never submit on behalf of the user, including when navigating to another document.
    return !draft || (await pendingEdit?.discard()) === true
  }
  const beforeUnload = (event: BeforeUnloadEvent): void => {
    if (forcedReload.value || (!paused.value && !pendingEdit?.hasChanges())) return
    event.preventDefault()
    event.returnValue = ''
  }
  onBeforeRouteLeave(confirmLeave)
  onBeforeRouteUpdate(confirmLeave)
  watch(needsWarning, (needed) => {
    if (needed) window.addEventListener('beforeunload', beforeUnload)
    else window.removeEventListener('beforeunload', beforeUnload)
  }, { immediate: true, flush: 'sync' })
  onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
  return {
    status, paused, confirmLeave,
    reset() { status.value = 'healthy'; forcedReload.value = false },
    // Permission revocation / recovery must discard the obsolete client model,
    // not be trapped by a leave warning or replay its draft under a new grant.
    allowRequiredReload() { forcedReload.value = true },
    update(next: CollaborationPersistenceStatus) {
      const wasPaused = paused.value
      status.value = next
      if (next !== 'healthy') idle.stop()
      else if (wasPaused) {
        // Recreate the client Y.Doc to drop input rejected during the failure
        // notification race; otherwise missing Yjs clocks can fork later edits.
        idle.restart()
        forcedReload.value = true
        onRecovered()
      }
    },
  }
}
