import { ElMessage, type MessageHandler } from 'element-plus'
import { onBeforeUnmount } from 'vue'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/message/style/css'

import type { ErrorPresentation } from './api-client'

export interface ErrorMessageController {
  close(): void
  show(presentation: ErrorPresentation): void
}

export function useErrorMessage(): ErrorMessageController {
  let activeMessage: MessageHandler | null = null

  function close(): void {
    activeMessage?.close()
    activeMessage = null
  }

  function show(presentation: ErrorPresentation): void {
    close()
    activeMessage = ElMessage({
      type: 'error',
      message: `${presentation.title}：${presentation.message}`,
      duration: 5_000,
      showClose: true,
    })
  }

  onBeforeUnmount(close)

  return { close, show }
}
