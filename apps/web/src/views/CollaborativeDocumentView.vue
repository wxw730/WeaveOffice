<script setup lang="ts">
import { ElButton, ElSkeleton, ElTag } from 'element-plus'
import { computed, defineAsyncComponent, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/skeleton/style/css'
import 'element-plus/es/components/tag/style/css'

import AppErrorAlert from '../components/AppErrorAlert.vue'
import {
  currentUser,
  getDocumentAccess,
  logout,
  type DocumentAccess,
} from '../features/auth'
import type { CollaborationAwarenessSnapshot } from '../features/collaborative-sheet/collaboration'
import CollaborationPresenceBar from '../features/collaborative-sheet/components/CollaborationPresenceBar.vue'
import {
  toErrorPresentation,
  type ErrorPresentation,
} from '../lib/api-client'

const route = useRoute()
const router = useRouter()
const StandaloneDocument = defineAsyncComponent(
  () =>
    import(
      '../features/collaborative-document/components/StandaloneDocument.vue'
    ),
)
const access = ref<DocumentAccess | null>(null)
const loading = ref(true)
const errorPresentation = ref<ErrorPresentation | null>(null)
const awarenessSnapshot = ref<CollaborationAwarenessSnapshot>({
  connections: [],
  connectionStatus: 'connecting',
  users: [],
})
let requestSequence = 0

const documentId = computed(() => {
  const value = route.params.documentId
  return typeof value === 'string' ? value : ''
})
const shareToken = computed(() => {
  const value = route.query.share
  return typeof value === 'string' ? value : undefined
})
const readOnly = computed(() => access.value?.role === 'viewer')
const roleLabel = computed(() => {
  const labels: Record<DocumentAccess['role'], string> = {
    owner: '所有者',
    editor: '可编辑',
    viewer: '只读查看',
  }
  return access.value ? labels[access.value.role] : ''
})

async function loadDocument(): Promise<void> {
  const sequence = ++requestSequence
  loading.value = true
  access.value = null
  errorPresentation.value = null
  awarenessSnapshot.value = {
    connections: [],
    connectionStatus: 'connecting',
    users: [],
  }

  try {
    const nextAccess = await getDocumentAccess(
      documentId.value,
      shareToken.value,
    )
    if (sequence !== requestSequence) return

    if (nextAccess.document.type === 'spreadsheet') {
      await router.replace({
        name: 'collaborative-sheet',
        params: { documentId: documentId.value },
        query: shareToken.value ? { share: shareToken.value } : undefined,
      })
      return
    }
    access.value = nextAccess
  } catch (error) {
    if (sequence !== requestSequence) return
    errorPresentation.value = toErrorPresentation(error, {
      title: '文档加载失败',
      message: '暂时无法读取在线文档，请稍后重试。',
    })
  } finally {
    if (sequence === requestSequence) loading.value = false
  }
}

async function handleLogout(): Promise<void> {
  await logout()
  await router.replace('/login')
}

watch([documentId, shareToken], () => void loadDocument(), { immediate: true })
onBeforeUnmount(() => {
  requestSequence += 1
})
</script>

<template>
  <main class="document-page">
    <header class="document-page__header">
      <RouterLink class="document-page__back" to="/">← 首页</RouterLink>
      <strong class="document-page__title">
        {{ access?.document.title || '加载中…' }}
      </strong>
      <el-tag v-if="access" effect="light">{{ roleLabel }}</el-tag>
      <el-tag v-if="access" type="info" effect="plain">基础文本协同</el-tag>
      <CollaborationPresenceBar
        v-if="access"
        class="document-page__presence"
        compact
        :read-only="readOnly"
        :snapshot="awarenessSnapshot"
      />
      <span class="document-page__user">{{ currentUser?.displayName }}</span>
      <el-button size="small" @click="handleLogout">退出</el-button>
    </header>

    <section v-if="loading" class="document-page__state">
      <el-skeleton :rows="8" animated />
    </section>
    <section v-else-if="errorPresentation" class="document-page__state">
      <AppErrorAlert :presentation="errorPresentation" />
    </section>
    <StandaloneDocument
      v-else-if="access"
      :key="`${documentId}:${shareToken ?? ''}`"
      :document-id="documentId"
      :document-title="access.document.title"
      :read-only="readOnly"
      :share-token="shareToken"
      :user="{ id: access.user.id, name: access.user.displayName }"
      @awareness-change="awarenessSnapshot = $event"
    />
  </main>
</template>

<style scoped>
.document-page {
  display: flex;
  height: 100vh;
  height: 100dvh;
  min-height: 100vh;
  flex-direction: column;
  overflow: hidden;
  background: var(--el-bg-color-page);
}

.document-page__header {
  z-index: 2;
  display: flex;
  min-height: 48px;
  align-items: center;
  gap: 12px;
  padding: 0 16px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  background: var(--el-bg-color);
}

.document-page__back {
  color: var(--el-color-primary);
  text-decoration: none;
}

.document-page__title {
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.document-page__presence {
  min-width: 0;
  margin-left: auto;
}

.document-page__user {
  color: var(--el-text-color-secondary);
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

@media (max-width: 720px) {
  .document-page__header {
    padding: 0 10px;
  }

  .document-page__user,
  .document-page__header > .el-tag:nth-of-type(2) {
    display: none;
  }
}
</style>
