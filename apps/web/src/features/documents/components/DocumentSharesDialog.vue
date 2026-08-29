<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'

import AppErrorAlert from '../../../components/AppErrorAlert.vue'
import {
  createDocumentShare,
  listDocumentShares,
  type DocumentShare,
  type DocumentShareRole,
} from '../share-client'
import type { DocumentSummary } from '../document-client'
import {
  toErrorPresentation,
  type ErrorPresentation,
} from '../../../lib/api-client'

const props = defineProps<{ document: DocumentSummary }>()
const emit = defineEmits<{ (event: 'close'): void }>()
const router = useRouter()
const shares = ref<DocumentShare[]>([])
const role = ref<DocumentShareRole>('viewer')
const validity = ref<'7d' | '30d' | 'never'>('7d')
const loading = ref(true)
const creating = ref(false)
const copied = ref(false)
const createdLink = ref('')
const errorPresentation = ref<ErrorPresentation | null>(null)

const activeShares = computed(() =>
  shares.value.map((share) => ({
    ...share,
    expired: share.expiresAt !== null && new Date(share.expiresAt) <= new Date(),
  })),
)

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}

function calculateExpiresAt(): string | null {
  if (validity.value === 'never') {
    return null
  }

  const days = validity.value === '7d' ? 7 : 30
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString()
}

function presentError(error: unknown): ErrorPresentation {
  return toErrorPresentation(error, {
    title: '分享操作失败',
    message: '暂时无法完成分享操作，请稍后重试。',
  })
}

async function loadShares(): Promise<void> {
  loading.value = true
  errorPresentation.value = null

  try {
    shares.value = await listDocumentShares(props.document.id)
  } catch (error) {
    errorPresentation.value = presentError(error)
  } finally {
    loading.value = false
  }
}

async function handleCreate(): Promise<void> {
  if (creating.value) {
    return
  }

  creating.value = true
  copied.value = false
  errorPresentation.value = null

  try {
    const created = await createDocumentShare(
      props.document.id,
      role.value,
      calculateExpiresAt(),
    )
    shares.value.unshift(created.share)
    const path = router.resolve({
      name: 'shared-document',
      params: { shareToken: created.token },
    }).href
    createdLink.value = new URL(path, window.location.origin).toString()
  } catch (error) {
    errorPresentation.value = presentError(error)
  } finally {
    creating.value = false
  }
}

async function copyCreatedLink(): Promise<void> {
  if (!createdLink.value) {
    return
  }

  try {
    await navigator.clipboard.writeText(createdLink.value)
    copied.value = true
  } catch {
    const input = document.querySelector<HTMLInputElement>('[data-share-link]')
    input?.focus()
    input?.select()
  }
}

onMounted(() => void loadShares())
</script>

<template>
  <div class="dialog-backdrop" @click.self="emit('close')">
    <section class="share-dialog" role="dialog" aria-modal="true" :aria-label="`分享${document.title}`">
      <header>
        <div>
          <p class="eyebrow">文档分享</p>
          <h2>{{ document.title }}</h2>
        </div>
        <button class="close-button" type="button" aria-label="关闭分享窗口" @click="emit('close')">×</button>
      </header>

      <AppErrorAlert v-if="errorPresentation" :presentation="errorPresentation" />

      <form class="share-form" @submit.prevent="handleCreate">
        <label>
          链接权限
          <select v-model="role">
            <option value="viewer">只读查看</option>
            <option value="editor">可以编辑</option>
          </select>
        </label>
        <label>
          有效期
          <select v-model="validity">
            <option value="7d">7 天</option>
            <option value="30d">30 天</option>
            <option value="never">长期有效</option>
          </select>
        </label>
        <button class="primary-button" type="submit" :disabled="creating">
          {{ creating ? '正在创建…' : '创建分享链接' }}
        </button>
      </form>

      <div v-if="createdLink" class="created-link" role="status">
        <strong>分享链接已创建</strong>
        <p>出于安全考虑，完整链接仅在创建时展示，请立即复制保存。</p>
        <div>
          <input data-share-link readonly :value="createdLink" aria-label="新分享链接" />
          <button type="button" @click="copyCreatedLink">{{ copied ? '已复制' : '复制链接' }}</button>
        </div>
      </div>

      <section class="share-list" aria-label="已创建的分享链接">
        <h3>已创建的链接</h3>
        <p v-if="loading" class="notice">正在加载…</p>
        <p v-else-if="activeShares.length === 0" class="notice">还没有分享链接。</p>
        <ul v-else>
          <li v-for="share in activeShares" :key="share.id">
            <div>
              <strong>{{ share.role === 'editor' ? '可以编辑' : '只读查看' }}</strong>
              <span>链接尾号 ···{{ share.tokenHint }}</span>
            </div>
            <span :class="{ expired: share.expired }">
              {{ share.expired ? '已过期' : share.expiresAt ? `有效至 ${formatDate(share.expiresAt)}` : '长期有效' }}
            </span>
          </li>
        </ul>
      </section>

    </section>
  </div>
</template>

<style scoped>
.dialog-backdrop {
  position: fixed;
  z-index: 1000;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: rgb(15 23 42 / 48%);
}

.share-dialog {
  width: min(42rem, 100%);
  max-height: min(48rem, calc(100vh - 2rem));
  overflow: auto;
  padding: 1.4rem;
  border-radius: 1rem;
  background: #fff;
  box-shadow: 0 24px 64px rgb(15 23 42 / 24%);
}

.share-dialog > header,
.share-form,
.created-link > div,
.share-list li {
  display: flex;
  align-items: center;
  gap: 0.8rem;
}

.share-dialog > header {
  justify-content: space-between;
}

.eyebrow,
.share-dialog h2,
.created-link p,
.notice {
  margin: 0;
}

.eyebrow {
  color: #2563eb;
  font-size: 0.75rem;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.share-dialog h2 {
  margin-top: 0.2rem;
}

.close-button {
  border: 0;
  color: #64748b;
  background: transparent;
  cursor: pointer;
  font-size: 1.8rem;
}

.share-form {
  align-items: end;
  margin-top: 1.2rem;
}

.share-form label {
  display: grid;
  flex: 1;
  gap: 0.35rem;
  color: #334155;
  font-size: 0.85rem;
  font-weight: 700;
}

.share-form select,
.created-link input {
  min-height: 2.5rem;
  border: 1px solid #cbd5e1;
  border-radius: 0.55rem;
  background: #fff;
}

.share-form select {
  padding: 0 0.7rem;
}

.primary-button,
.created-link button {
  min-height: 2.5rem;
  padding: 0 1rem;
  border: 0;
  border-radius: 0.55rem;
  color: #fff;
  background: #2563eb;
  cursor: pointer;
  font-weight: 750;
}

.created-link {
  margin-top: 1.2rem;
  padding: 1rem;
  border: 1px solid #bfdbfe;
  border-radius: 0.75rem;
  background: #eff6ff;
}

.created-link p {
  margin-top: 0.25rem;
  color: #475569;
  font-size: 0.84rem;
}

.created-link > div {
  margin-top: 0.7rem;
}

.created-link input {
  min-width: 0;
  flex: 1;
  padding: 0 0.7rem;
}

.share-list {
  margin-top: 1.3rem;
}

.share-list h3 {
  margin: 0 0 0.7rem;
  font-size: 1rem;
}

.share-list ul {
  display: grid;
  gap: 0.55rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.share-list li {
  justify-content: space-between;
  padding: 0.75rem;
  border: 1px solid #e2e8f0;
  border-radius: 0.65rem;
  color: #475569;
  font-size: 0.84rem;
}

.share-list li > div {
  display: grid;
  gap: 0.18rem;
}

.share-list strong {
  color: #0f172a;
}

.expired {
  color: #b91c1c;
}

@media (max-width: 640px) {
  .share-form,
  .created-link > div {
    align-items: stretch;
    flex-direction: column;
  }
}
</style>
