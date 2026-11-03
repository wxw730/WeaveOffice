<script setup lang="ts">
import { ElResult } from 'element-plus'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import * as Y from 'yjs'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/result/style/css'

import { createLocalCollaborativeDocument } from '../collaborative-document/collaboration'
import { createBlankDocument } from '../collaborative-document/data/blank-document'
import {
  createStandaloneDocument,
  type StandaloneDocumentSession,
} from '../collaborative-document/services/create-standalone-document'
import '../collaborative-document/styles/univer-document.css'
import type { DocumentMemberRole } from '../auth'
import type { CollaborationUserIdentity } from '../collaborative-sheet/collaboration'
import type { EditorUiMode } from '../../lib/editor-ui-mode'

const props = defineProps<{
  uiMode?: EditorUiMode
  documentId: string
  documentTitle: string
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
let session: StandaloneDocumentSession | null = null
let collaborativeDocument: ReturnType<typeof createLocalCollaborativeDocument> | null = null

function disposeResources(): void {
  if (session && window.__DOCUMENT_VERSION_PREVIEW_E2E__ === session.testDriver) {
    delete window.__DOCUMENT_VERSION_PREVIEW_E2E__
  }
  session?.dispose()
  session = null
  collaborativeDocument?.destroy()
  collaborativeDocument = null
  snapshotDocument?.destroy()
  snapshotDocument = null
}

onMounted(async () => {
  if (!container.value || disposed) return
  initializing = true
  try {
    snapshotDocument = new Y.Doc()
    Y.applyUpdate(snapshotDocument, props.snapshot)
    collaborativeDocument = createLocalCollaborativeDocument(snapshotDocument)
    snapshotDocument = null // The collaborative model now owns the Y.Doc.
    if (!collaborativeDocument.isInitialized()) {
      throw new Error('Document snapshot is not initialized.')
    }
    const initialDocument = createBlankDocument(
      props.documentId,
      props.documentTitle,
    )
    const createdSession = await createStandaloneDocument(
      container.value,
      collaborativeDocument.toDocumentData(initialDocument),
      {
        collaborativeDocument,
        imageStorage: {
          collaborationKey: props.documentId,
          shareToken: props.shareToken,
        },
        readOnly: true,
        signal: initializationController.signal,
        uiMode: props.uiMode,
      },
    )
    if (disposed || initializationController.signal.aborted) {
      createdSession.dispose()
      return
    }
    session = createdSession
    if (import.meta.env.VITE_ENABLE_E2E_DRIVER === 'true') {
      window.__DOCUMENT_VERSION_PREVIEW_E2E__ = session.testDriver
    }
  } catch (reason) {
    if (!disposed) {
      console.error('Failed to render document version.', reason)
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
