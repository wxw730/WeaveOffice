<script setup lang="ts">
import { ElButton, ElDropdown, ElDropdownItem, ElDropdownMenu, ElMessage, ElResult } from 'element-plus'
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/dropdown/style/css'
import 'element-plus/es/components/dropdown-item/style/css'
import 'element-plus/es/components/dropdown-menu/style/css'
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/result/style/css'

import RoomIdleExitDialog from '../components/RoomIdleExitDialog.vue'
import DocumentExitedState from '../components/DocumentExitedState.vue'
import PersistenceSuspensionNotice from '../components/PersistenceSuspensionNotice.vue'
import { usePersistenceSuspension } from '../lib/use-persistence-suspension'
import { showCollaborationAccessChangeNotice } from '../lib/collaboration-access-notice'
import { useDetailViewport } from '../lib/use-detail-viewport'
import '../styles/editor-detail-page.css'
import { currentUser, getDocumentAccess, type DocumentAccess, type DocumentMemberRole } from '../features/auth'
import { EditorResourceLoadError, prepareDetailEditor, type DetailEditorPreparationTiming } from '../lib/prepare-detail-editor'
import type { CollaborationAwarenessSnapshot } from '../features/collaborative-sheet/collaboration'
import CollaborationPresenceBar from '../features/collaborative-sheet/components/CollaborationPresenceBar.vue'
import SpreadsheetLoadingState from '../features/collaborative-sheet/components/SpreadsheetLoadingState.vue'
import { exportXlsxDocument } from '../features/documents'
import DocumentVersionControls from '../features/document-versions/DocumentVersionControls.vue'
import {
  toErrorPresentation,
  type ErrorPresentation,
} from '../lib/api-client'
import { useErrorMessage } from '../lib/error-message'
import { useRoomIdleTimeout } from '../lib/room-idle-timeout'
import { useDetailWindowExit } from '../lib/use-detail-window-exit'
import type { EmployeeRowProtectionController } from '../features/collaborative-sheet/services/employee-row-protection-controller'

const route = useRoute()
showCollaborationAccessChangeNotice()
const router = useRouter()
const { compact, uiMode, viewportStyle } = useDetailViewport()
const spreadsheetComponent = shallowRef<typeof import('../features/collaborative-sheet/components/StandaloneSpreadsheet.vue')['default'] | null>(null)
const initialAccess = shallowRef<DocumentAccess | null>(null)
const preparationTiming = shallowRef<DetailEditorPreparationTiming>()
const preparingEditor = ref(true)
const preparationError = ref<ErrorPresentation | null>(null)
let preparationController: AbortController | undefined
const reloadPage = (): void => window.location.reload()
const authenticationEnabled = import.meta.env.VITE_DISABLE_AUTH !== 'true'
const EmployeeRowProtectionDialog = defineAsyncComponent(() => import('../features/collaborative-sheet/components/EmployeeRowProtectionDialog.vue'))
const employeeProtectionDialogOpen = ref(false)
const documentTitle = ref('')
const exporting = ref(false)
let exportController: AbortController | undefined
onBeforeUnmount(() => {
  exportController?.abort()
  preparationController?.abort()
})
const errorMessage = useErrorMessage()
const readOnly = ref(false)
const documentRole = ref<DocumentMemberRole>('viewer')
const spreadsheet = ref<{
  getEmployeeProtection(): EmployeeRowProtectionController | undefined
  hasUncommittedEdits(): boolean
  discardPendingEdits(): Promise<boolean>
  setLeavePromptVisible(visible: boolean): void
  recoverPersistence(): void
  prepareExport(): Promise<string>
  createVersionSnapshot(): Promise<Uint8Array | null>
} | null>(null)
const roomActive = ref(true)
const roomIdleDialogVisible = ref(false)
const idlePendingEdit = ref(false)
const uncommittedEdit = ref(false)
const roomSessionVersion = ref(0)
const awarenessSnapshot = ref<CollaborationAwarenessSnapshot>({
  connections: [],
  connectionStatus: 'connecting',
  users: [],
})
const documentId = computed(() => {
  const value = route.params.documentId
  return typeof value === 'string' ? value : ''
})
const shareToken = computed(() => {
  const value = route.query.share
  return typeof value === 'string' ? value : undefined
})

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
  if (persistencePaused.value) return
  if (spreadsheet.value?.hasUncommittedEdits()) {
    idlePendingEdit.value = true
    spreadsheet.value.setLeavePromptVisible(true)
    roomIdleDialogVisible.value = true
    return
  }
  preparationController?.abort()
  roomActive.value = false
  roomIdleDialogVisible.value = true
  resetAwareness('disconnected')
}

const roomIdleTimeout = useRoomIdleTimeout({
  onTimeout: handleRoomIdleTimeout,
})

const handleRoomReenter = (): void => {
  if (idlePendingEdit.value) {
    roomIdleDialogVisible.value = false
    if (!persistencePaused.value) roomIdleTimeout.restart()
    return
  }
  roomIdleDialogVisible.value = false
  roomSessionVersion.value += 1
  roomActive.value = true
  resetAwareness('connecting')
  roomIdleTimeout.restart()
}

const handleIdleDialogClosed = (): void => {
  if (roomIdleDialogVisible.value) return
  idlePendingEdit.value = false
  // Keep blur/shortcut protection until the closing animation and focus
  // restoration finish, not merely until the Continue button was clicked.
  spreadsheet.value?.setLeavePromptVisible(false)
}

const reloadRestoredRoom = (): void => {
  if (documentExited.value) return
  uncommittedEdit.value = false
  idlePendingEdit.value = false
  roomIdleDialogVisible.value = false
  roomSessionVersion.value += 1
  roomActive.value = true
  resetAwareness('connecting')
  roomIdleTimeout.restart()
}

const persistenceSuspension = usePersistenceSuspension(roomIdleTimeout, () => window.location.reload(), {
  hasChanges: () => uncommittedEdit.value,
  discard: async () => (await spreadsheet.value?.discardPendingEdits()) ?? true,
})
const { status: persistenceStatus, paused: persistencePaused } = persistenceSuspension
const {
  exited: documentExited, pending: exitPending,
  exit: handleRoomExit, reenter: reenterExitedDocument, reset: resetWindowExit,
} = useDetailWindowExit({
  async confirmExit() {
    if (idlePendingEdit.value && !persistencePaused.value) {
      // This button is already the explicit discard choice; do not ask twice.
      return (await spreadsheet.value?.discardPendingEdits()) === true
    }
    return persistenceSuspension.confirmLeave()
  },
  releaseSession() {
    roomIdleTimeout.stop()
    exportController?.abort()
    preparationController?.abort()
    uncommittedEdit.value = false
    idlePendingEdit.value = false
    roomIdleDialogVisible.value = false
    spreadsheet.value?.setLeavePromptVisible(false)
    roomActive.value = false
    resetAwareness('disconnected')
    // An explicit, confirmed exit must not trigger a second unload warning.
    persistenceSuspension.reset()
    errorMessage.close()
  },
  onError(error) {
    errorMessage.show(toErrorPresentation(error, { title: '退出失败', message: '暂时无法退出文档，请稍后重试。' }))
  },
})
watch(persistencePaused, (paused) => {
  if (paused && idlePendingEdit.value) {
    // The existing save-failure notice takes precedence over the idle prompt.
    roomIdleDialogVisible.value = false
    idlePendingEdit.value = false
    spreadsheet.value?.setLeavePromptVisible(false)
  }
})

watch([documentId, shareToken], () => {
  employeeProtectionDialogOpen.value = false
  resetWindowExit()
  exportController?.abort()
  persistenceSuspension.reset()
  documentTitle.value = ''
  errorMessage.close()
  readOnly.value = false
  roomIdleDialogVisible.value = false
  idlePendingEdit.value = false
  uncommittedEdit.value = false
  roomSessionVersion.value += 1
  roomActive.value = true
  resetAwareness('connecting')
  roomIdleTimeout.restart()
})

const handleDocumentTypeMismatch = async (): Promise<void> => {
  await router.replace({
    name: 'collaborative-document',
    params: { documentId: documentId.value },
    query: shareToken.value ? { share: shareToken.value } : undefined,
  })
}

async function prepareSpreadsheet(): Promise<void> {
  preparationController?.abort()
  const controller = new AbortController()
  preparationController = controller
  spreadsheetComponent.value = null
  initialAccess.value = null
  preparationTiming.value = undefined
  preparingEditor.value = true
  preparationError.value = null
  const id = documentId.value
  const share = shareToken.value
  try {
    const prepared = await prepareDetailEditor({
      loadAccess: signal => authenticationEnabled ? getDocumentAccess(id, share, signal) : Promise.resolve(null),
      loadEditor: () => import('../features/collaborative-sheet/components/StandaloneSpreadsheet.vue'),
      expectedType: 'spreadsheet', signal: controller.signal,
    })
    if (controller.signal.aborted || !roomActive.value || documentExited.value ||
      id !== documentId.value || share !== shareToken.value) return
    if (!prepared.editor) {
      await handleDocumentTypeMismatch()
      return
    }
    initialAccess.value = prepared.access
    preparationTiming.value = prepared.timing
    documentRole.value = prepared.access?.role ?? 'owner'
    readOnly.value = documentRole.value === 'viewer'
    documentTitle.value = prepared.access?.document.title ?? ''
    spreadsheetComponent.value = prepared.editor.default
  } catch (error) {
    if (controller.signal.aborted) return
    resetAwareness('disconnected')
    preparationError.value = toErrorPresentation(error, {
      title: error instanceof EditorResourceLoadError ? '编辑器资源加载失败' : '文档加载失败',
      message: error instanceof EditorResourceLoadError ? error.message : '加载文档时发生错误，请稍后重试。',
    })
  } finally {
    if (preparationController === controller) preparingEditor.value = false
  }
}

// Every new room session gets fresh access, including idle reentry and version
// replacement. Route changes abort old HTTP work and ignore late imports.
watch([documentId, shareToken, roomSessionVersion, roomActive], () => {
  if (roomActive.value && !documentExited.value) void prepareSpreadsheet()
  else preparationController?.abort()
}, { immediate: true })

const handleExport = async (): Promise<void> => {
  if (persistencePaused.value || exporting.value || !documentId.value || !documentTitle.value) return

  exporting.value = true
  errorMessage.close()
  const exportingDocumentId = documentId.value
  const exportingTitle = documentTitle.value
  const exportingShare = shareToken.value
  const controller = new AbortController()
  exportController = controller

  try {
    if (!spreadsheet.value) throw new Error('表格尚未就绪。')
    const ticket = await spreadsheet.value.prepareExport()
    if (!roomActive.value || persistencePaused.value || documentId.value !== exportingDocumentId) return
    const file = await exportXlsxDocument(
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
    if (file.warnings.length > 0) {
      ElMessage.warning({
        message: file.warnings.join('；'),
        duration: 6000,
        showClose: true,
      })
    }
  } catch (error) {
    if (controller.signal.aborted) return
    errorMessage.show(toErrorPresentation(error, {
      title: '导出失败',
      message: '暂时无法生成 XLSX 文件，请稍后重试。',
    }))
  } finally {
    if (exportController === controller) exportController = undefined
    exporting.value = false
  }
}
</script>

<template>
  <main
    class="sheet-page editor-detail-page"
    :style="viewportStyle"
    :class="{
      'sheet-page--authentication': authenticationEnabled,
      'editor-detail-page--mobile': uiMode === 'mobile',
    }"
  >
    <DocumentExitedState v-if="documentExited" :busy="exitPending" @reenter="reenterExitedDocument" />
    <header v-if="authenticationEnabled && !documentExited" class="sheet-page__header editor-detail-page__header">
      <span class="sheet-page__document editor-detail-page__title" :title="documentTitle">
        {{ documentTitle || '加载中…' }}
      </span>
      <div class="sheet-page__actions editor-detail-page__actions">
        <CollaborationPresenceBar
          class="sheet-page__presence editor-detail-page__presence"
          compact
          :compact-screen="compact"
          :touch="uiMode === 'mobile'"
          :read-only="readOnly"
          :snapshot="awarenessSnapshot"
        />
        <span class="sheet-page__user editor-detail-page__user">{{ currentUser?.userName }}</span>
        <DocumentVersionControls
          v-if="documentTitle"
          :document-id="documentId"
          :document-title="documentTitle"
          :ui-mode="uiMode"
          document-type="spreadsheet"
          :get-snapshot="() => spreadsheet?.createVersionSnapshot() ?? null"
          :role="documentRole"
          :disabled="persistencePaused"
          :share-token="shareToken"
          :user="currentUser ? { id: currentUser.userId, name: currentUser.userName } : undefined"
          @restored="reloadRestoredRoom"
        >
          <template #actions="{ openVersions, disabled }">
            <el-dropdown trigger="click" placement="bottom-end">
              <el-button size="small">更多操作</el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item
                    v-if="documentRole === 'owner' && roomActive"
                    :disabled="persistencePaused || !spreadsheet || awarenessSnapshot.connectionStatus !== 'connected'"
                    @click="employeeProtectionDialogOpen = true"
                  >一键防护</el-dropdown-item>
                  <el-dropdown-item :disabled="disabled" @click="openVersions">
                    查看版本
                  </el-dropdown-item>
                  <el-dropdown-item
                    :disabled="persistencePaused || exporting || !documentTitle"
                    @click="handleExport"
                  >{{ exporting ? '导出中…' : '导出 XLSX' }}</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </template>
        </DocumentVersionControls>
      </div>
    </header>

    <CollaborationPresenceBar
      v-if="!authenticationEnabled && !documentExited"
      :compact-screen="compact"
      :touch="uiMode === 'mobile'"
      :read-only="readOnly"
      :snapshot="awarenessSnapshot"
    />

    <PersistenceSuspensionNotice
      v-if="!documentExited"
      :status="persistenceStatus"
      :busy="exitPending"
      :connected="awarenessSnapshot.connectionStatus === 'connected'"
      @recover="spreadsheet?.recoverPersistence()"
      @exit="handleRoomExit"
    />
    <SpreadsheetLoadingState v-if="roomActive && !documentExited && preparingEditor" />
    <section v-else-if="roomActive && !documentExited && preparationError" class="sheet-page__result" role="alert">
      <el-result icon="error" :title="preparationError.title" :sub-title="preparationError.message">
        <template #extra><el-button type="primary" @click="reloadPage">重新加载</el-button></template>
      </el-result>
    </section>
    <component
      :is="spreadsheetComponent"
      v-else-if="roomActive && !documentExited && spreadsheetComponent"
      ref="spreadsheet"
      :key="`${documentId}:${shareToken ?? ''}:${roomSessionVersion}`"
      class="sheet-page__spreadsheet"
      :document-id="documentId"
      :access="initialAccess"
      :preparation-timing="preparationTiming"
      :ui-mode="uiMode"
      :share-token="shareToken"
      @awareness-change="awarenessSnapshot = $event"
      @document-replaced="reloadRestoredRoom"
      @persistence-status="roomActive && !documentExited && persistenceSuspension.update($event)"
      @uncommitted-edit-change="uncommittedEdit = $event"
      @access-invalidated="persistenceSuspension.allowRequiredReload()"
    />

    <RoomIdleExitDialog
      v-if="!documentExited"
      :visible="roomIdleDialogVisible"
      :pending-edit="idlePendingEdit"
      :busy="exitPending"
      @exit="handleRoomExit"
      @reenter="handleRoomReenter"
      @closed="handleIdleDialogClosed"
    />
    <EmployeeRowProtectionDialog
      v-if="employeeProtectionDialogOpen && roomActive && !documentExited && documentRole === 'owner'"
      :get-controller="() => spreadsheet?.getEmployeeProtection()"
      :disabled="persistencePaused || awarenessSnapshot.connectionStatus !== 'connected'"
      @close="employeeProtectionDialogOpen = false"
    />
  </main>
</template>

<style scoped>
.sheet-page {
  display: flex;
  height: 100vh;
  height: 100dvh;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
  padding: 1rem;
  background: #fff;
}

.sheet-page--authentication {
  padding: 0.5rem;
}

.sheet-page__header {
  --detail-header-gap: 0.75rem;

  display: flex;
  min-height: 2.5rem;
  align-items: center;
  gap: var(--detail-header-gap);
  padding: 0 0.5rem 0.5rem;
  background: #fff;
}

.sheet-page__document {
  font-weight: 600;
  color: #333;
  font-size: 0.85rem;
}

.sheet-page__actions {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: var(--detail-header-gap);
  margin-left: auto;
}

.sheet-page__presence {
  min-width: 0;
}

.sheet-page__actions > :deep(.el-button) {
  margin-left: 0;
}

.sheet-page__user {
  color: #334155;
  font-weight: 700;
  white-space: nowrap;
}

.sheet-page__spreadsheet {
  min-height: 0;
  flex: 1;
}

.sheet-page__result {
  min-height: 0;
  flex: 1;
  overflow: auto;
}

</style>
