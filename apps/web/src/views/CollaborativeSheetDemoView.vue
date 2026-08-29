<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import AppErrorAlert from '../components/AppErrorAlert.vue'
import { currentUser, logout } from '../features/auth'
import { StandaloneSpreadsheet } from '../features/collaborative-sheet'
import { exportXlsxDocument } from '../features/documents'
import {
  toErrorPresentation,
  type ErrorPresentation,
} from '../lib/api-client'

const route = useRoute()
const router = useRouter()
const authenticationEnabled = import.meta.env.VITE_DISABLE_AUTH !== 'true'
const documentTitle = ref('')
const exporting = ref(false)
const exportError = ref<ErrorPresentation | null>(null)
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
  exportError.value = null
})

const handleLogout = async (): Promise<void> => {
  await logout()
  await router.replace('/login')
}

const handleExport = async (): Promise<void> => {
  if (exporting.value || !documentId.value || !documentTitle.value) return

  exporting.value = true
  exportError.value = null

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
  } catch (error) {
    exportError.value = toErrorPresentation(error, {
      title: '导出失败',
      message: '暂时无法生成 XLSX 文件，请稍后重试。',
    })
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
        文档：{{ documentTitle || '加载中…' }}
      </span>
      <span class="sheet-page__user">{{ currentUser?.displayName }}</span>
      <button
        type="button"
        :disabled="exporting || !documentTitle"
        @click="handleExport"
      >
        {{ exporting ? '导出中…' : '导出 XLSX' }}
      </button>
      <button type="button" @click="handleLogout">退出</button>
    </header>

    <AppErrorAlert
      v-if="exportError"
      class="sheet-page__error"
      :presentation="exportError"
    />

    <StandaloneSpreadsheet
      :key="`${documentId}:${shareToken ?? ''}`"
      class="sheet-page__spreadsheet"
      :document-id="documentId"
      :share-token="shareToken"
      @document-title-change="documentTitle = $event"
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
  background: #f5f7fb;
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
}

.sheet-page__back {
  color: #2563eb;
  text-decoration: none;
}

.sheet-page__back:hover {
  text-decoration: underline;
}

.sheet-page__document {
  color: #64748b;
  font-size: 0.85rem;
}

.sheet-page__user {
  margin-left: auto;
  color: #334155;
  font-weight: 700;
}

.sheet-page__header button {
  min-height: 2rem;
  padding: 0 0.7rem;
  border: 1px solid #cbd5e1;
  border-radius: 0.5rem;
  color: #334155;
  background: #fff;
  cursor: pointer;
}

.sheet-page__header button:disabled {
  cursor: wait;
  opacity: 0.6;
}

.sheet-page__error {
  margin: 0 0.5rem 0.5rem;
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
