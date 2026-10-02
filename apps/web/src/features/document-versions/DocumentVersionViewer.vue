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
let session: StandaloneDocumentSession | null = null
let collaborativeDocument: ReturnType<typeof createLocalCollaborativeDocument> | null = null

onMounted(async () => {
  if (!container.value) return
  try {
    const document = new Y.Doc()
    Y.applyUpdate(document, props.snapshot)
    collaborativeDocument = createLocalCollaborativeDocument(document)
    if (!collaborativeDocument.isInitialized()) {
      throw new Error('Document snapshot is not initialized.')
    }
    const initialDocument = createBlankDocument(
      props.documentId,
      props.documentTitle,
    )
    session = await createStandaloneDocument(
      container.value,
      collaborativeDocument.toDocumentData(initialDocument),
      {
        collaborativeDocument,
        imageStorage: {
          collaborationKey: props.documentId,
          shareToken: props.shareToken,
        },
        readOnly: true,
        uiMode: props.uiMode,
      },
    )
  } catch (reason) {
    console.error('Failed to render document version.', reason)
    error.value = true
  }
})

onBeforeUnmount(() => {
  session?.dispose()
  session = null
  collaborativeDocument?.destroy()
  collaborativeDocument = null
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
