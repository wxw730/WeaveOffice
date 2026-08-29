<script setup lang="ts">
import { MAX_XLSX_FILE_SIZE_BYTES } from '@weaveoffice/shared'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'

import AppErrorAlert from '../components/AppErrorAlert.vue'
import { currentUser, ensureCurrentUser, logout } from '../features/auth'
import DocumentMembersDialog from '../features/documents/components/DocumentMembersDialog.vue'
import DocumentSharesDialog from '../features/documents/components/DocumentSharesDialog.vue'
import {
  createDocument,
  importXlsxDocument,
  listDocuments,
  permanentlyDeleteDocument,
  renameDocument,
  restoreDocument,
  trashDocument,
  type DocumentStatus,
  type DocumentSummary,
} from '../features/documents'
import {
  toErrorPresentation,
  type ErrorPresentation,
} from '../lib/api-client'

const router = useRouter()
const documents = ref<DocumentSummary[]>([])
const currentStatus = ref<DocumentStatus>('active')
const loading = ref(true)
const creating = ref(false)
const importing = ref(false)
const importInput = ref<HTMLInputElement | null>(null)
const newDocumentTitle = ref('未命名表格')
const editingDocumentId = ref<string | null>(null)
const renameTitle = ref('')
const savingDocumentId = ref<string | null>(null)
const operatingDocumentId = ref<string | null>(null)
const memberDocument = ref<DocumentSummary | null>(null)
const shareDocument = ref<DocumentSummary | null>(null)
const errorPresentation = ref<ErrorPresentation | null>(null)
const hasDocuments = computed(() => documents.value.length > 0)
const pageTitle = computed(() =>
  currentStatus.value === 'active' ? '我的文档' : '回收站',
)

const roleLabels: Record<DocumentSummary['role'], string> = {
  owner: '所有者',
  editor: '可编辑',
  viewer: '只读',
}

function formatUpdatedAt(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}

function presentDocumentError(error: unknown): ErrorPresentation {
  return toErrorPresentation(error, {
    title: '文档操作失败',
    message: '暂时无法完成文档操作，请稍后重试。',
  })
}

async function loadDocuments(): Promise<void> {
  loading.value = true
  errorPresentation.value = null

  try {
    const user = await ensureCurrentUser()
    documents.value = user ? await listDocuments(currentStatus.value) : []
  } catch (error) {
    errorPresentation.value = presentDocumentError(error)
  } finally {
    loading.value = false
  }
}

async function switchStatus(status: DocumentStatus): Promise<void> {
  if (currentStatus.value === status || loading.value) {
    return
  }

  currentStatus.value = status
  memberDocument.value = null
  shareDocument.value = null
  cancelRename()
  await loadDocuments()
}

function openMembers(document: DocumentSummary): void {
  memberDocument.value = document
  errorPresentation.value = null
}

function openShares(document: DocumentSummary): void {
  shareDocument.value = document
  errorPresentation.value = null
}

function handleOwnershipTransferred(): void {
  const selected = memberDocument.value

  if (!selected) {
    return
  }

  const updated = { ...selected, role: 'editor' as const }
  const index = documents.value.findIndex((item) => item.id === selected.id)

  if (index >= 0) {
    documents.value[index] = updated
  }
  memberDocument.value = updated
}

async function handleCreateDocument(): Promise<void> {
  const title = newDocumentTitle.value.trim()

  if (!title || creating.value) {
    return
  }

  creating.value = true
  errorPresentation.value = null

  try {
    const document = await createDocument(title)
    documents.value.unshift(document)
    newDocumentTitle.value = '未命名表格'
    await router.push(`/collaborative-sheet/${document.collaborationKey}`)
  } catch (error) {
    errorPresentation.value = presentDocumentError(error)
  } finally {
    creating.value = false
  }
}

function selectXlsxFile(): void {
  if (!importing.value) {
    importInput.value?.click()
  }
}

async function handleImportFile(event: Event): Promise<void> {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''

  if (!file || importing.value) {
    return
  }

  if (!file.name.toLowerCase().endsWith('.xlsx')) {
    errorPresentation.value = {
      title: '文件格式不支持',
      message: '当前仅支持导入 .xlsx 格式的 Excel 工作簿。',
    }
    return
  }

  if (file.size > MAX_XLSX_FILE_SIZE_BYTES) {
    errorPresentation.value = {
      title: '文件过大',
      message: '请选择不超过 20 MB 的 .xlsx 文件。',
    }
    return
  }

  importing.value = true
  errorPresentation.value = null

  try {
    const result = await importXlsxDocument(file)
    documents.value.unshift(result.document)

    if (result.import.warnings.length > 0) {
      window.alert(`表格已导入。\n${result.import.warnings.join('\n')}`)
    }

    await router.push(
      `/collaborative-sheet/${result.document.collaborationKey}`,
    )
  } catch (error) {
    errorPresentation.value = toErrorPresentation(error, {
      title: '导入失败',
      message: '暂时无法导入该表格，请稍后重试。',
    })
  } finally {
    importing.value = false
  }
}

function startRename(document: DocumentSummary): void {
  editingDocumentId.value = document.id
  renameTitle.value = document.title
  errorPresentation.value = null
}

function cancelRename(): void {
  editingDocumentId.value = null
  renameTitle.value = ''
}

async function saveRename(document: DocumentSummary): Promise<void> {
  const title = renameTitle.value.trim()

  if (!title || savingDocumentId.value) {
    return
  }

  savingDocumentId.value = document.id
  errorPresentation.value = null

  try {
    const updated = await renameDocument(document.id, title)
    const index = documents.value.findIndex((item) => item.id === updated.id)

    if (index >= 0) {
      documents.value[index] = updated
    }

    cancelRename()
  } catch (error) {
    errorPresentation.value = presentDocumentError(error)
  } finally {
    savingDocumentId.value = null
  }
}

async function handleTrash(document: DocumentSummary): Promise<void> {
  if (
    operatingDocumentId.value ||
    !window.confirm(`确定将“${document.title}”移到回收站吗？`)
  ) {
    return
  }

  operatingDocumentId.value = document.id
  errorPresentation.value = null

  try {
    await trashDocument(document.id)
    documents.value = documents.value.filter((item) => item.id !== document.id)
  } catch (error) {
    errorPresentation.value = presentDocumentError(error)
  } finally {
    operatingDocumentId.value = null
  }
}

async function handleRestore(document: DocumentSummary): Promise<void> {
  if (operatingDocumentId.value) {
    return
  }

  operatingDocumentId.value = document.id
  errorPresentation.value = null

  try {
    await restoreDocument(document.id)
    documents.value = documents.value.filter((item) => item.id !== document.id)
  } catch (error) {
    errorPresentation.value = presentDocumentError(error)
  } finally {
    operatingDocumentId.value = null
  }
}

async function handlePermanentDelete(document: DocumentSummary): Promise<void> {
  if (
    operatingDocumentId.value ||
    !window.confirm(
      `永久删除“${document.title}”后，表格内容将无法恢复。确定继续吗？`,
    )
  ) {
    return
  }

  operatingDocumentId.value = document.id
  errorPresentation.value = null

  try {
    await permanentlyDeleteDocument(document.id)
    documents.value = documents.value.filter((item) => item.id !== document.id)
  } catch (error) {
    errorPresentation.value = presentDocumentError(error)
  } finally {
    operatingDocumentId.value = null
  }
}

const handleLogout = async (): Promise<void> => {
  await logout()
  await router.push('/login')
}

onMounted(() => void loadDocuments())
</script>

<template>
  <main class="home-page">
    <header class="topbar">
      <RouterLink class="brand" to="/">WeaveOffice</RouterLink>
      <div v-if="currentUser" class="account-row">
        <span>{{ currentUser.displayName }} · {{ currentUser.email }}</span>
        <button type="button" @click="handleLogout">退出登录</button>
      </div>
    </header>

    <section class="workspace">
      <div class="workspace__heading">
        <p class="eyebrow">Collaborative workspace</p>
        <h1>{{ pageTitle }}</h1>
        <p v-if="currentStatus === 'active'">
          创建表格并通过同一个文档地址实时协作。
        </p>
        <p v-else>已删除的文档可以恢复，也可以永久删除。</p>
      </div>

      <nav v-if="currentUser" class="document-tabs" aria-label="文档视图">
        <button
          type="button"
          :class="{ 'document-tabs__button--active': currentStatus === 'active' }"
          @click="switchStatus('active')"
        >
          我的文档
        </button>
        <button
          type="button"
          :class="{ 'document-tabs__button--active': currentStatus === 'trashed' }"
          @click="switchStatus('trashed')"
        >
          回收站
        </button>
      </nav>

      <form
        v-if="currentUser && currentStatus === 'active'"
        class="create-card"
        @submit.prevent="handleCreateDocument"
      >
        <label for="new-document-title">新建协作表格</label>
        <div class="create-card__controls">
          <input
            id="new-document-title"
            v-model="newDocumentTitle"
            required
            maxlength="255"
            autocomplete="off"
          />
          <button type="submit" :disabled="creating">
            {{ creating ? '创建中…' : '新建并打开' }}
          </button>
        </div>
      </form>

      <section
        v-if="currentUser && currentStatus === 'active'"
        class="import-card"
        aria-labelledby="import-spreadsheet-title"
      >
        <div>
          <h2 id="import-spreadsheet-title">导入 Excel 表格</h2>
          <p>上传 .xlsx 文件并创建为新的在线协作表格。</p>
        </div>
        <input
          ref="importInput"
          class="visually-hidden"
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          @change="handleImportFile"
        />
        <button type="button" :disabled="importing" @click="selectXlsxFile">
          {{ importing ? '导入中…' : '选择 XLSX 文件' }}
        </button>
      </section>

      <AppErrorAlert
        v-if="errorPresentation"
        class="workspace__error"
        :presentation="errorPresentation"
      />
      <p v-if="loading" class="notice">正在加载文档…</p>

      <template v-else-if="currentUser">
        <div v-if="hasDocuments" class="document-grid" data-testid="document-list">
          <article
            v-for="document in documents"
            :key="document.id"
            class="document-card"
            :data-document-id="document.id"
          >
            <div class="document-card__icon" aria-hidden="true">▦</div>
            <form
              v-if="editingDocumentId === document.id"
              class="rename-form"
              @submit.prevent="saveRename(document)"
            >
              <label :for="`rename-${document.id}`">文档名称</label>
              <input
                :id="`rename-${document.id}`"
                v-model="renameTitle"
                required
                maxlength="255"
                autocomplete="off"
              />
              <div class="rename-form__actions">
                <button type="submit" :disabled="savingDocumentId === document.id">
                  保存
                </button>
                <button type="button" @click="cancelRename">取消</button>
              </div>
            </form>
            <template v-else>
              <RouterLink
                v-if="currentStatus === 'active'"
                class="document-card__title"
                :to="`/collaborative-sheet/${document.collaborationKey}`"
              >
                {{ document.title }}
              </RouterLink>
              <span v-else class="document-card__title">{{ document.title }}</span>
              <p class="document-card__meta">
                <template v-if="currentStatus === 'active'">
                  {{ roleLabels[document.role] }} · {{ formatUpdatedAt(document.updatedAt) }}
                </template>
                <template v-else>
                  删除于 {{ formatUpdatedAt(document.trashedAt ?? document.updatedAt) }}
                </template>
              </p>
              <div class="document-card__actions">
                <button
                  v-if="currentStatus === 'active'"
                  type="button"
                  @click="openMembers(document)"
                >
                  成员
                </button>
                <button
                  v-if="currentStatus === 'active' && document.role === 'owner'"
                  type="button"
                  @click="openShares(document)"
                >
                  分享
                </button>
                <button
                  v-if="currentStatus === 'active' && document.role !== 'viewer'"
                  type="button"
                  @click="startRename(document)"
                >
                  重命名
                </button>
                <button
                  v-if="currentStatus === 'active' && document.role === 'owner'"
                  type="button"
                  :disabled="operatingDocumentId === document.id"
                  @click="handleTrash(document)"
                >
                  移到回收站
                </button>
                <template v-if="currentStatus === 'trashed'">
                  <button
                    type="button"
                    :disabled="operatingDocumentId === document.id"
                    @click="handleRestore(document)"
                  >
                    恢复
                  </button>
                  <button
                    class="document-card__danger"
                    type="button"
                    :disabled="operatingDocumentId === document.id"
                    @click="handlePermanentDelete(document)"
                  >
                    永久删除
                  </button>
                </template>
              </div>
            </template>
          </article>
        </div>
        <p v-else class="notice">
          {{ currentStatus === 'active' ? '还没有文档，创建第一张协作表格吧。' : '回收站为空。' }}
        </p>
      </template>

      <div v-else class="login-callout">
        <p>登录后查看并创建你的协作文档。</p>
        <RouterLink to="/login">登录 WeaveOffice</RouterLink>
      </div>
    </section>

    <DocumentMembersDialog
      v-if="memberDocument"
      :document="memberDocument"
      @close="memberDocument = null"
      @ownership-transferred="handleOwnershipTransferred"
    />
    <DocumentSharesDialog
      v-if="shareDocument"
      :document="shareDocument"
      @close="shareDocument = null"
    />
  </main>
</template>

<style scoped>
.home-page {
  min-height: 100vh;
  background: #f4f7fb;
}

.topbar {
  display: flex;
  min-height: 4rem;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0 2rem;
  border-bottom: 1px solid #e2e8f0;
  background: #fff;
}

.brand {
  color: #0f172a;
  font-size: 1.15rem;
  font-weight: 900;
  text-decoration: none;
}

.account-row {
  display: flex;
  align-items: center;
  gap: 1rem;
  color: #64748b;
  font-size: 0.85rem;
}

.account-row button,
.document-card__actions button {
  border: 0;
  color: #2563eb;
  background: transparent;
  cursor: pointer;
}

.document-tabs {
  display: flex;
  gap: 0.5rem;
  margin-top: 1.5rem;
}

.document-tabs button {
  min-height: 2.4rem;
  padding: 0 1rem;
  border: 1px solid #cbd5e1;
  border-radius: 999px;
  color: #475569;
  background: #fff;
  cursor: pointer;
}

.document-tabs button.document-tabs__button--active {
  border-color: #17735b;
  color: #fff;
  background: #17735b;
}

.workspace {
  width: min(100% - 2rem, 70rem);
  margin: 0 auto;
  padding: 3rem 0;
}

.workspace__heading h1,
.workspace__heading p,
.eyebrow {
  margin: 0;
}

.workspace__heading h1 {
  margin-top: 0.35rem;
  color: #0f172a;
  font-size: clamp(2rem, 5vw, 3rem);
}

.workspace__heading p:last-child {
  margin-top: 0.75rem;
  color: #64748b;
}

.eyebrow {
  color: #17735b;
  font-size: 0.75rem;
  font-weight: 800;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.create-card {
  display: grid;
  gap: 0.65rem;
  margin-top: 2rem;
  padding: 1.25rem;
  border: 1px solid #dbe5ef;
  border-radius: 1rem;
  background: #fff;
}

.import-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  margin-top: 1rem;
  padding: 1.25rem;
  border: 1px solid #dbe5ef;
  border-radius: 1rem;
  background: #fff;
}

.import-card h2,
.import-card p {
  margin: 0;
}

.import-card h2 {
  color: #334155;
  font-size: 0.92rem;
}

.import-card p {
  margin-top: 0.35rem;
  color: #64748b;
  font-size: 0.84rem;
}

.import-card button {
  min-height: 2.65rem;
  flex: 0 0 auto;
  padding: 0 1rem;
  border: 1px solid #17735b;
  border-radius: 0.65rem;
  color: #17735b;
  background: #fff;
  font-weight: 800;
  cursor: pointer;
}

.import-card button:disabled {
  cursor: wait;
  opacity: 0.65;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  white-space: nowrap;
}

.create-card label,
.rename-form label {
  color: #334155;
  font-size: 0.86rem;
  font-weight: 800;
}

.create-card__controls {
  display: flex;
  gap: 0.75rem;
}

.create-card input,
.rename-form input {
  min-width: 0;
  min-height: 2.65rem;
  flex: 1;
  padding: 0 0.8rem;
  border: 1px solid #cbd5e1;
  border-radius: 0.65rem;
  outline: none;
}

.create-card input:focus,
.rename-form input:focus {
  border-color: #17735b;
  box-shadow: 0 0 0 3px rgb(23 115 91 / 12%);
}

.create-card button,
.rename-form__actions button {
  min-height: 2.65rem;
  padding: 0 1rem;
  border: 0;
  border-radius: 0.65rem;
  color: #fff;
  background: #17735b;
  font-weight: 800;
  cursor: pointer;
}

.create-card button:disabled,
.rename-form__actions button:disabled {
  cursor: wait;
  opacity: 0.65;
}

.notice,
.login-callout {
  margin: 1.5rem 0 0;
  padding: 1rem;
  border-radius: 0.75rem;
  color: #64748b;
  background: #fff;
}

.workspace__error {
  margin-top: 1.5rem;
}

.document-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
  gap: 1rem;
  margin-top: 1.5rem;
}

.document-card {
  position: relative;
  min-height: 10rem;
  padding: 1.2rem;
  border: 1px solid #dbe5ef;
  border-radius: 1rem;
  background: #fff;
  box-shadow: 0 0.5rem 1.5rem rgb(34 66 99 / 5%);
}

.document-card__icon {
  margin-bottom: 1.25rem;
  color: #17735b;
  font-size: 2rem;
}

.document-card__title {
  display: block;
  overflow: hidden;
  color: #0f172a;
  font-weight: 850;
  text-overflow: ellipsis;
  text-decoration: none;
  white-space: nowrap;
}

.document-card__title:hover {
  color: #17735b;
}

.document-card__meta {
  margin: 0.5rem 0 0;
  color: #94a3b8;
  font-size: 0.78rem;
}

.document-card__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-top: 1rem;
}

.document-card__actions button {
  padding: 0;
}

.document-card__actions button:disabled {
  cursor: wait;
  opacity: 0.55;
}

.document-card__actions .document-card__danger {
  color: #dc2626;
}

.rename-form {
  display: grid;
  gap: 0.55rem;
}

.rename-form__actions {
  display: flex;
  gap: 0.5rem;
}

.rename-form__actions button:last-child {
  color: #475569;
  background: #e2e8f0;
}

.login-callout a {
  color: #17735b;
  font-weight: 800;
}

@media (max-width: 640px) {
  .topbar {
    align-items: flex-start;
    padding: 1rem;
  }

  .account-row {
    align-items: flex-end;
    flex-direction: column;
    gap: 0.35rem;
    text-align: right;
  }

  .workspace {
    padding-top: 2rem;
  }

  .create-card__controls {
    flex-direction: column;
  }

  .import-card {
    align-items: stretch;
    flex-direction: column;
  }
}
</style>
