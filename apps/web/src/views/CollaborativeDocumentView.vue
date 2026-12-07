<script setup lang="ts">
import { ElButton, ElResult, ElSkeleton } from 'element-plus'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/result/style/css'
import 'element-plus/es/components/skeleton/style/css'

import RoomIdleExitDialog from '../components/RoomIdleExitDialog.vue'
import DocumentExitedState from '../components/DocumentExitedState.vue'
import PersistenceSuspensionNotice from '../components/PersistenceSuspensionNotice.vue'
import { usePersistenceSuspension } from '../lib/use-persistence-suspension'
import { showCollaborationAccessChangeNotice } from '../lib/collaboration-access-notice'
import DetailExportAction from '../components/DetailExportAction.vue'
import { useDetailViewport } from '../lib/use-detail-viewport'
import '../styles/editor-detail-page.css'
import {
  currentUser,
  getDocumentAccess,
  type DocumentAccess,
} from '../features/auth'
import type { CollaborationAwarenessSnapshot } from '../features/collaborative-sheet/collaboration'
import CollaborationPresenceBar from '../features/collaborative-sheet/components/CollaborationPresenceBar.vue'
import { exportDocxDocument } from '../features/documents'
import DocumentVersionControls from '../features/document-versions/DocumentVersionControls.vue'
import {
  toErrorPresentation,
  type ErrorPresentation,
} from '../lib/api-client'
import { useErrorMessage } from '../lib/error-message'
import { useRoomIdleTimeout } from '../lib/room-idle-timeout'
import { useDetailWindowExit } from '../lib/use-detail-window-exit'
import { EditorResourceLoadError, prepareDetailEditor } from '../lib/prepare-detail-editor'

const route = useRoute()
showCollaborationAccessChangeNotice()
const router = useRouter()
const { compact, uiMode, viewportStyle } = useDetailViewport()
const documentComponent = shallowRef<typeof import('../features/collaborative-document/components/StandaloneDocument.vue')['default'] | null>(null)
const access = ref<DocumentAccess | null>(null)
const loading = ref(true)
const errorPresentation = ref<ErrorPresentation | null>(null)
const errorMessage = useErrorMessage()
const exporting = ref(false)
let exportController: AbortController | undefined
const roomActive = ref(true)
const roomIdleDialogVisible = ref(false)
const roomSessionVersion = ref(0)
const standaloneDocument = ref<{
  recoverPersistence(): void
  prepareExport(): Promise<string>
  createVersionSnapshot(): Uint8Array | null
} | null>(null)
const awarenessSnapshot = ref<CollaborationAwarenessSnapshot>({
  connections: [],
  connectionStatus: 'connecting',
  users: [],
})
let requestSequence = 0
let preparationController: AbortController | undefined
const reloadPage = (): void => window.location.reload()

const documentId = computed(() => {
  const value = route.params.documentId
  return typeof value === 'string' ? value : ''
})
const shareToken = computed(() => {
  const value = route.query.share
  return typeof value === 'string' ? value : undefined
})
const readOnly = computed(() => access.value?.role === 'viewer')

const resetAwareness = (
  connectionStatus: CollaborationAwarenessSnapshot['connectionStatus'],
): void => {
  awarenessSnapshot.value = {
    connections: [],
    connectionStatus,
    users: [],
  }
}

const handleRoomIdleTimeout = (): void => {
  preparationController?.abort()
  roomActive.value = false
  roomIdleDialogVisible.value = true
  resetAwareness('disconnected')
}

const roomIdleTimeout = useRoomIdleTimeout({
  onTimeout: handleRoomIdleTimeout,
})

const handleRoomReenter = (): void => {
  roomIdleDialogVisible.value = false
  roomSessionVersion.value += 1
  roomActive.value = true
  resetAwareness('connecting')
  roomIdleTimeout.restart()
  void loadDocument()
}

let restoredRoomReloading = false
const reloadRestoredRoom = async (): Promise<void> => {
  if (restoredRoomReloading || documentExited.value) return
  restoredRoomReloading = true
  roomActive.value = false
  resetAwareness('connecting')
  const restoringRequest = requestSequence + 1
  try {
    await loadDocument()
    if (documentExited.value || requestSequence !== restoringRequest) return
    roomSessionVersion.value += 1
    roomActive.value = true
    roomIdleTimeout.restart()
  } finally {
    restoredRoomReloading = false
  }
}

async function loadDocument(): Promise<void> {
  const sequence = ++requestSequence
  preparationController?.abort()
  const controller = new AbortController()
  preparationController = controller
  documentComponent.value = null
  loading.value = true
  access.value = null
  errorPresentation.value = null
  errorMessage.close()
  awarenessSnapshot.value = {
    connections: [],
    connectionStatus: 'connecting',
    users: [],
  }

  try {
    const id = documentId.value
    const share = shareToken.value
    const prepared = await prepareDetailEditor({
      loadAccess: signal => getDocumentAccess(id, share, signal),
      loadEditor: () => import('../features/collaborative-document/components/StandaloneDocument.vue'),
      expectedType: 'document', signal: controller.signal,
    })
    if (sequence !== requestSequence || controller.signal.aborted || documentExited.value ||
      id !== documentId.value || share !== shareToken.value) return
    const nextAccess = prepared.access
    if (!nextAccess) throw new Error('Missing document access context.')

    if (nextAccess.document.type === 'spreadsheet') {
      await router.replace({
        name: 'collaborative-sheet',
        params: { documentId: id },
        query: share ? { share } : undefined,
      })
      return
    }
    access.value = nextAccess
    documentComponent.value = prepared.editor?.default ?? null
  } catch (error) {
    if (sequence !== requestSequence || controller.signal.aborted) return
    const presentation = toErrorPresentation(error, {
      title: error instanceof EditorResourceLoadError ? '编辑器资源加载失败' : '文档加载失败',
      message: error instanceof EditorResourceLoadError ? error.message : '暂时无法读取在线文档，请稍后重试。',
    })
    errorPresentation.value = presentation
    errorMessage.show(presentation)
  } finally {
    if (sequence === requestSequence) loading.value = false
  }
}

const persistenceSuspension = usePersistenceSuspension(roomIdleTimeout, () => window.location.reload())
const { status: persistenceStatus, paused: persistencePaused } = persistenceSuspension
const {
  exited: documentExited, pending: exitPending,
  exit: handleRoomExit, reenter: reenterExitedDocument, reset: resetWindowExit,
} = useDetailWindowExit({
  confirmExit: () => persistenceSuspension.confirmLeave(),
  releaseSession() {
    roomIdleTimeout.stop()
    exportController?.abort()
    preparationController?.abort()
    requestSequence += 1
    roomIdleDialogVisible.value = false
    roomActive.value = false
    resetAwareness('disconnected')
    persistenceSuspension.reset()
    errorMessage.close()
  },
  onError(error) {
    errorMessage.show(toErrorPresentation(error, { title: '退出失败', message: '暂时无法退出文档，请稍后重试。' }))
  },
})

async function handleExport(): Promise<void> {
  if (persistencePaused.value || exporting.value || !access.value) return
  exporting.value = true
  errorMessage.close()
  const exportingDocumentId = documentId.value
  const exportingTitle = access.value.document.title
  const exportingShare = shareToken.value
  const controller = new AbortController()
  exportController = controller

  try {
    if (!standaloneDocument.value) throw new Error('文档尚未就绪。')
    const ticket = await standaloneDocument.value.prepareExport()
    if (!roomActive.value || persistencePaused.value || documentId.value !== exportingDocumentId) return
    const file = await exportDocxDocument(
      exportingDocumentId,
      exportingTitle,
      exportingShare,
      ticket,
      controller.signal,
    )
    if (!roomActive.value || persistencePaused.value || documentId.value !== exportingDocumentId) return
    const url = URL.createObjectURL(file.blob)
    const link = document.createElement('a')
    link.href = url
    link.download = file.fileName
    document.body.append(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  } catch (error) {
    if (controller.signal.aborted) return
    errorMessage.show(toErrorPresentation(error, {
      title: '导出失败',
      message: '暂时无法生成 DOCX 文件，请稍后重试。',
    }))
  } finally {
    if (exportController === controller) exportController = undefined
    exporting.value = false
  }
}

watch(
  [documentId, shareToken],
  () => {
    resetWindowExit()
    exportController?.abort()
    persistenceSuspension.reset()
    roomIdleDialogVisible.value = false
    roomSessionVersion.value += 1
    roomActive.value = true
    resetAwareness('connecting')
    roomIdleTimeout.restart()
    void loadDocument()
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  exportController?.abort()
  preparationController?.abort()
  requestSequence += 1
})
</script>

<template>
  <main
    class="document-page editor-detail-page"
    :class="{ 'editor-detail-page--mobile': uiMode === 'mobile' }"
    :style="viewportStyle"
  >
    <DocumentExitedState v-if="documentExited" :busy="exitPending" @reenter="reenterExitedDocument" />
    <header v-if="!documentExited" class="document-page__header editor-detail-page__header">
      <strong class="document-page__title editor-detail-page__title" :title="access?.document.title">
        {{ access?.document.title || '加载中…' }}
      </strong>
      <div class="document-page__actions editor-detail-page__actions">
        <CollaborationPresenceBar
          v-if="access"
          class="document-page__presence editor-detail-page__presence"
          compact
          :compact-screen="compact"
          :touch="uiMode === 'mobile'"
          :read-only="readOnly"
          :snapshot="awarenessSnapshot"
        />
        <span class="document-page__user editor-detail-page__user">{{ currentUser?.userName }}</span>
        <DocumentVersionControls
          v-if="access"
          :document-id="documentId"
          :document-title="access.document.title"
          :ui-mode="uiMode"
          document-type="document"
          :get-snapshot="() => standaloneDocument?.createVersionSnapshot() ?? null"
          :role="access.role"
          :disabled="persistencePaused"
          :share-token="shareToken"
          :user="{ id: access.user.userId, name: access.user.userName }"
          @restored="reloadRestoredRoom"
        />
        <DetailExportAction
          v-if="access"
          :compact="compact"
          :exporting="exporting"
          :disabled="persistencePaused || exporting"
          format="DOCX"
          @export="handleExport"
        />
      </div>
    </header>

    <PersistenceSuspensionNotice
      v-if="!documentExited"
      :status="persistenceStatus"
      :busy="exitPending"
      :connected="awarenessSnapshot.connectionStatus === 'connected'"
      @recover="standaloneDocument?.recoverPersistence()"
      @exit="handleRoomExit"
    />
    <section v-if="!documentExited && loading" class="document-page__state">
      <el-skeleton :rows="8" animated />
    </section>
    <section
      v-else-if="!documentExited && errorPresentation"
      class="document-page__result"
      role="alert"
    >
      <el-result
        icon="error"
        :title="errorPresentation.title"
        :sub-title="errorPresentation.message"
      >
        <template #extra>
          <el-button type="primary" @click="reloadPage">重新加载</el-button>
          <RouterLink to="/">
            <el-button>返回文档列表</el-button>
          </RouterLink>
        </template>
      </el-result>
    </section>
    <component
      :is="documentComponent"
      v-else-if="!documentExited && access && roomActive && documentComponent"
      ref="standaloneDocument"
      :key="`${documentId}:${shareToken ?? ''}:${roomSessionVersion}`"
      :collaboration-generation="access.document.collaborationGeneration"
      :document-id="documentId"
      :ui-mode="uiMode"
      :document-title="access.document.title"
      :read-only="readOnly"
      :authorization-role="access.role"
      :share-token="shareToken"
      :user="{ id: access.user.userId, name: access.user.userName }"
      @awareness-change="awarenessSnapshot = $event"
      @document-replaced="reloadRestoredRoom"
      @persistence-status="roomActive && !documentExited && persistenceSuspension.update($event)"
    />

    <RoomIdleExitDialog
      v-if="!documentExited"
      :visible="roomIdleDialogVisible"
      :busy="exitPending"
      @exit="handleRoomExit"
      @reenter="handleRoomReenter"
    />
  </main>
</template>

<style scoped>
.document-page {
  display: flex;
  height: 100vh;
  height: 100dvh;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
  padding: 0.5rem;
  background: #fff;
}

.document-page__header {
  --detail-header-gap: 0.75rem;

  display: flex;
  min-height: 2.5rem;
  align-items: center;
  gap: var(--detail-header-gap);
  padding: 0 0.5rem 0.5rem;
  background: #fff;
}

.document-page__title {
  max-width: 320px;
  overflow: hidden;
  color: #333;
  font-size: 0.85rem;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.document-page__actions {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: var(--detail-header-gap);
  margin-left: auto;
}

.document-page__presence {
  min-width: 0;
}

.document-page__actions > :deep(.el-button) {
  margin-left: 0;
}

.document-page__user {
  color: #334155;
  font-weight: 700;
  white-space: nowrap;
}

.document-page__state {
  width: min(920px, calc(100% - 32px));
  margin: 32px auto;
  padding: 32px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: var(--el-border-radius-base);
  background: var(--el-bg-color);
}

.document-page__result {
  min-height: 0;
  flex: 1;
  overflow: auto;
}

</style>
