import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import type { CollaborationPersistenceStatus } from '@weaveoffice/shared'
import type { RoomIdleTimeoutController } from './room-idle-timeout'

export function usePersistenceSuspension(idle: RoomIdleTimeoutController, onRecovered: () => void) {
  const status = ref<CollaborationPersistenceStatus>('healthy')
  const paused = computed(() => status.value !== 'healthy')
  const confirmLeave = (): boolean => !paused.value || window.confirm(
    '文档有未保存修改。若所有人离开，未保存修改将被丢弃，可能无法恢复。建议先复制重要内容备份。确定退出吗？',
  )
  const beforeUnload = (event: BeforeUnloadEvent): void => {
    if (!paused.value) return
    event.preventDefault()
    event.returnValue = ''
  }
  onBeforeRouteLeave(confirmLeave)
  onBeforeRouteUpdate(confirmLeave)
  onMounted(() => window.addEventListener('beforeunload', beforeUnload))
  onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
  return {
    status, paused,
    reset() { status.value = 'healthy' },
    update(next: CollaborationPersistenceStatus) {
      const wasPaused = paused.value
      status.value = next
      if (next !== 'healthy') idle.stop()
      else if (wasPaused) {
        // Recreate the client Y.Doc to drop input rejected during the failure
        // notification race; otherwise missing Yjs clocks can fork later edits.
        idle.restart()
        onRecovered()
      }
    },
  }
}
