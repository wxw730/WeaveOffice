<script setup lang="ts">
import type { DocumentType } from '@weaveoffice/shared'
import {
  ElButton,
  ElCard,
  ElDialog,
  ElDrawer,
  ElEmpty,
  ElMessage,
  ElMessageBox,
  ElSkeleton,
  ElTimeline,
  ElTimelineItem,
} from 'element-plus'
import {
  computed,
  defineAsyncComponent,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/dialog/style/css'
import 'element-plus/es/components/drawer/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/message-box/style/css'
import 'element-plus/es/components/skeleton/style/css'
import 'element-plus/es/components/timeline/style/css'
import 'element-plus/es/components/timeline-item/style/css'

import { toErrorPresentation } from '../../lib/api-client'
import type { EditorUiMode } from '../../lib/editor-ui-mode'
import type { DocumentMemberRole } from '../auth'
import type { CollaborationUserIdentity } from '../collaborative-sheet/collaboration'
import {
  createDocumentVersion,
  deleteDocumentVersion,
  getDocumentVersionSnapshot,
  listDocumentVersions,
  restoreDocumentVersion,
  type DocumentVersion,
} from './version-client'

const SpreadsheetVersionViewer = defineAsyncComponent(
  () => import('./SpreadsheetVersionViewer.vue'),
)
const DocumentVersionViewer = defineAsyncComponent(
  () => import('./DocumentVersionViewer.vue'),
)

const props = defineProps<{
  disabled?: boolean
  uiMode?: EditorUiMode
  documentId: string
  documentTitle: string
  documentType: DocumentType
  getSnapshot: () => Uint8Array | null | Promise<Uint8Array | null>
  role: DocumentMemberRole
  shareToken?: string
  user?: CollaborationUserIdentity
}>()

const emit = defineEmits<{
  (event: 'restored', generation: number): void
}>()

const drawerVisible = ref(false)
const loadingVersions = ref(false)
const saving = ref(false)
const versions = ref<DocumentVersion[]>([])
const previewSnapshot = shallowRef<Uint8Array | null>(null)
const previewVersion = ref<DocumentVersion | null>(null)
const previewLoadingId = ref<string | null>(null)
const restoringId = ref<string | null>(null)
const deletingId = ref<string | null>(null)
let disposed = false
let previewController: AbortController | null = null

function cancelPreviewLoad(): void {
  previewController?.abort()
  previewController = null
  previewLoadingId.value = null
}

watch(drawerVisible, (visible) => {
  if (!visible) cancelPreviewLoad()
}, { flush: 'sync' })

watch(() => props.documentId, () => {
  cancelPreviewLoad()
  previewSnapshot.value = null
  previewVersion.value = null
}, { flush: 'sync' })

const canSave = computed(() => props.role !== 'viewer')
const isMobileSheet = computed(() => props.documentType === 'spreadsheet' && props.uiMode === 'mobile')
const isOwner = computed(() => props.role === 'owner')
const previewVisible = computed({
  get: () => previewSnapshot.value !== null,
  set: (visible: boolean) => {
    if (!visible) {
      cancelPreviewLoad()
      previewSnapshot.value = null
      previewVersion.value = null
    }
  },
})
const previewComponent = computed(() =>
  props.documentType === 'spreadsheet'
    ? SpreadsheetVersionViewer
    : DocumentVersionViewer,
)

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'medium',
  }).format(new Date(value))
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function showFailure(error: unknown, title: string, message: string): void {
  const presentation = toErrorPresentation(error, { title, message })
  ElMessage.error({ message: presentation.message, showClose: true })
}

async function loadVersions(): Promise<void> {
  loadingVersions.value = true
  try {
    versions.value = await listDocumentVersions(
      props.documentId,
      props.shareToken,
    )
  } catch (error) {
    showFailure(error, '版本列表加载失败', '暂时无法读取文档版本，请稍后重试。')
  } finally {
    loadingVersions.value = false
  }
}

async function openVersions(): Promise<void> {
  if (props.disabled) return
  drawerVisible.value = true
  await loadVersions()
}

async function saveCurrentVersion(): Promise<void> {
  if (disposed || props.disabled || !canSave.value || saving.value || previewVisible.value) return
  saving.value = true
  const documentId = props.documentId
  const shareToken = props.shareToken
  try {
    // This also commits the current spreadsheet edit before encoding its snapshot.
    const snapshot = await props.getSnapshot()
    if (
      disposed || props.documentId !== documentId || props.disabled ||
      !canSave.value || previewVisible.value
    ) return
    if (!snapshot) {
      ElMessage.warning('文档仍在加载，请稍后再保存。')
      return
    }
    const version = await createDocumentVersion(
      documentId,
      snapshot,
      shareToken,
    )
    if (disposed || props.documentId !== documentId) return
    versions.value = [version, ...versions.value.filter(({ id }) => id !== version.id)]
    ElMessage.success('当前内容已保存为新版本。')
  } catch (error) {
    if (!disposed && props.documentId === documentId) {
      showFailure(error, '保存版本失败', '暂时无法保存当前版本，请稍后重试。')
    }
  } finally {
    saving.value = false
  }
}

async function preview(version: DocumentVersion): Promise<void> {
  if (disposed || !drawerVisible.value || previewLoadingId.value) return
  const controller = new AbortController()
  previewController = controller
  const documentId = props.documentId
  previewLoadingId.value = version.id
  try {
    const snapshot = await getDocumentVersionSnapshot(
      documentId,
      version.id,
      props.shareToken,
      controller.signal,
    )
    if (
      disposed || controller.signal.aborted || previewController !== controller ||
      props.documentId !== documentId || !drawerVisible.value
    ) return
    previewSnapshot.value = snapshot
    previewVersion.value = version
  } catch (error) {
    if (
      !disposed && !controller.signal.aborted && previewController === controller &&
      props.documentId === documentId
    ) {
      showFailure(error, '版本预览失败', '暂时无法读取该版本内容，请稍后重试。')
    }
  } finally {
    if (previewController === controller) {
      previewController = null
      previewLoadingId.value = null
    }
  }
}

async function restore(version: DocumentVersion): Promise<void> {
  if (props.disabled || !isOwner.value || restoringId.value) return
  try {
    await ElMessageBox.confirm(
      `确定将当前文档切换到 ${formatDate(version.createdAt)} 保存的版本吗？切换前的当前内容不会自动生成版本。`,
      '切换文档版本',
      {
        confirmButtonText: '确定切换',
        cancelButtonText: '取消',
        type: 'warning',
      },
    )
  } catch {
    return
  }

  if (props.disabled) return
  restoringId.value = version.id
  try {
    const generation = await restoreDocumentVersion(
      props.documentId,
      version.id,
      props.shareToken,
    )
    drawerVisible.value = false
    previewVisible.value = false
    ElMessage.success('文档已切换到所选版本。')
    emit('restored', generation)
  } catch (error) {
    showFailure(error, '切换版本失败', '暂时无法切换文档版本，请稍后重试。')
  } finally {
    restoringId.value = null
  }
}

async function remove(version: DocumentVersion): Promise<void> {
  if (!isOwner.value || deletingId.value) return
  try {
    await ElMessageBox.confirm(
      `确定删除 ${formatDate(version.createdAt)} 保存的版本吗？删除后无法恢复。`,
      '删除文档版本',
      {
        confirmButtonText: '确定删除',
        cancelButtonText: '取消',
        type: 'warning',
      },
    )
  } catch {
    return
  }

  deletingId.value = version.id
  try {
    await deleteDocumentVersion(props.documentId, version.id, props.shareToken)
    versions.value = versions.value.filter(({ id }) => id !== version.id)
    if (previewVersion.value?.id === version.id) previewVisible.value = false
    ElMessage.success('版本已删除。')
  } catch (error) {
    showFailure(error, '删除版本失败', '暂时无法删除该版本，请稍后重试。')
  } finally {
    deletingId.value = null
  }
}

function handleSaveShortcut(event: KeyboardEvent): void {
  if (
    !canSave.value ||
    previewVisible.value ||
    !(event.ctrlKey || event.metaKey) ||
    event.key.toLowerCase() !== 's'
  ) {
    return
  }
  event.preventDefault()
  event.stopImmediatePropagation()
  void saveCurrentVersion()
}

onMounted(() => window.addEventListener('keydown', handleSaveShortcut, true))
onBeforeUnmount(() => {
  disposed = true
  cancelPreviewLoad()
  window.removeEventListener('keydown', handleSaveShortcut, true)
})
</script>

<template>
  <div v-if="!isMobileSheet" class="document-version-controls">
    <el-button
      v-if="canSave"
      class="document-version-controls__save"
      type="primary"
      size="small"
      :loading="saving"
      :disabled="disabled || saving"
      @click="saveCurrentVersion"
    >
      保存
    </el-button>
    <slot name="actions" :open-versions="openVersions" :disabled="disabled">
      <el-button size="small" :disabled="disabled" @click="openVersions">
        查看版本
      </el-button>
    </slot>
  </div>

  <el-drawer v-model="drawerVisible" title="文档版本" size="min(520px, 100vw)">
    <el-skeleton v-if="loadingVersions" :rows="6" animated />
    <el-empty v-else-if="versions.length === 0" description="暂无已保存版本" />
    <el-timeline v-else class="document-version-list">
      <el-timeline-item
        v-for="version in versions"
        :key="version.id"
        :timestamp="formatDate(version.createdAt)"
        placement="top"
      >
        <el-card shadow="never">
          <div class="document-version-list__meta">
            <strong>{{ version.createdBy.userName }}</strong>
            <span>{{ formatSize(version.byteSize) }}</span>
          </div>
          <div class="document-version-list__actions">
            <el-button
              size="small"
              :loading="previewLoadingId === version.id"
              @click="preview(version)"
            >
              查看
            </el-button>
            <el-button
              v-if="isOwner"
              size="small"
              type="primary"
              plain
              :loading="restoringId === version.id"
              :disabled="disabled"
              @click="restore(version)"
            >
              切换到此版本
            </el-button>
            <el-button
              v-if="isOwner"
              size="small"
              type="danger"
              text
              :loading="deletingId === version.id"
              @click="remove(version)"
            >
              删除
            </el-button>
          </div>
        </el-card>
      </el-timeline-item>
    </el-timeline>
  </el-drawer>

  <el-dialog
    v-model="previewVisible"
    fullscreen
    destroy-on-close
    :title="previewVersion ? `版本预览 · ${formatDate(previewVersion.createdAt)}` : '版本预览'"
    class="document-version-preview"
  >
    <component
      :is="previewComponent"
      v-if="previewSnapshot"
      :key="previewVersion?.id"
      :document-id="documentId"
      :document-title="documentTitle"
      :role="role"
      :share-token="shareToken"
      :snapshot="previewSnapshot"
      :user="user"
      :ui-mode="uiMode"
    />
  </el-dialog>
</template>

<style scoped>
.document-version-controls {
  display: flex;
  align-items: center;
  gap: var(--detail-header-gap, 0.75rem);
}

.document-version-controls > .el-button + .el-button {
  margin-left: 0;
}

.document-version-list {
  padding-left: 0.25rem;
}

.document-version-list__meta,
.document-version-list__actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.document-version-list__meta {
  justify-content: space-between;
  color: var(--el-text-color-regular);
}

.document-version-list__meta span {
  color: var(--el-text-color-secondary);
  font-size: 0.78rem;
}

.document-version-list__actions {
  margin-top: 0.75rem;
  flex-wrap: wrap;
}

:global(.document-version-preview.is-fullscreen) {
  display: flex;
  height: 100vh;
  height: 100dvh;
  flex-direction: column;
}

:global(.document-version-preview .el-dialog__header) {
  flex-shrink: 0;
}

:global(.document-version-preview .el-dialog__body) {
  display: flex;
  flex: 1;
  min-height: 0;
  padding: 0;
  overflow: hidden;
}

@media (max-width: 768px) {
  .document-version-controls .el-button {
    min-height: 36px;
  }

  .editor-detail-page--mobile .document-version-controls__save {
    position: relative;
    min-height: 28px;
  }

  /* Extend the tap target 4px past each edge of the 1px button border. */
  .editor-detail-page--mobile .document-version-controls__save::after {
    position: absolute;
    inset: -5px -1px;
    content: '';
  }

  :global(.document-version-preview .el-dialog__header) {
    padding-right: 40px;
    padding-top: max(16px, env(safe-area-inset-top));
  }

}
</style>
