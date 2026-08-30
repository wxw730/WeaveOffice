<script setup lang="ts">
import { ElButton, ElResult } from 'element-plus'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/result/style/css'

import { getDocumentAccess, type DocumentMemberRole } from '../../auth'
import {
  toErrorPresentation,
  type ErrorPresentation,
} from '../../../lib/api-client'
import {
  createWebsocketCollaborationSession,
  type CollaborationAwarenessSnapshot,
  type CollaborationUserIdentity,
} from '../collaboration'
import { createBlankWorkbook } from '../data/blank-workbook'
import { createDemoWorkbook } from '../data/demo-workbook'
import {
  createCollaborativeSpreadsheetLifecycle,
  type CollaborativeSpreadsheetLifecycle,
} from '../services/create-collaborative-spreadsheet-lifecycle'
import { createStandaloneSpreadsheet } from '../services/create-standalone-spreadsheet'
import '../styles/univer.css'

const props = defineProps<{
  documentId: string
  shareToken?: string
}>()
const emit = defineEmits<{
  (event: 'awareness-change', snapshot: CollaborationAwarenessSnapshot): void
  (event: 'document-title-change', title: string): void
  (event: 'read-only-change', readOnly: boolean): void
}>()

const container = ref<HTMLDivElement | null>(null)
const initializationError = ref<ErrorPresentation | null>(null)
const documentRole = ref<DocumentMemberRole | null>(null)
const isReadOnly = computed(() => documentRole.value === 'viewer')

let lifecycle: CollaborativeSpreadsheetLifecycle | null = null
let stopped = false
const initializationController = new AbortController()

const clearBrowserTestDriver = (): void => {
  if (
    lifecycle &&
    window.__COLLABORATIVE_SHEET_E2E__ === lifecycle.testDriver
  ) {
    delete window.__COLLABORATIVE_SHEET_E2E__
  }
}

const disposePageSession = (): void => {
  if (stopped) {
    return
  }

  stopped = true
  initializationController.abort()
  clearBrowserTestDriver()
  lifecycle?.dispose()
  lifecycle = null
}

const handlePageHide = (event: PageTransitionEvent): void => {
  if (!event.persisted) {
    disposePageSession()
  }
}

const reloadPage = (): void => {
  window.location.reload()
}

const stopReadOnlyInteraction = (event: Event): void => {
  if (!isReadOnly.value) {
    return
  }

  event.preventDefault()
  event.stopImmediatePropagation()
}

const isReadOnlyNavigationTarget = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  Boolean(
    target.closest('[data-u-comp="slide-tab-item"], [role="slider"]'),
  )

const isCanvasScrollbarPointer = (event: PointerEvent): boolean => {
  if (!(event.target instanceof HTMLCanvasElement)) {
    return false
  }

  const rect = event.target.getBoundingClientRect()
  const scrollbarHitArea = 20
  return (
    event.clientX >= rect.right - scrollbarHitArea ||
    event.clientY >= rect.bottom - scrollbarHitArea
  )
}

const handleReadOnlyClick = (event: MouseEvent): void => {
  if (isReadOnlyNavigationTarget(event.target)) {
    return
  }

  stopReadOnlyInteraction(event)
}

const handleReadOnlyPointerDown = (event: PointerEvent): void => {
  if (
    isReadOnlyNavigationTarget(event.target) ||
    isCanvasScrollbarPointer(event)
  ) {
    return
  }

  stopReadOnlyInteraction(event)
}

onMounted(async () => {
  window.addEventListener('pagehide', handlePageHide)

  if (!container.value) {
    initializationError.value = {
      title: '页面初始化失败',
      message: '无法找到表格显示区域，请重新加载页面。',
    }
    return
  }

  try {
    let collaborationUser: CollaborationUserIdentity | undefined

    if (import.meta.env.VITE_DISABLE_AUTH === 'true') {
      documentRole.value = 'owner'
    } else {
      const access = await getDocumentAccess(props.documentId, props.shareToken)
      documentRole.value = access.role
      emit('document-title-change', access.document.title)
      collaborationUser = {
        id: access.user.id,
        name: access.user.displayName,
      }
    }
    emit('read-only-change', isReadOnly.value)

    const initialWorkbookData =
      import.meta.env.VITE_DISABLE_AUTH === 'true' || props.documentId === 'demo'
        ? createDemoWorkbook()
        : createBlankWorkbook(props.documentId)
    const createdLifecycle = await createCollaborativeSpreadsheetLifecycle({
      container: container.value,
      documentId: props.documentId,
      initialWorkbookData,
      factories: {
        createCollaborationSession: createWebsocketCollaborationSession,
        createSpreadsheetSession: createStandaloneSpreadsheet,
      },
      onAwarenessChange(snapshot) {
        emit('awareness-change', snapshot)
      },
      readOnly: isReadOnly.value,
      shareToken: props.shareToken,
      signal: initializationController.signal,
      user: collaborationUser,
    })

    if (stopped) {
      createdLifecycle.dispose()
      return
    }

    lifecycle = createdLifecycle
    if (import.meta.env.VITE_ENABLE_E2E_DRIVER === 'true') {
      window.__COLLABORATIVE_SHEET_E2E__ = createdLifecycle.testDriver
    }
  } catch (error) {
    console.error('Collaborative spreadsheet initialization failed.', error)
    emit('awareness-change', {
      connections: [],
      connectionStatus: 'disconnected',
      users: [],
    })

    if (initializationController.signal.aborted) {
      return
    }

    const isCollaborationTimeout =
      error instanceof Error && error.message.includes('连接协作服务器超时')
    const collaborationMessage =
      isCollaborationTimeout
        ? error.message
        : '加载文档时发生错误，请稍后重试。'
    initializationError.value = toErrorPresentation(error, {
      title: isCollaborationTimeout ? '协作服务连接失败' : '文档加载失败',
      message: collaborationMessage,
    })
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('pagehide', handlePageHide)
  disposePageSession()
})
</script>

<template>
  <section class="standalone-spreadsheet">
    <div
      ref="container"
      class="standalone-spreadsheet__host"
      :class="{ 'standalone-spreadsheet__host--readonly': isReadOnly }"
      @beforeinput.capture="stopReadOnlyInteraction"
      @click.capture="handleReadOnlyClick"
      @contextmenu.capture="stopReadOnlyInteraction"
      @cut.capture="stopReadOnlyInteraction"
      @dblclick.capture="stopReadOnlyInteraction"
      @drop.capture="stopReadOnlyInteraction"
      @keydown.capture="stopReadOnlyInteraction"
      @paste.capture="stopReadOnlyInteraction"
      @pointerdown.capture="handleReadOnlyPointerDown"
    />
    <div
      v-if="initializationError"
      class="standalone-spreadsheet__error"
      role="alert"
    >
      <el-result
        icon="error"
        :title="initializationError.title"
        :sub-title="initializationError.message"
      >
        <template #extra>
          <div class="standalone-spreadsheet__error-actions">
            <RouterLink to="/">
              <el-button>返回文档列表</el-button>
            </RouterLink>
            <el-button type="primary" @click="reloadPage">重新加载</el-button>
          </div>
        </template>
      </el-result>
    </div>
  </section>
</template>

<style scoped>
.standalone-spreadsheet {
  position: relative;
  display: flex;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
}

.standalone-spreadsheet__host {
  min-height: 0;
  flex: 1;
}

.standalone-spreadsheet__host--readonly {
  user-select: none;
}

.standalone-spreadsheet__host :deep(.univer-bg-gray-50[role='tablist']) {
  background-color: #fff;
}

.standalone-spreadsheet__error {
  position: absolute;
  inset: 1rem;
  overflow: auto;
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--el-border-radius-base);
  background: rgb(255 255 255 / 96%);
}

.standalone-spreadsheet__error-actions {
  display: flex;
  gap: 0.75rem;
}
</style>
