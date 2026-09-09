<script setup lang="ts">
import { ElButton, ElMessage } from 'element-plus'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/message/style/css'

import { currentUser, logout } from '../features/auth'
import type { CollaborationAwarenessSnapshot } from '../features/collaborative-sheet/collaboration'
import CollaborationPresenceBar from '../features/collaborative-sheet/components/CollaborationPresenceBar.vue'
import SpreadsheetLoadingState from '../features/collaborative-sheet/components/SpreadsheetLoadingState.vue'
import { exportXlsxDocument } from '../features/documents'
import {
  toErrorPresentation,
} from '../lib/api-client'
import { useErrorMessage } from '../lib/error-message'

const route = useRoute()
const router = useRouter()
const StandaloneSpreadsheet = defineAsyncComponent({
  loader: () =>
    import(
      '../features/collaborative-sheet/components/StandaloneSpreadsheet.vue'
    ),
  loadingComponent: SpreadsheetLoadingState,
  delay: 0,
})
const authenticationEnabled = import.meta.env.VITE_DISABLE_AUTH !== 'true'
const documentTitle = ref('')
const exporting = ref(false)
const errorMessage = useErrorMessage()
const readOnly = ref(false)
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

watch(documentId, () => {
  documentTitle.value = ''
  errorMessage.close()
  readOnly.value = false
  awarenessSnapshot.value = {
    connections: [],
    connectionStatus: 'connecting',
    users: [],
  }
})

const handleLogout = async (): Promise<void> => {
  await logout()
  await router.replace('/login')
}

const handleDocumentTypeMismatch = async (): Promise<void> => {
  await router.replace({
    name: 'collaborative-document',
    params: { documentId: documentId.value },
    query: shareToken.value ? { share: shareToken.value } : undefined,
  })
}

const handleExport = async (): Promise<void> => {
  if (exporting.value || !documentId.value || !documentTitle.value) return

  exporting.value = true
  errorMessage.close()

  try {
    const file = await exportXlsxDocument(
      documentId.value,
      documentTitle.value,
      shareToken.value,
    )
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
    errorMessage.show(toErrorPresentation(error, {
      title: '导出失败',
      message: '暂时无法生成 XLSX 文件，请稍后重试。',
    }))
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <main
    class="sheet-page"
    :class="{ 'sheet-page--authentication': authenticationEnabled }"
  >
    <header v-if="authenticationEnabled" class="sheet-page__header">
      <RouterLink class="sheet-page__back" to="/">← 首页</RouterLink>
      <span class="sheet-page__document">
        {{ documentTitle || '加载中…' }}
      </span>
      <CollaborationPresenceBar
        class="sheet-page__presence"
        compact
        :read-only="readOnly"
        :snapshot="awarenessSnapshot"
      />
      <span class="sheet-page__user">{{ currentUser?.displayName }}</span>
      <el-button
        type="primary"
        size="small"
        :loading="exporting"
        :disabled="exporting || !documentTitle"
        @click="handleExport"
      >
        {{ exporting ? '导出中…' : '导出 XLSX' }}
      </el-button>
      <el-button size="small" @click="handleLogout">退出</el-button>
    </header>

    <CollaborationPresenceBar
      v-if="!authenticationEnabled"
      :read-only="readOnly"
      :snapshot="awarenessSnapshot"
    />

    <StandaloneSpreadsheet
      :key="`${documentId}:${shareToken ?? ''}`"
      class="sheet-page__spreadsheet"
      :document-id="documentId"
      :share-token="shareToken"
      @awareness-change="awarenessSnapshot = $event"
      @document-title-change="documentTitle = $event"
      @document-type-mismatch="handleDocumentTypeMismatch"
      @read-only-change="readOnly = $event"
    />
  </main>
</template>

<style scoped>
.sheet-page {
  display: flex;
  height: 100vh;
  height: 100dvh;
  min-height: 100vh;
  flex-direction: column;
  overflow: hidden;
  padding: 1rem;
  background: #fff;
}

.sheet-page--authentication {
  padding: 0.5rem;
}

.sheet-page__header {
  display: flex;
  min-height: 2.5rem;
  align-items: center;
  gap: 0.8rem;
  padding: 0 0.5rem 0.5rem;
  background: #fff;
}

.sheet-page__back {
  color: #2563eb;
  text-decoration: none;
}

.sheet-page__back:hover {
  text-decoration: underline;
}

.sheet-page__document {
  font-weight: 600;
  color: #333;
  font-size: 0.85rem;
}

.sheet-page__presence {
  min-width: 0;
  margin-left: auto;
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

@media (max-width: 640px) {
  .sheet-page {
    padding: 0.75rem;
  }

  .sheet-page--authentication {
    padding: 0.35rem;
  }

  .sheet-page__document {
    display: none;
  }
}
</style>
