<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { currentUser, logout } from '../features/auth'
import { StandaloneSpreadsheet } from '../features/collaborative-sheet'

const route = useRoute()
const router = useRouter()
const authenticationEnabled = import.meta.env.VITE_DISABLE_AUTH !== 'true'
const documentTitle = ref('')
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
})

const handleLogout = async (): Promise<void> => {
  await logout()
  await router.replace('/login')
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
      <button type="button" @click="handleLogout">退出</button>
    </header>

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
