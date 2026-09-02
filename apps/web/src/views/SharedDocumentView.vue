<script setup lang="ts">
import { ElButton, ElResult } from 'element-plus'
import { onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/result/style/css'

import { resolveDocumentShare } from '../features/documents'
import {
  toErrorPresentation,
  type ErrorPresentation,
} from '../lib/api-client'
import { useErrorMessage } from '../lib/error-message'

const route = useRoute()
const router = useRouter()
const errorPresentation = ref<ErrorPresentation | null>(null)
const errorMessage = useErrorMessage()

onMounted(async () => {
  const value = route.params.shareToken
  const shareToken = typeof value === 'string' ? value : ''

  try {
    const resolved = await resolveDocumentShare(shareToken)
    await router.replace({
      name:
        resolved.document.type === 'spreadsheet'
          ? 'collaborative-sheet'
          : 'collaborative-document',
      params: { documentId: resolved.document.collaborationKey },
      query: { share: shareToken },
    })
  } catch (error) {
    const presentation = toErrorPresentation(error, {
      title: '无法打开分享链接',
      message: '分享链接无效或已经过期，请联系文档所有者。',
    })
    errorPresentation.value = presentation
    errorMessage.show(presentation)
  }
})
</script>

<template>
  <main class="shared-document-page">
    <section v-if="!errorPresentation" class="loading-card">
      <span class="loading-dot" aria-hidden="true" />
      <h1>正在打开分享文档</h1>
      <p>正在验证分享链接和文档权限…</p>
    </section>
    <section v-else class="shared-document-result" role="alert">
      <el-result
        icon="error"
        :title="errorPresentation.title"
        :sub-title="errorPresentation.message"
      >
        <template #extra>
          <RouterLink to="/">
            <el-button type="primary">返回我的文档</el-button>
          </RouterLink>
        </template>
      </el-result>
    </section>
  </main>
</template>

<style scoped>
.shared-document-page {
  display: grid;
  min-height: 100vh;
  place-items: center;
  padding: 1rem;
  background: #f4f7fb;
}

.loading-card {
  width: min(30rem, 100%);
  padding: 2rem;
  border: 1px solid #e2e8f0;
  border-radius: 1rem;
  background: #fff;
  box-shadow: 0 18px 48px rgb(15 23 42 / 8%);
  text-align: center;
}

.loading-card h1,
.loading-card p {
  margin: 0;
}

.loading-card h1 {
  margin-top: 0.8rem;
  font-size: 1.25rem;
}

.loading-card p {
  margin-top: 0.45rem;
  color: #64748b;
}

.loading-dot {
  display: inline-block;
  width: 0.8rem;
  height: 0.8rem;
  border-radius: 50%;
  background: #2563eb;
  box-shadow: 0 0 0 0.45rem #dbeafe;
}

.shared-document-result {
  width: min(40rem, 100%);
}
</style>
