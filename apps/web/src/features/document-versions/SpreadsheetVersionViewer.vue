<script setup lang="ts">
import { ElResult } from 'element-plus'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import * as Y from 'yjs'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/result/style/css'

import { createLocalCollaborativeWorkbook } from '../collaborative-sheet/collaboration'
import {
  createStandaloneSpreadsheet,
  type StandaloneSpreadsheetSession,
} from '../collaborative-sheet/services/create-standalone-spreadsheet'
import '../collaborative-sheet/styles/univer.css'
import type { DocumentMemberRole } from '../auth'
import type { CollaborationUserIdentity } from '../collaborative-sheet/collaboration'
import type { EditorUiMode } from '../../lib/editor-ui-mode'

const props = defineProps<{
  uiMode?: EditorUiMode
  documentId: string
  role: DocumentMemberRole
  shareToken?: string
  snapshot: Uint8Array
  user?: CollaborationUserIdentity
}>()

const container = ref<HTMLDivElement | null>(null)
const error = ref(false)
const initializationController = new AbortController()
let disposed = false
let initializing = false
let snapshotDocument: Y.Doc | null = null
let session: StandaloneSpreadsheetSession | null = null
let workbook: ReturnType<typeof createLocalCollaborativeWorkbook> | null = null

function disposeResources(): void {
  if (
    session &&
    window.__SPREADSHEET_VERSION_PREVIEW_E2E__ === session.testDriver
  ) {
    delete window.__SPREADSHEET_VERSION_PREVIEW_E2E__
  }
  session?.dispose()
  session = null
  workbook?.destroy()
  workbook = null
  snapshotDocument?.destroy()
  snapshotDocument = null
}

onMounted(async () => {
  if (!container.value || disposed) return
  initializing = true
  try {
    snapshotDocument = new Y.Doc()
    Y.applyUpdate(snapshotDocument, props.snapshot)
    workbook = createLocalCollaborativeWorkbook(undefined, snapshotDocument)
    snapshotDocument = null // The workbook now owns the Y.Doc.
    if (!workbook.isInitialized()) throw new Error('Spreadsheet snapshot is not initialized.')
    const createdSession = await createStandaloneSpreadsheet(
      container.value,
      workbook.toWorkbookData(),
      {
        allowCopyInReadOnly: true,
        canManagePermissions: false,
        collaborativeWorkbook: workbook,
        documentId: props.documentId,
        imageStorage: {
          collaborationKey: props.documentId,
          shareToken: props.shareToken,
        },
        readOnly: true,
        suppressReadOnlyPermissionDialogs: true,
        signal: initializationController.signal,
        uiMode: props.uiMode,
        user: props.user,
        viewAllProtectedRanges: props.role === 'owner',
      },
    )
    if (disposed || initializationController.signal.aborted) {
      createdSession.dispose()
      return
    }
    session = createdSession
    if (import.meta.env.VITE_ENABLE_E2E_DRIVER === 'true') {
      window.__SPREADSHEET_VERSION_PREVIEW_E2E__ = session.testDriver
    }
  } catch (reason) {
    if (!disposed) {
      console.error('Failed to render spreadsheet version.', reason)
      error.value = true
    }
  } finally {
    initializing = false
    if (disposed || error.value) disposeResources()
  }
})

onBeforeUnmount(() => {
  disposed = true
  initializationController.abort()
  // Keep the model alive until the pending factory has finished disposing.
  if (!initializing) disposeResources()
})
</script>

<template>
  <section class="version-viewer">
    <div v-if="!error" ref="container" class="version-viewer__host" />
    <el-result
      v-else
      icon="error"
      title="版本预览失败"
      sub-title="该版本内容暂时无法显示。"
    />
  </section>
</template>

<style scoped>
.version-viewer,
.version-viewer__host {
  width: 100%;
  height: 100%;
  min-height: 0;
}
</style>
