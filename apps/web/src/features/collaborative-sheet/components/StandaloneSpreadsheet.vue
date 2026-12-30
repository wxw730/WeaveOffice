<script setup lang="ts">
import type { CollaborationPersistenceStatus } from '@weaveoffice/shared'
import { ElButton, ElResult } from 'element-plus'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/result/style/css'

import { getDocumentAccess, type DocumentAccess, type DocumentMemberRole } from '../../auth'
import type { DetailEditorPreparationTiming } from '../../../lib/detail-editor-preparation-timing'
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
  type CollaborativeSpreadsheetInitializationStatus,
} from '../services/create-collaborative-spreadsheet-lifecycle'
import { createStandaloneSpreadsheet } from '../services/create-standalone-spreadsheet'
import {
  createSpreadsheetInitializationPerformanceRecorder,
  publishSpreadsheetInitializationPerformance,
} from '../services/spreadsheet-initialization-performance'
import '../styles/univer.css'
import type { EditorUiMode } from '../../../lib/editor-ui-mode'
import { reloadForCollaborationAccessChange } from '../../../lib/collaboration-access-notice'

const props = defineProps<{
  uiMode?: EditorUiMode
  documentId: string
  access: DocumentAccess | null
  preparationTiming?: DetailEditorPreparationTiming
  shareToken?: string
}>()
const emit = defineEmits<{
  (event: 'uncommitted-edit-change', dirty: boolean): void
  (event: 'access-invalidated'): void
  (event: 'persistence-status', status: CollaborationPersistenceStatus): void
  (event: 'awareness-change', snapshot: CollaborationAwarenessSnapshot): void
  (event: 'document-replaced'): void
}>()

defineExpose({
  getEmployeeProtection() { return lifecycle?.employeeProtection },
  hasUncommittedEdits() { return lifecycle?.hasUncommittedEdits() ?? false },
  async discardPendingEdits(): Promise<boolean> { return (await lifecycle?.discardPendingEdits()) ?? true },
  setLeavePromptVisible(visible: boolean) { lifecycle?.setLeavePromptVisible(visible) },
  recoverPersistence() { lifecycle?.recoverPersistence() },
  async prepareExport(): Promise<string> {
    if (!lifecycle) throw new Error('表格尚未就绪。')
    return lifecycle.prepareExport()
  },
  async createVersionSnapshot(): Promise<Uint8Array | null> {
    return (await lifecycle?.createVersionSnapshot()) ?? null
  },
})

const container = ref<HTMLDivElement | null>(null)
const cellEditing = ref(false)
const initializationError = ref<ErrorPresentation | null>(null)
const initializationStatus = ref<CollaborativeSpreadsheetInitializationStatus>(
  'connecting',
)
const initialized = ref(false)
const documentRole = ref<DocumentMemberRole | null>(null)
const isReadOnly = computed(() => documentRole.value === 'viewer')
const mobileFormulaBar = computed(() => props.uiMode === 'mobile' && !isReadOnly.value)
const initializationMessage = computed(() => {
  switch (initializationStatus.value) {
    case 'syncing':
      return {
        detail: '较大的文档可能需要更长时间，请保持页面打开。',
        title: '协作服务已连接，正在同步文档数据…',
      }
    case 'preparing-editor':
      return {
        detail: '文档数据已就绪，正在创建表格视图。',
        title: '正在初始化表格编辑器…',
      }
    default:
      return {
        detail: '正在建立实时协作连接。',
        title: '正在连接协作服务…',
      }
  }
})

let lifecycle: CollaborativeSpreadsheetLifecycle | null = null
const startCellEditing = (): void => lifecycle?.startCellEditing()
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
    target.closest('[data-u-comp="slide-tab-item"], [role="tab"], [role="slider"]'),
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

const waitForFirstRenderedFrame = (): Promise<void> =>
  new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  })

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

  const initializationPerformance =
    createSpreadsheetInitializationPerformanceRecorder({
      documentId: props.documentId,
      preparation: props.preparationTiming,
      onComplete: publishSpreadsheetInitializationPerformance,
    })

  if (!container.value) {
    initializationError.value = {
      title: '页面初始化失败',
      message: '无法找到表格显示区域，请重新加载页面。',
    }
    return
  }

  try {
    let collaborationUser: CollaborationUserIdentity | undefined
    let collaborationGeneration: number | undefined

    if (import.meta.env.VITE_DISABLE_AUTH === 'true') {
      documentRole.value = 'owner'
    } else {
      const access = props.access
      if (!access || access.document.type !== 'spreadsheet') throw new Error('Missing spreadsheet access context.')
      documentRole.value = access.role
      collaborationUser = {
        id: access.user.userId,
        name: access.user.userName,
      }
      collaborationGeneration = access.document.collaborationGeneration
    }
    initializationPerformance.mark('document-access-ready')

    const initialWorkbookData =
      import.meta.env.VITE_DISABLE_AUTH === 'true' || props.documentId === 'demo'
        ? createDemoWorkbook()
        : createBlankWorkbook(props.documentId)
    const createdLifecycle = await createCollaborativeSpreadsheetLifecycle({
      container: container.value,
      documentId: props.documentId,
      collaborationGeneration,
      authorizationRole: import.meta.env.VITE_DISABLE_AUTH !== 'true' ? documentRole.value : undefined,
      onAccessChanged() {
        emit('access-invalidated')
        reloadForCollaborationAccessChange()
      },
      onCellEditingChange(editing) { cellEditing.value = editing },
      onUncommittedEditChange(dirty) { if (!stopped) emit('uncommitted-edit-change', dirty) },
      getCurrentGeneration: async () =>
        (await getDocumentAccess(props.documentId, props.shareToken)).document
          .collaborationGeneration,
      initialWorkbookData,
      factories: {
        createCollaborationSession: createWebsocketCollaborationSession,
        createSpreadsheetSession: createStandaloneSpreadsheet,
      },
      onAwarenessChange(snapshot) {
        emit('awareness-change', snapshot)
      },
      onInitializationStatus(status) {
        initializationStatus.value = status
        if (status === 'syncing') {
          initializationPerformance.mark('collaboration-connected')
        }
      },
      onDocumentReplaced() {
        emit('document-replaced')
      },
      onPersistenceStatus(status) { emit('persistence-status', status) },
      onPerformanceMilestone(milestone) {
        initializationPerformance.mark(milestone)
      },
      canManagePermissions: documentRole.value === 'owner',
      readOnly: isReadOnly.value,
      uiMode: props.uiMode,
      shareToken: props.shareToken,
      signal: initializationController.signal,
      user: collaborationUser,
    })

    if (stopped) {
      createdLifecycle.dispose()
      return
    }

    lifecycle = createdLifecycle
    initialized.value = true
    if (import.meta.env.VITE_ENABLE_E2E_DRIVER === 'true') {
      window.__COLLABORATIVE_SHEET_E2E__ = createdLifecycle.testDriver
    }
    await waitForFirstRenderedFrame()
    if (!stopped) {
      initializationPerformance.complete()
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

    const isConnectionTimeout =
      error instanceof Error && error.message.includes('连接协作服务器超时')
    const isSynchronizationTimeout =
      error instanceof Error && error.message.includes('文档数据同步超时')
    const collaborationMessage =
      isConnectionTimeout || isSynchronizationTimeout
        ? error.message
        : '加载文档时发生错误，请稍后重试。'
    initializationError.value = toErrorPresentation(error, {
      title: isConnectionTimeout
        ? '协作服务连接失败'
        : isSynchronizationTimeout
          ? '文档同步超时'
          : '文档加载失败',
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
  <section class="standalone-spreadsheet" :class="{ 'standalone-spreadsheet--formula-top': mobileFormulaBar }">
    <button
      v-if="mobileFormulaBar && initialized && !cellEditing"
      class="standalone-spreadsheet__formula-entry"
      type="button"
      @pointerdown.prevent
      @click="startCellEditing"
    >
      <span aria-hidden="true">ƒx</span>
      点击编辑所选单元格
    </button>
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
      v-if="!initialized && !initializationError"
      class="standalone-spreadsheet__loading"
      role="status"
      aria-live="polite"
    >
      <span class="standalone-spreadsheet__loading-spinner" aria-hidden="true" />
      <strong>{{ initializationMessage.title }}</strong>
      <span>{{ initializationMessage.detail }}</span>
    </div>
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

/* Univer uses the same label for the idle and editing buttons. Keep the keyboard shortcut. */
.standalone-spreadsheet__host[data-editor-ui-mode="mobile"] :deep(button[aria-label="打开表格工具"]) {
  display: none;
}

.standalone-spreadsheet--formula-top {
  --formula-row-height: 48px;
}

.standalone-spreadsheet__formula-entry {
  position: absolute;
  inset: 0 0 auto;
  z-index: 1;
  display: flex;
  height: var(--formula-row-height);
  align-items: center;
  gap: 12px;
  padding: 0 14px;
  border: 0;
  border-bottom: 1px solid #e2e8f0;
  background: #fff;
  color: #64748b;
  font-size: 14px;
  touch-action: manipulation;
}

.standalone-spreadsheet__formula-entry span {
  padding-right: 12px;
  border-right: 1px solid #e2e8f0;
  color: #334155;
  font: italic 20px/1 Georgia, serif;
}

/* Reserve one row in the native bar's containing block, above the sheet tabs. */
.standalone-spreadsheet--formula-top :deep([data-u-comp="app-layout"] > section) {
  padding-top: var(--formula-row-height);
}

.standalone-spreadsheet--formula-top :deep([data-u-comp="mobile-formula-bar"][data-expanded="false"]) {
  top: 0;
  bottom: auto !important;
  padding-bottom: 0 !important;
  box-shadow: none;
}

/* The operator strip normally opens above the bottom-docked input. */
.standalone-spreadsheet--formula-top :deep([data-u-comp="formula-bar"][data-expanded="false"] > .univer-bottom-full) {
  top: 100%;
  bottom: auto;
}

.standalone-spreadsheet__host :deep(.univer-bg-gray-50[role='tablist']) {
  background-color: #fff;
}

.standalone-spreadsheet__loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 0.55rem;
  background: #fff;
  color: var(--el-text-color-regular);
  text-align: center;
}

.standalone-spreadsheet__loading strong {
  font-size: 0.95rem;
}

.standalone-spreadsheet__loading > span:last-child {
  color: var(--el-text-color-secondary);
  font-size: 0.8rem;
}

.standalone-spreadsheet__loading-spinner {
  width: 1.6rem;
  height: 1.6rem;
  border: 2px solid var(--el-border-color-light);
  border-top-color: var(--el-color-primary);
  border-radius: 50%;
  animation: standalone-spreadsheet-loading 0.8s linear infinite;
}

@keyframes standalone-spreadsheet-loading {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .standalone-spreadsheet__loading-spinner {
    animation: none;
  }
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
