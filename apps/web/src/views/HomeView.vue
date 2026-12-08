<script setup lang="ts">
import {
  FileInput,
  FilePlusCorner,
  FileSpreadsheet,
  Table2,
} from '@lucide/vue'
import {
  MAX_DOCX_FILE_SIZE_BYTES,
  MAX_XLSX_FILE_SIZE_BYTES,
} from '@weaveoffice/shared'
import {
  ElAside,
  ElAvatar,
  ElButton,
  ElContainer,
  ElDialog,
  ElEmpty,
  ElForm,
  ElFormItem,
  ElHeader,
  ElInput,
  ElMain,
  ElMenu,
  ElMenuItem,
  ElMessage,
  ElMessageBox,
  ElResult,
  ElSkeleton,
  ElTable,
  ElTableColumn,
  ElTag,
  type MessageHandler,
} from 'element-plus'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/aside/style/css'
import 'element-plus/es/components/avatar/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/container/style/css'
import 'element-plus/es/components/dialog/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/form/style/css'
import 'element-plus/es/components/form-item/style/css'
import 'element-plus/es/components/header/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/main/style/css'
import 'element-plus/es/components/menu/style/css'
import 'element-plus/es/components/menu-item/style/css'
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/message-box/style/css'
import 'element-plus/es/components/result/style/css'
import 'element-plus/es/components/skeleton/style/css'
import 'element-plus/es/components/table/style/css'
import 'element-plus/es/components/table-column/style/css'
import 'element-plus/es/components/tag/style/css'

import { currentUser, ensureCurrentUser, logout } from '../features/auth'
import DocumentMembersDialog from '../features/documents/components/DocumentMembersDialog.vue'
import DocumentSharesDialog from '../features/documents/components/DocumentSharesDialog.vue'
import DocumentVersionPreviewDialog from '../features/document-versions/DocumentVersionPreviewDialog.vue'
import {
  createDocument,
  importDocxDocument,
  importSpreadsheetDocument,
  listDocuments,
  permanentlyDeleteDocument,
  renameDocument,
  restoreDocument,
  trashDocument,
  type DocumentStatus,
  type DocumentSummary,
  type DocumentType,
} from '../features/documents'
import {
  toErrorPresentation,
  type ErrorPresentation,
} from '../lib/api-client'
import { reserveDocumentWindow, type ReservedDocumentWindow } from '../lib/reserve-document-window'

type DocumentView = 'owned' | 'participating' | 'trashed'

const router = useRouter()
const documents = ref<DocumentSummary[]>([])
const currentView = ref<DocumentView>('owned')
const loading = ref(true)
const creating = ref(false)
const createDialogOpen = ref(false)
const importing = ref(false)
const importInput = ref<HTMLInputElement | null>(null)
const importingDocx = ref(false)
const docxImportInput = ref<HTMLInputElement | null>(null)
const newDocumentType = ref<DocumentType>('spreadsheet')
const newDocumentTitle = ref('未命名表格')
const editingDocumentId = ref<string | null>(null)
const renameTitle = ref('')
const savingDocumentId = ref<string | null>(null)
const operatingDocumentId = ref<string | null>(null)
const memberDocument = ref<DocumentSummary | null>(null)
const shareDocument = ref<DocumentSummary | null>(null)
const versionPreviewDocument = ref<DocumentSummary | null>(null)
let activeErrorMessage: MessageHandler | null = null
let loadRequestSequence = 0
let viewActive = true
const pendingDocumentWindows = new Set<ReservedDocumentWindow>()

const currentStatus = computed<DocumentStatus>(() =>
  currentView.value === 'trashed' ? 'trashed' : 'active',
)
const visibleDocuments = computed(() => {
  if (currentView.value === 'owned') {
    return documents.value.filter((document) => document.role === 'owner')
  }

  if (currentView.value === 'participating') {
    return documents.value.filter((document) => document.role !== 'owner')
  }

  return documents.value
})
const pageTitle = computed(() => {
  const titles: Record<DocumentView, string> = {
    owned: '我的文档',
    participating: '我参与的',
    trashed: '回收站',
  }

  return titles[currentView.value]
})
const pageDescription = computed(() => {
  const descriptions: Record<DocumentView, string> = {
    owned: '管理你创建的表格，或开始一份新的协作文档。',
    participating: '查看其他成员邀请你参与编辑或阅读的文档。',
    trashed: '已删除的文档可以恢复，也可以永久删除。',
  }

  return descriptions[currentView.value]
})
const emptyState = computed(() => {
  const messages: Record<DocumentView, { title: string; description: string }> = {
    owned: {
      title: '还没有自己创建的文档',
      description: '新建空白内容，或从 XLSX、DOCX 文件导入。',
    },
    participating: {
      title: '还没有参与的文档',
      description: '其他用户将你添加为成员后，文档会显示在这里。',
    },
    trashed: {
      title: '回收站为空',
      description: '你移入回收站的文档会暂时保留在这里。',
    },
  }

  return messages[currentView.value]
})
const accountInitial = computed(
  () => currentUser.value?.userName.trim().charAt(0).toUpperCase() || 'W',
)
const createDialogTitle = computed(() =>
  newDocumentType.value === 'spreadsheet' ? '创建协作表格' : '创建在线文档',
)
const createFieldLabel = computed(() =>
  newDocumentType.value === 'spreadsheet' ? '新建协作表格' : '新建在线文档',
)

const roleLabels: Record<DocumentSummary['role'], string> = {
  owner: '所有者',
  editor: '可编辑',
  viewer: '只读',
}
const roleTagTypes: Record<
  DocumentSummary['role'],
  'primary' | 'success' | 'info'
> = {
  owner: 'success',
  editor: 'primary',
  viewer: 'info',
}

const documentTypeLabels: Record<DocumentType, string> = {
  spreadsheet: '电子表格',
  document: '在线文档',
}

function documentRoute(document: Pick<DocumentSummary, 'collaborationKey' | 'type'>) {
  return {
    name:
      document.type === 'spreadsheet'
        ? 'collaborative-sheet'
        : 'collaborative-document',
    params: { documentId: document.collaborationKey },
  }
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

function clearHomeError(): void {
  activeErrorMessage?.close()
  activeErrorMessage = null
}

function showHomeError(presentation: ErrorPresentation): void {
  if (!viewActive) {
    return
  }

  clearHomeError()
  activeErrorMessage = ElMessage({
    type: 'error',
    message: `${presentation.title}：${presentation.message}`,
    duration: 5_000,
    showClose: true,
  })
}

function deactivateHomeView(): void {
  viewActive = false
  loadRequestSequence += 1
  versionPreviewDocument.value = null
  for (const pendingWindow of pendingDocumentWindows) pendingWindow.cancel()
  pendingDocumentWindows.clear()
  clearHomeError()
}

function prepareDocumentWindow(): ReservedDocumentWindow {
  const pendingWindow = reserveDocumentWindow()
  pendingDocumentWindows.add(pendingWindow)
  return pendingWindow
}

function openSavedDocument(document: DocumentSummary, pendingWindow: ReservedDocumentWindow): void {
  if (!viewActive) return
  if (currentStatus.value === 'active') documents.value.unshift(document)
  if (!pendingWindow.open(router.resolve(documentRoute(document)).href)) {
    ElMessage({
      type: 'warning',
      message: '文档已保存，但新窗口未能打开。请在“我的文档”列表点击文档名称打开。',
      duration: 8_000,
      showClose: true,
    })
  }
}

function finishDocumentWindow(pendingWindow: ReservedDocumentWindow): void {
  pendingDocumentWindows.delete(pendingWindow)
  pendingWindow.cancel()
}

function documentRowClassName(): string {
  return 'document-card'
}

function asDocumentSummary(value: unknown): DocumentSummary {
  return value as DocumentSummary
}

function roleLabel(value: unknown): string {
  return roleLabels[asDocumentSummary(value).role]
}

function roleTagType(value: unknown): 'primary' | 'success' | 'info' {
  return roleTagTypes[asDocumentSummary(value).role]
}

function documentTypeLabel(value: unknown): string {
  return documentTypeLabels[asDocumentSummary(value).type]
}

async function loadDocuments(): Promise<void> {
  const status = currentStatus.value
  const requestSequence = ++loadRequestSequence

  loading.value = true
  clearHomeError()

  try {
    const user = await ensureCurrentUser()
    const nextDocuments = user ? await listDocuments(status) : []

    if (viewActive && requestSequence === loadRequestSequence) {
      documents.value = nextDocuments
    }
  } catch (error) {
    if (requestSequence === loadRequestSequence) {
      showHomeError(presentDocumentError(error))
    }
  } finally {
    if (viewActive && requestSequence === loadRequestSequence) {
      loading.value = false
    }
  }
}

async function switchView(view: DocumentView): Promise<void> {
  if (currentView.value !== view) {
    currentView.value = view
    memberDocument.value = null
    shareDocument.value = null
    versionPreviewDocument.value = null
    cancelRename()
  }

  await loadDocuments()
}

function handleMenuSelect(index: string): void {
  if (index === 'owned' || index === 'participating' || index === 'trashed') {
    void switchView(index)
  }
}

function openCreateDialog(type: DocumentType = 'spreadsheet'): void {
  newDocumentType.value = type
  newDocumentTitle.value = type === 'spreadsheet' ? '未命名表格' : '未命名文档'
  createDialogOpen.value = true
  clearHomeError()
}

function openMembers(document: DocumentSummary): void {
  memberDocument.value = document
  clearHomeError()
}

function openShares(document: DocumentSummary): void {
  shareDocument.value = document
  clearHomeError()
}

function openVersionPreview(document: DocumentSummary): void {
  if (currentStatus.value !== 'active' || document.status !== 'active') return
  versionPreviewDocument.value = document
  clearHomeError()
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
  clearHomeError()
  const pendingWindow = prepareDocumentWindow()

  try {
    const document = await createDocument(title, newDocumentType.value)
    if (!viewActive) return
    createDialogOpen.value = false
    openSavedDocument(document, pendingWindow)
  } catch (error) {
    showHomeError(presentDocumentError(error))
  } finally {
    finishDocumentWindow(pendingWindow)
    creating.value = false
  }
}

function selectXlsxFile(): void {
  if (!importing.value && !importingDocx.value) {
    importInput.value?.click()
  }
}

function selectDocxFile(): void {
  if (!importing.value && !importingDocx.value) {
    docxImportInput.value?.click()
  }
}

async function handleImportFile(event: Event): Promise<void> {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''

  if (!file || importing.value) {
    return
  }

  if (!/\.xlsx?$/iu.test(file.name)) {
    showHomeError({
      title: '文件格式不支持',
      message: '请选择 .xls 或 .xlsx 格式的 Excel 工作簿。',
    })
    return
  }

  if (file.size > MAX_XLSX_FILE_SIZE_BYTES) {
    showHomeError({
      title: '文件过大',
      message: '请选择不超过 20 MB 的 .xls 或 .xlsx 文件。',
    })
    return
  }

  importing.value = true
  clearHomeError()
  const pendingWindow = prepareDocumentWindow()

  try {
    const result = await importSpreadsheetDocument(file)
    if (!viewActive) return

    if (result.import.warnings.length > 0) {
      ElMessage({
        type: 'warning',
        message: `表格已导入：${result.import.warnings.join('；')}`,
        duration: 8_000,
        showClose: true,
      })
    }

    openSavedDocument(result.document, pendingWindow)
  } catch (error) {
    showHomeError(
      toErrorPresentation(error, {
        title: '导入失败',
        message: '暂时无法导入该表格，请稍后重试。',
      }),
    )
  } finally {
    finishDocumentWindow(pendingWindow)
    importing.value = false
  }
}

async function handleDocxImportFile(event: Event): Promise<void> {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''

  if (!file || importingDocx.value || importing.value) return

  if (!file.name.toLowerCase().endsWith('.docx')) {
    showHomeError({
      title: '文件格式不支持',
      message: '当前仅支持导入 .docx 格式的 Word 文档。',
    })
    return
  }
  if (file.size > MAX_DOCX_FILE_SIZE_BYTES) {
    showHomeError({
      title: '文件过大',
      message: '请选择不超过 20 MB 的 .docx 文件。',
    })
    return
  }

  importingDocx.value = true
  clearHomeError()
  const pendingWindow = prepareDocumentWindow()
  try {
    const result = await importDocxDocument(file)
    if (!viewActive) return
    if (result.import.warnings.length > 0) {
      ElMessage({
        type: 'warning',
        message: `文档已导入：${result.import.warnings.join('；')}`,
        duration: 8_000,
        showClose: true,
      })
    }
    openSavedDocument(result.document, pendingWindow)
  } catch (error) {
    showHomeError(
      toErrorPresentation(error, {
        title: '导入失败',
        message: '暂时无法导入该 Word 文档，请稍后重试。',
      }),
    )
  } finally {
    finishDocumentWindow(pendingWindow)
    importingDocx.value = false
  }
}

function startRename(document: DocumentSummary): void {
  editingDocumentId.value = document.id
  renameTitle.value = document.title
  clearHomeError()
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
  clearHomeError()

  try {
    const updated = await renameDocument(document.id, title)
    const index = documents.value.findIndex((item) => item.id === updated.id)

    if (index >= 0) {
      documents.value[index] = updated
    }

    cancelRename()
  } catch (error) {
    showHomeError(presentDocumentError(error))
  } finally {
    savingDocumentId.value = null
  }
}

async function handleTrash(document: DocumentSummary): Promise<void> {
  if (operatingDocumentId.value) return

  operatingDocumentId.value = document.id

  try {
    try {
      await ElMessageBox.confirm(
        `确定将“${document.title}”移到回收站吗？`,
        '移到回收站',
        {
          type: 'warning',
          confirmButtonText: '确定',
          cancelButtonText: '取消',
        },
      )
    } catch {
      return
    }

    clearHomeError()
    await trashDocument(document.id)
    documents.value = documents.value.filter((item) => item.id !== document.id)
  } catch (error) {
    showHomeError(presentDocumentError(error))
  } finally {
    operatingDocumentId.value = null
  }
}

async function handleRestore(document: DocumentSummary): Promise<void> {
  if (operatingDocumentId.value) {
    return
  }

  operatingDocumentId.value = document.id
  clearHomeError()

  try {
    await restoreDocument(document.id)
    documents.value = documents.value.filter((item) => item.id !== document.id)
  } catch (error) {
    showHomeError(presentDocumentError(error))
  } finally {
    operatingDocumentId.value = null
  }
}

async function handlePermanentDelete(document: DocumentSummary): Promise<void> {
  if (
    operatingDocumentId.value ||
    !window.confirm(
      `永久删除“${document.title}”后，文档内容将无法恢复。确定继续吗？`,
    )
  ) {
    return
  }

  operatingDocumentId.value = document.id
  clearHomeError()

  try {
    await permanentlyDeleteDocument(document.id)
    documents.value = documents.value.filter((item) => item.id !== document.id)
  } catch (error) {
    showHomeError(presentDocumentError(error))
  } finally {
    operatingDocumentId.value = null
  }
}

const handleLogout = async (): Promise<void> => {
  await logout()
  await router.push('/login')
}

onBeforeRouteLeave(() => {
  deactivateHomeView()
})
onBeforeUnmount(deactivateHomeView)
onMounted(() => void loadDocuments())
</script>

<template>
  <el-container class="home-page" direction="vertical">
    <el-header class="topbar">
      <RouterLink class="brand" to="/" aria-label="CebOffice 首页">
        <img
          class="brand__mark"
          src="/small_logo.png"
          alt=""
          aria-hidden="true"
        />
        <span>CebOffice</span>
      </RouterLink>
      <div v-if="currentUser" class="account-row">
        <el-avatar :size="34">{{ accountInitial }}</el-avatar>
        <span class="account-row__identity">
          <strong>{{ currentUser.userName }}</strong>
          <small>工号：{{ currentUser.userId }}</small>
        </span>
        <el-button text @click="handleLogout">退出登录</el-button>
      </div>
    </el-header>

    <el-container class="workspace-shell">
      <el-aside v-if="currentUser || loading" class="sidebar" width="220px">
        <template v-if="currentUser">
          <p class="sidebar__label">工作空间</p>
          <el-menu
            class="sidebar__menu"
            :default-active="currentView"
            @select="handleMenuSelect"
          >
            <el-menu-item index="owned">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h4l2 2h5A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5z" />
              </svg>
              <span>我的文档</span>
            </el-menu-item>
            <el-menu-item index="participating">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M16 19v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 17.5V19M10 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6m6-1a2.5 2.5 0 0 1 0 5m1.5 1a3 3 0 0 1 2.5 3" />
              </svg>
              <span>我参与的</span>
            </el-menu-item>
            <el-menu-item index="trashed">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5" />
              </svg>
              <span>回收站</span>
            </el-menu-item>
          </el-menu>
        </template>
        <el-skeleton v-else class="sidebar-loading" :rows="3" animated />
      </el-aside>

      <el-main class="workspace">
        <div class="workspace__heading">
          <div>
            <h1>{{ pageTitle }}</h1>
            <p>{{ pageDescription }}</p>
          </div>
          <div
            v-if="currentUser && currentView !== 'trashed'"
            class="workspace__actions"
          >
            <input
              ref="importInput"
              class="visually-hidden"
              type="file"
              accept=".xls,.xlsx,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              @change="handleImportFile"
            />
            <input
              ref="docxImportInput"
              class="visually-hidden"
              type="file"
              accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              @change="handleDocxImportFile"
            />
            <el-button
              :loading="importingDocx"
              :disabled="importing"
              @click="selectDocxFile"
            >
              <FileInput
                v-if="!importingDocx"
                class="workspace-action__icon"
                aria-hidden="true"
              />
              {{ importingDocx ? '导入中…' : '导入 DOCX' }}
            </el-button>
            <el-button
              :loading="importing"
              :disabled="importingDocx"
              @click="selectXlsxFile"
            >
              <FileSpreadsheet
                v-if="!importing"
                class="workspace-action__icon"
                aria-hidden="true"
              />
              {{ importing ? '导入中…' : '导入 Excel' }}
            </el-button>
            <el-button type="primary" @click="openCreateDialog('document')">
              <FilePlusCorner
                class="workspace-action__icon"
                aria-hidden="true"
              />
              新建文档
            </el-button>
            <el-button type="primary" @click="openCreateDialog('spreadsheet')">
              <Table2
                class="workspace-action__icon"
                aria-hidden="true"
              />
              新建表格
            </el-button>
          </div>
        </div>

        <section v-if="currentUser" class="document-panel" aria-live="polite">
          <div class="document-panel__summary">
            <strong>{{ pageTitle }}</strong>
            <span v-if="!loading">共 {{ visibleDocuments.length }} 个文档</span>
          </div>

          <el-skeleton v-if="loading" class="document-loading" :rows="5" animated />

          <el-table
            v-else-if="visibleDocuments.length > 0"
            class="document-grid"
            data-testid="document-list"
            :data="visibleDocuments"
            :row-class-name="documentRowClassName"
            row-key="id"
            table-layout="fixed"
          >
            <el-table-column label="文档名称" min-width="300">
              <template #default="{ row: document }">
                <div
                  class="document-card__main"
                  :data-document-id="document.id"
                >
                  <div
                    class="document-card__icon"
                    :class="`document-card__icon--${document.type}`"
                    aria-hidden="true"
                  >
                    <svg viewBox="0 0 24 24">
                      <path
                        v-if="document.type === 'spreadsheet'"
                        d="M6 3h9l4 4v14H6zM15 3v5h4M9 11h7M9 15h7M12 11v7"
                      />
                      <path
                        v-else
                        d="M6 3h9l4 4v14H6zM15 3v5h4M9 12h7M9 16h5"
                      />
                    </svg>
                  </div>
                  <el-form
                    v-if="editingDocumentId === document.id"
                    class="rename-form"
                    @submit.prevent="saveRename(asDocumentSummary(document))"
                  >
                    <label class="visually-hidden" :for="`rename-${document.id}`">
                      文档名称
                    </label>
                    <el-input
                      :id="`rename-${document.id}`"
                      v-model="renameTitle"
                      maxlength="255"
                      autocomplete="off"
                      aria-label="文档名称"
                    />
                    <el-button
                      native-type="submit"
                      type="primary"
                      size="small"
                      :loading="savingDocumentId === document.id"
                    >
                      保存
                    </el-button>
                    <el-button size="small" @click="cancelRename">取消</el-button>
                  </el-form>
                  <div v-else class="document-card__name">
                    <RouterLink
                      v-if="currentStatus === 'active'"
                      class="document-card__title"
                      :to="documentRoute(asDocumentSummary(document))"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {{ document.title }}
                    </RouterLink>
                    <span v-else class="document-card__title">{{ document.title }}</span>
                    <small>{{ documentTypeLabel(document) }}</small>
                  </div>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="权限" width="100">
              <template #default="{ row: document }">
                <el-tag :type="roleTagType(document)" effect="light">
                  {{ roleLabel(document) }}
                </el-tag>
              </template>
            </el-table-column>

            <el-table-column
              :label="currentView === 'trashed' ? '删除时间' : '最近修改'"
              width="190"
            >
              <template #default="{ row: document }">
                <time
                  class="document-card__time"
                  :datetime="currentView === 'trashed' ? document.trashedAt ?? document.updatedAt : document.updatedAt"
                >
                  {{
                    formatUpdatedAt(
                      currentView === 'trashed'
                        ? document.trashedAt ?? document.updatedAt
                        : document.updatedAt,
                    )
                  }}
                </time>
              </template>
            </el-table-column>

            <el-table-column label="操作" width="390" align="right">
              <template #default="{ row: document }">
                <div class="document-card__actions">
                  <el-button
                    v-if="currentStatus === 'active'"
                    link
                    type="primary"
                    @click="openMembers(asDocumentSummary(document))"
                  >
                    成员
                  </el-button>
                  <el-button
                    v-if="currentStatus === 'active' && document.role === 'owner'"
                    link
                    type="primary"
                    @click="openShares(asDocumentSummary(document))"
                  >
                    分享
                  </el-button>
                  <el-button
                    v-if="currentStatus === 'active' && document.role !== 'viewer'"
                    link
                    type="primary"
                    @click="startRename(asDocumentSummary(document))"
                  >
                    重命名
                  </el-button>
                  <el-button
                    v-if="currentStatus === 'active' && document.role === 'owner'"
                    link
                    type="primary"
                    :loading="operatingDocumentId === document.id"
                    @click="handleTrash(asDocumentSummary(document))"
                  >
                    移到回收站
                  </el-button>
                  <template v-if="currentStatus === 'trashed'">
                    <el-button
                      link
                      type="primary"
                      :loading="operatingDocumentId === document.id"
                      @click="handleRestore(asDocumentSummary(document))"
                    >
                      恢复
                    </el-button>
                    <el-button
                      link
                      type="danger"
                      :loading="operatingDocumentId === document.id"
                      @click="handlePermanentDelete(asDocumentSummary(document))"
                    >
                      永久删除
                    </el-button>
                  </template>
                  <el-button
                    v-if="currentStatus === 'active'"
                    link
                    type="primary"
                    :disabled="operatingDocumentId === document.id"
                    @click="openVersionPreview(asDocumentSummary(document))"
                  >
                    预览版本
                  </el-button>
                </div>
              </template>
            </el-table-column>
          </el-table>

          <el-empty
            v-else
            :description="`${emptyState.title}。${emptyState.description}`"
          >
            <div v-if="currentView === 'owned'" class="empty-state__actions">
              <el-button @click="openCreateDialog('document')">
                新建在线文档
              </el-button>
              <el-button type="primary" @click="openCreateDialog('spreadsheet')">
                新建第一张表格
              </el-button>
            </div>
          </el-empty>
        </section>

        <el-skeleton
          v-else-if="loading"
          class="workspace-initializing"
          :rows="8"
          animated
        />

        <el-result
          v-else
          title="登录后使用文档工作台"
          sub-title="登录后可以查看、创建和协作编辑文档。"
        >
          <template #extra>
            <RouterLink to="/login">
              <el-button type="primary">登录 CebOffice</el-button>
            </RouterLink>
          </template>
        </el-result>
      </el-main>
    </el-container>

    <el-dialog
      v-model="createDialogOpen"
      :title="createDialogTitle"
      width="440px"
      :close-on-click-modal="!creating"
      :close-on-press-escape="!creating"
      :show-close="!creating"
      align-center
    >
      <el-form label-position="top" @submit.prevent="handleCreateDocument">
        <el-form-item :label="createFieldLabel" required>
          <el-input
            v-model="newDocumentTitle"
            maxlength="255"
            autocomplete="off"
            autofocus
            :aria-label="createFieldLabel"
          />
        </el-form-item>
        <p class="create-dialog__hint">
          创建后会在新窗口打开，并自动保存到“我的文档”。
        </p>
        <div class="create-dialog__actions">
          <el-button :disabled="creating" @click="createDialogOpen = false">
            取消
          </el-button>
          <el-button
            native-type="submit"
            type="primary"
            :loading="creating"
          >
            {{ creating ? '创建中…' : '新建并打开' }}
          </el-button>
        </div>
      </el-form>
    </el-dialog>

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
    <DocumentVersionPreviewDialog
      v-if="versionPreviewDocument"
      :key="versionPreviewDocument.collaborationKey"
      :document="versionPreviewDocument"
      @close="versionPreviewDocument = null"
    />
  </el-container>
</template>

<style scoped src="./HomeView.css"></style>
