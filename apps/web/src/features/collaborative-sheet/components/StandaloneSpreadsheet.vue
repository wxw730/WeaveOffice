<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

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
import CollaborationPresenceBar from './CollaborationPresenceBar.vue'
import '../styles/univer.css'

const props = defineProps<{
  documentId: string
  shareToken?: string
}>()
const emit = defineEmits<{
  (event: 'document-title-change', title: string): void
}>()

const container = ref<HTMLDivElement | null>(null)
const initializationError = ref<ErrorPresentation | null>(null)
const documentRole = ref<DocumentMemberRole | null>(null)
const isReadOnly = computed(() => documentRole.value === 'viewer')
const awarenessSnapshot = ref<CollaborationAwarenessSnapshot>({
  connections: [],
  connectionStatus: 'connecting',
  users: [],
})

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
        awarenessSnapshot.value = snapshot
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
    awarenessSnapshot.value = {
      connections: [],
      connectionStatus: 'disconnected',
      users: [],
    }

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
    <CollaborationPresenceBar
      :read-only="isReadOnly"
      :snapshot="awarenessSnapshot"
    />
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
    <div v-if="initializationError" class="standalone-spreadsheet__error" role="alert">
      <span class="standalone-spreadsheet__error-icon" aria-hidden="true">!</span>
      <h2>{{ initializationError.title }}</h2>
      <p>{{ initializationError.message }}</p>
      <div class="standalone-spreadsheet__error-actions">
        <RouterLink to="/">返回文档列表</RouterLink>
        <button type="button" @click="reloadPage">重新加载</button>
      </div>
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

.standalone-spreadsheet__error {
  position: absolute;
  inset: 1rem;
  display: grid;
  align-content: center;
  justify-items: center;
  place-items: center;
  padding: 1rem;
  border: 1px solid #fecaca;
  border-radius: 0.75rem;
  color: #991b1b;
  background: rgb(254 242 242 / 92%);
  text-align: center;
}

.standalone-spreadsheet__error-icon {
  display: grid;
  width: 2.5rem;
  height: 2.5rem;
  place-items: center;
  border-radius: 50%;
  color: #fff;
  background: #dc2626;
  font-size: 1.35rem;
  font-weight: 900;
}

.standalone-spreadsheet__error h2,
.standalone-spreadsheet__error p {
  margin: 0;
}

.standalone-spreadsheet__error h2 {
  margin-top: 0.85rem;
  color: #7f1d1d;
  font-size: 1.25rem;
}

.standalone-spreadsheet__error p {
  max-width: 34rem;
  margin-top: 0.45rem;
  line-height: 1.6;
}

.standalone-spreadsheet__error-actions {
  display: flex;
  gap: 0.75rem;
  margin-top: 1.1rem;
}

.standalone-spreadsheet__error-actions a,
.standalone-spreadsheet__error-actions button {
  min-height: 2.4rem;
  padding: 0 1rem;
  border: 1px solid #fecaca;
  border-radius: 0.6rem;
  color: #991b1b;
  background: #fff;
  cursor: pointer;
  font-weight: 750;
  line-height: 2.4rem;
  text-decoration: none;
}
</style>
