<script setup lang="ts">
import { ElButton, ElDialog, ElEmpty, ElResult, ElSkeleton, ElTable, ElTableColumn } from 'element-plus'
import { onBeforeUnmount, ref, watch } from 'vue'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/dialog/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/result/style/css'
import 'element-plus/es/components/skeleton/style/css'
import 'element-plus/es/components/table/style/css'
import 'element-plus/es/components/table-column/style/css'

import type { DocumentSummary } from '../documents'
import { toErrorPresentation, type ErrorPresentation } from '../../lib/api-client'
import { listDocumentVersions, type DocumentVersion } from './version-client'

const props = defineProps<{
  document: Pick<DocumentSummary, 'collaborationKey' | 'title'>
}>()
const emit = defineEmits<{ close: [] }>()
const versions = ref<DocumentVersion[]>([])
const loading = ref(true)
const error = ref<ErrorPresentation | null>(null)
let requestController: AbortController | undefined
let requestSequence = 0
let closed = false

function cancelLoad(): void {
  requestController?.abort()
  requestController = undefined
}

function close(): void {
  if (closed) return
  closed = true
  cancelLoad()
  emit('close')
}

async function loadVersions(): Promise<void> {
  if (closed) return
  cancelLoad()
  const controller = new AbortController()
  requestController = controller
  const sequence = ++requestSequence
  const key = props.document.collaborationKey
  const isCurrent = () => !closed && !controller.signal.aborted && sequence === requestSequence &&
    props.document.collaborationKey === key
  loading.value = true
  versions.value = []
  error.value = null
  try {
    const result = await listDocumentVersions(key, undefined, controller.signal)
    if (isCurrent()) versions.value = result
  } catch (reason) {
    if (isCurrent()) error.value = toErrorPresentation(reason, {
      title: '版本列表加载失败',
      message: '暂时无法读取历史版本，请稍后重试。',
    })
  } finally {
    if (isCurrent()) loading.value = false
    if (requestController === controller) requestController = undefined
  }
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium', timeStyle: 'medium',
  }).format(new Date(value))
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

watch(() => props.document.collaborationKey, () => void loadVersions(), { immediate: true })
onBeforeUnmount(() => {
  closed = true
  cancelLoad()
})
</script>

<template>
  <el-dialog
    :model-value="true"
    :title="`预览版本 · ${document.title}`"
    width="min(720px, calc(100vw - 32px))"
    align-center
    destroy-on-close
    @close="close"
  >
    <p class="version-preview-picker__hint">选择已保存的历史版本，在新窗口中只读预览。</p>
    <div v-if="loading" aria-live="polite" aria-busy="true">
      <p role="status">正在加载版本列表…</p>
      <el-skeleton :rows="5" animated />
    </div>
    <el-result v-else-if="error" icon="error" :title="error.title" :sub-title="error.message">
      <template #extra>
        <el-button @click="loadVersions">重新加载</el-button>
      </template>
    </el-result>
    <el-empty v-else-if="versions.length === 0" description="暂无已保存版本" />
    <el-table v-else :data="versions" row-key="id" max-height="420" data-testid="version-preview-list">
      <el-table-column label="保存时间" min-width="200">
        <template #default="{ row: version }">{{ formatDate(version.createdAt) }}</template>
      </el-table-column>
      <el-table-column label="保存人" min-width="110" show-overflow-tooltip>
        <template #default="{ row: version }">{{ version.createdBy.userName }}</template>
      </el-table-column>
      <el-table-column label="大小" width="100">
        <template #default="{ row: version }">{{ formatSize(version.byteSize) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="90" align="right">
        <template #default="{ row: version }">
          <RouterLink
            class="version-preview-picker__link"
            :to="{
              name: 'document-version-preview',
              params: { collaborationKey: document.collaborationKey, versionId: version.id },
            }"
            target="_blank"
            rel="noopener noreferrer"
          >
            预览
          </RouterLink>
        </template>
      </el-table-column>
    </el-table>
    <template #footer>
      <el-button @click="close">关闭</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.version-preview-picker__hint {
  margin: 0 0 1rem;
  color: var(--el-text-color-secondary);
}

.version-preview-picker__link {
  color: var(--el-color-primary);
  font-weight: 500;
  text-decoration: none;
}

.version-preview-picker__link:hover {
  text-decoration: underline;
}
</style>
