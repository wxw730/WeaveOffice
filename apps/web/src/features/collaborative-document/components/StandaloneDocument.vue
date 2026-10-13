<script setup lang="ts">
import type { CollaborationPersistenceStatus } from '@weaveoffice/shared'
import { ElButton, ElResult } from 'element-plus'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/result/style/css'

import type {
  CollaborationAwarenessSnapshot,
  CollaborationInitialSyncStatus,
  CollaborationUserIdentity,
} from '../../collaborative-sheet/collaboration'
import {
  toErrorPresentation,
  type ErrorPresentation,
} from '../../../lib/api-client'
import { createWebsocketDocumentSession } from '../collaboration'
import { createBlankDocument } from '../data/blank-document'
import {
  createStandaloneDocument,
  type StandaloneDocumentSession,
} from '../services/create-standalone-document'
import '../styles/univer-document.css'
import type { EditorUiMode } from '../../../lib/editor-ui-mode'
import { reloadForCollaborationAccessChange } from '../../../lib/collaboration-access-notice'

const props = defineProps<{
  uiMode?: EditorUiMode
  collaborationGeneration: number
  documentId: string
  documentTitle: string
  readOnly?: boolean
  authorizationRole?: 'owner' | 'editor' | 'viewer'
  shareToken?: string
  user?: CollaborationUserIdentity
}>()
const emit = defineEmits<{
  (event: 'persistence-status', status: CollaborationPersistenceStatus): void
  (event: 'awareness-change', snapshot: CollaborationAwarenessSnapshot): void
  (event: 'document-replaced'): void
}>()

defineExpose({
  recoverPersistence() { documentSession?.recoverPersistence() },
  async prepareExport(): Promise<string> {
    if (!documentSession || !initialized.value || editingPaused.value || composing.value) throw new Error('文档尚未就绪，或正在输入，请完成输入后导出。')
    // Native document edits are synchronous. Let command microtasks finish first.
    await Promise.resolve()
    if (!documentSession || disposed) throw new Error('文档已关闭。')
    return documentSession.prepareExport()
  },
  createVersionSnapshot(): Uint8Array | null {
    return errorPresentation.value ? null : documentSession?.encodeSnapshot() ?? null
  },
})

const container = ref<HTMLDivElement | null>(null)
const errorPresentation = ref<ErrorPresentation | null>(null)
const syncStatus = ref<CollaborationInitialSyncStatus>('connecting')
const initialized = ref(false)
const editingPaused = ref(false)
const loadingTitle = computed(() =>
  syncStatus.value === 'syncing'
    ? '正在同步在线文档…'
    : '正在连接协作服务…',
)
const initializationController = new AbortController()

let documentSession: Awaited<
  ReturnType<typeof createWebsocketDocumentSession>
> | null = null
let editorSession: StandaloneDocumentSession | null = null
let unsubscribeAwareness: (() => void) | null = null
let disposed = false
const composing = ref(false)

function dispose(): void {
  if (disposed) return
  disposed = true
  window.removeEventListener('keydown', handleKeyboardShortcut, true)
  initializationController.abort()
  initialized.value = false
  const unsubscribe = unsubscribeAwareness
  unsubscribeAwareness = null
  const currentEditorSession = editorSession
  editorSession = null
  const currentDocumentSession = documentSession
  documentSession = null
  try {
    unsubscribe?.()
  } finally {
    try {
      currentEditorSession?.dispose()
    } finally {
      try {
        currentDocumentSession?.destroy()
      } finally {
        if (currentEditorSession &&
          window.__COLLABORATIVE_DOCUMENT_E2E__ === currentEditorSession.testDriver) {
          delete window.__COLLABORATIVE_DOCUMENT_E2E__
        }
      }
    }
  }
}

function reloadPage(): void {
  window.location.reload()
}

function handleKeyboardShortcut(event: KeyboardEvent): void {
  if (disposed || !initialized.value || props.readOnly || editingPaused.value || composing.value) return
  editorSession?.handleKeyboardShortcut(event)
}

onMounted(async () => {
  if (!container.value) return
  window.addEventListener('keydown', handleKeyboardShortcut, true)

  try {
    const initialDocument = createBlankDocument(
      props.documentId,
      props.documentTitle,
    )
    const createdDocumentSession = await createWebsocketDocumentSession({
      documentId: props.documentId,
      collaborationGeneration: props.collaborationGeneration,
      authorizationRole: props.authorizationRole,
      onAccessChanged: reloadForCollaborationAccessChange,
      getCurrentGeneration: async () =>
        (await import('../../auth')).getDocumentAccess(
          props.documentId,
          props.shareToken,
        ).then((access) => access.document.collaborationGeneration),
      initialDocument,
      user: props.user,
      shareToken: props.shareToken,
      signal: initializationController.signal,
      onInitialSyncStatus(status) {
        syncStatus.value = status
      },
      onDocumentReplaced() {
        emit('document-replaced')
      },
      onPersistenceStatus(status) {
        if (disposed) return
        editingPaused.value = status !== 'healthy' || errorPresentation.value !== null
        void editorSession?.setEditingPaused(editingPaused.value)
        emit('persistence-status', status)
      },
    })
    if (disposed || initializationController.signal.aborted) {
      createdDocumentSession.destroy()
      return
    }
    documentSession = createdDocumentSession
    initializationController.signal.throwIfAborted()
    unsubscribeAwareness = documentSession.awareness.subscribe((snapshot) => {
      emit('awareness-change', snapshot)
    })
    const documentData = documentSession.collaborativeDocument.toDocumentData(
      initialDocument,
    )
    const createdEditorSession = await createStandaloneDocument(container.value, documentData, {
      awareness: documentSession.awareness,
      collaborativeDocument: documentSession.collaborativeDocument,
      imageStorage: {
        collaborationKey: props.documentId,
        shareToken: props.shareToken,
      },
      readOnly: props.readOnly,
      uiMode: props.uiMode,
      signal: initializationController.signal,
      onMetadataError(error) {
        if (disposed) return
        editingPaused.value = true
        const presentation = toErrorPresentation(error, {
          title: '文档编辑已暂停', message: error.message,
        })
        errorPresentation.value = {
          title: presentation.title,
          message: `${presentation.message} 本次未保存的修改不会继续同步，请重新加载恢复已保存内容。`,
        }
      },
    })
    if (disposed || initializationController.signal.aborted) {
      createdEditorSession.dispose()
      return
    }
    editorSession = createdEditorSession
    if (editingPaused.value) await editorSession.setEditingPaused(true)
    initializationController.signal.throwIfAborted()
    if (import.meta.env.VITE_ENABLE_E2E_DRIVER === 'true') {
      window.__COLLABORATIVE_DOCUMENT_E2E__ = editorSession.testDriver
    }
    initialized.value = true
  } catch (error) {
    const canceled = initializationController.signal.aborted ||
      (error instanceof DOMException && error.name === 'AbortError')
    try {
      dispose()
    } catch (cleanupError) {
      console.warn('[CebOffice] Failed to fully clean up document initialization.', cleanupError)
    }
    if (canceled) return
    errorPresentation.value = toErrorPresentation(error, {
      title: '文档加载失败',
      message: '暂时无法打开在线文档，请稍后重试。',
    })
  }
})

onBeforeUnmount(() => {
  dispose()
})
</script>

<template>
  <section class="standalone-document">
    <div
      ref="container"
      @compositionstart.capture="composing = true"
      @compositionend.capture="composing = false"
      class="standalone-document__host"
      :class="{ 'standalone-document__host--readonly': readOnly }"
      @keydown.capture="handleKeyboardShortcut"
    />
    <div
      v-if="!initialized && !errorPresentation"
      class="standalone-document__loading"
      role="status"
    >
      <span class="standalone-document__spinner" aria-hidden="true" />
      <strong>{{ loadingTitle }}</strong>
      <span>首次打开时需要初始化文档编辑器。</span>
    </div>
    <div v-if="errorPresentation" class="standalone-document__error">
      <el-result
        icon="error"
        :title="errorPresentation.title"
        :sub-title="errorPresentation.message"
      >
        <template #extra>
          <el-button type="primary" @click="reloadPage">重新加载</el-button>
        </template>
      </el-result>
    </div>
  </section>
</template>

<style scoped>
.standalone-document {
  position: relative;
  display: flex;
  min-height: 0;
  flex: 1;
  overflow: hidden;
  background: var(--el-bg-color-page);
}

.standalone-document__host {
  min-width: 0;
  min-height: 0;
  flex: 1;
}

.standalone-document__host--readonly {
  user-select: none;
}

.standalone-document__host :deep(.univer-bg-gray-50[role='tablist']) {
  background-color: #fff;
}

.standalone-document__loading,
.standalone-document__error {
  position: absolute;
  inset: 0;
  background: #fff;
}

.standalone-document__loading {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 0.55rem;
  color: var(--el-text-color-regular);
}

.standalone-document__loading > span:last-child {
  color: var(--el-text-color-secondary);
  font-size: 0.8rem;
}

.standalone-document__spinner {
  width: 1.6rem;
  height: 1.6rem;
  border: 2px solid var(--el-border-color-light);
  border-top-color: var(--el-color-primary);
  border-radius: 50%;
  animation: document-loading 0.8s linear infinite;
}

@keyframes document-loading {
  to {
    transform: rotate(360deg);
  }
}
</style>
