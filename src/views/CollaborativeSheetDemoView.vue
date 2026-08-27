<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'

import { StandaloneSpreadsheet } from '../features/collaborative-sheet'

const route = useRoute()
const documentId = computed(() => {
  const value = route.params.documentId
  return typeof value === 'string' ? value : ''
})
</script>

<template>
  <main class="sheet-page">
    <!-- <header class="sheet-page__header">
      <div>
        <RouterLink class="sheet-page__back" to="/">← 返回首页</RouterLink>
        <h1>Univer 协作工作簿</h1>
        <p>文档 {{ documentId }} · 同一文档地址会进入同一个 Yjs 房间。</p>
      </div>
      <span class="sheet-page__status">sheet:{{ documentId }}</span>
    </header> -->

    <StandaloneSpreadsheet
      :key="documentId"
      class="sheet-page__spreadsheet"
      :document-id="documentId"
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

.sheet-page__header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.25rem 0.25rem 1rem;
}

.sheet-page__header h1 {
  margin: 0.4rem 0 0.25rem;
  font-size: clamp(1.35rem, 2vw, 1.8rem);
}

.sheet-page__header p {
  margin: 0;
  color: #64748b;
}

.sheet-page__back {
  color: #2563eb;
  text-decoration: none;
}

.sheet-page__back:hover {
  text-decoration: underline;
}

.sheet-page__status {
  flex: none;
  padding: 0.35rem 0.65rem;
  border: 1px solid #bfdbfe;
  border-radius: 999px;
  color: #1d4ed8;
  background: #eff6ff;
  font-size: 0.8rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.sheet-page__spreadsheet {
  min-height: 0;
  flex: 1;
}

@media (max-width: 640px) {
  .sheet-page {
    padding: 0.75rem;
  }

  .sheet-page__header {
    align-items: flex-start;
  }
}
</style>
