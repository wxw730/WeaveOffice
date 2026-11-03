<script setup lang="ts">
import { assertDocumentId } from '@weaveoffice/shared'
import { ElButton, ElResult, ElSkeleton } from 'element-plus'
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/result/style/css'
import 'element-plus/es/components/skeleton/style/css'

import { getDocumentAccess, type DocumentAccess } from '../features/auth'
import { getDocumentVersionSnapshot } from '../features/document-versions/version-client'
import { ApiError, toErrorPresentation, type ErrorPresentation } from '../lib/api-client'
import { useDetailViewport } from '../lib/use-detail-viewport'

const SpreadsheetVersionViewer = defineAsyncComponent(
  () => import('../features/document-versions/SpreadsheetVersionViewer.vue'),
)
const DocumentVersionViewer = defineAsyncComponent(
  () => import('../features/document-versions/DocumentVersionViewer.vue'),
)
const VERSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

interface Preview {
  access: DocumentAccess
  collaborationKey: string
  versionId: string
  shareToken?: string
  snapshot: Uint8Array
  requestId: number
}

const route = useRoute()
const router = useRouter()
const { uiMode, viewportStyle } = useDetailViewport()
const preview = shallowRef<Preview | null>(null)
const loading = ref(true)
const error = ref<ErrorPresentation | null>(null)
const loginRequired = ref(false)
let requestController: AbortController | undefined
let requestSequence = 0
let disposed = false

const collaborationKey = computed(() =>
  typeof route.params.collaborationKey === 'string' ? route.params.collaborationKey : '',
)
const versionId = computed(() =>
  typeof route.params.versionId === 'string' ? route.params.versionId : '',
)
const shareToken = computed(() =>
  typeof route.query.share === 'string' ? route.query.share : undefined,
)
const previewComponent = computed(() => preview.value?.access.document.type === 'spreadsheet'
  ? SpreadsheetVersionViewer
  : DocumentVersionViewer,
)

async function loadPreview(): Promise<void> {
  requestController?.abort()
  const controller = new AbortController()
  requestController = controller
  const requestId = ++requestSequence
  const key = collaborationKey.value
  const version = versionId.value
  const share = shareToken.value
  const isCurrent = () => !disposed && !controller.signal.aborted && requestId === requestSequence &&
    collaborationKey.value === key && versionId.value === version && shareToken.value === share
  preview.value = null
  loading.value = true
  error.value = null
  loginRequired.value = false

  try {
    try {
      assertDocumentId(key)
      if (!VERSION_ID_PATTERN.test(version)) throw new Error('Invalid version ID')
    } catch {
      error.value = {
        title: '预览地址无效',
        message: '请确认文档协作标识和历史版本 ID 是否完整、正确。',
      }
      return
    }

    const access = await getDocumentAccess(key, share, controller.signal)
    if (!isCurrent()) return
    const snapshot = await getDocumentVersionSnapshot(key, version, share, controller.signal)
    if (!isCurrent()) return
    preview.value = { access, collaborationKey: key, versionId: version, shareToken: share, snapshot, requestId }
  } catch (reason) {
    if (!isCurrent()) return
    loginRequired.value = reason instanceof ApiError && reason.status === 401
    error.value = toErrorPresentation(reason, {
      title: '版本预览失败',
      message: '暂时无法读取该版本，请稍后重试。',
    })
  } finally {
    if (isCurrent()) loading.value = false
    if (requestController === controller) requestController = undefined
  }
}

function openLogin(): void {
  void router.replace({ name: 'login', query: { redirect: route.fullPath } })
}

watch([collaborationKey, versionId, shareToken], () => void loadPreview(), { immediate: true })
onBeforeUnmount(() => {
  disposed = true
  requestController?.abort()
})
</script>

<template>
  <main class="version-preview-page" :style="viewportStyle" :data-editor-ui-mode="uiMode">
    <header class="version-preview-page__header">
      <h1 class="version-preview-page__title" :title="preview?.access.document.title">
        {{ preview?.access.document.title || '历史版本预览' }}
      </h1>
      <span class="version-preview-page__readonly">只读预览</span>
      <span class="version-preview-page__version" :title="versionId">版本：{{ versionId }}</span>
    </header>

    <section v-if="loading" class="version-preview-page__state" aria-live="polite" aria-busy="true">
      <p role="status">正在加载历史版本…</p>
      <el-skeleton :rows="8" animated />
    </section>
    <section v-else-if="error" class="version-preview-page__state" role="alert">
      <el-result icon="error" :title="error.title" :sub-title="error.message">
        <template #extra>
          <el-button v-if="loginRequired" type="primary" @click="openLogin">重新登录</el-button>
          <el-button v-else type="primary" @click="loadPreview">重新加载</el-button>
        </template>
      </el-result>
    </section>
    <section v-else-if="preview" class="version-preview-page__content">
      <component
        :is="previewComponent"
        :key="preview.requestId"
        :document-id="preview.collaborationKey"
        :document-title="preview.access.document.title"
        :role="preview.access.role"
        :share-token="preview.shareToken"
        :snapshot="preview.snapshot"
        :user="{ id: preview.access.user.userId, name: preview.access.user.userName }"
        :ui-mode="uiMode"
      />
    </section>
  </main>
</template>

<style scoped>
.version-preview-page {
  display: flex;
  height: 100vh;
  height: var(--editor-viewport-height, 100dvh);
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
  background: #fff;
}

.version-preview-page__header {
  display: flex;
  flex-shrink: 0;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 0.75rem;
  padding: max(0.5rem, env(safe-area-inset-top)) max(0.75rem, env(safe-area-inset-right))
    0.5rem max(0.75rem, env(safe-area-inset-left));
  border-bottom: 1px solid #e2e8f0;
}

.version-preview-page__title {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  margin: 0;
  color: #333;
  font-size: 0.875rem;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.version-preview-page__readonly {
  flex-shrink: 0;
  color: #64748b;
  font-size: 0.75rem;
}

.version-preview-page__version {
  max-width: 100%;
  overflow: hidden;
  color: #64748b;
  font-size: 0.75rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.version-preview-page__content {
  min-height: 0;
  flex: 1;
  overflow: hidden;
}

.version-preview-page__state {
  min-height: 0;
  flex: 1;
  overflow: auto;
  padding: 1rem;
}

.version-preview-page__state p {
  color: #64748b;
}

@media (max-width: 768px) {
  .version-preview-page__version {
    flex-basis: 100%;
  }
}
</style>
