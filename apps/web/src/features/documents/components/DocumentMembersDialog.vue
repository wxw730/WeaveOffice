<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import {
  addDocumentMember,
  listDocumentMembers,
  removeDocumentMember,
  transferDocumentOwnership,
  updateDocumentMemberRole,
  type AssignableDocumentMemberRole,
  type DocumentMember,
  type DocumentSummary,
} from '../document-client'
import {
  toErrorPresentation,
  type ErrorPresentation,
} from '../../../lib/api-client'
import { useErrorMessage } from '../../../lib/error-message'
import { isValidEmailAddress } from '../../../lib/form-validation'

const props = defineProps<{
  document: DocumentSummary
}>()

const emit = defineEmits<{
  close: []
  ownershipTransferred: []
}>()

const members = ref<DocumentMember[]>([])
const loading = ref(true)
const adding = ref(false)
const operatingUserId = ref<string | null>(null)
const ownershipTransferred = ref(false)
const email = ref('')
const newMemberRole = ref<AssignableDocumentMemberRole>('editor')
const successMessage = ref('')
const errorMessage = useErrorMessage()
const canManage = computed(
  () => props.document.role === 'owner' && !ownershipTransferred.value,
)

const roleLabels: Record<DocumentMember['role'], string> = {
  owner: '所有者',
  editor: '可编辑',
  viewer: '只读',
}

function presentError(error: unknown): ErrorPresentation {
  return toErrorPresentation(error, {
    title: '成员操作失败',
    message: '暂时无法完成成员操作，请稍后重试。',
  })
}

function sortMembers(items: DocumentMember[]): DocumentMember[] {
  const roleOrder: Record<DocumentMember['role'], number> = {
    owner: 0,
    editor: 1,
    viewer: 2,
  }

  return [...items].sort(
    (left, right) =>
      roleOrder[left.role] - roleOrder[right.role] ||
      left.displayName.localeCompare(right.displayName, 'zh-CN'),
  )
}

async function loadMembers(): Promise<void> {
  loading.value = true
  errorMessage.close()

  try {
    members.value = sortMembers(await listDocumentMembers(props.document.id))
  } catch (error) {
    errorMessage.show(presentError(error))
  } finally {
    loading.value = false
  }
}

async function handleAddMember(): Promise<void> {
  const normalizedEmail = email.value.trim()

  if (adding.value) return

  errorMessage.close()
  successMessage.value = ''

  if (!normalizedEmail) {
    errorMessage.show({
      title: '请输入成员邮箱',
      message: '请输入已注册用户的邮箱地址。',
    })
    return
  }

  if (!isValidEmailAddress(normalizedEmail)) {
    errorMessage.show({
      title: '邮箱格式不正确',
      message: '请输入类似 name@example.com 的有效邮箱地址。',
    })
    return
  }

  adding.value = true

  try {
    const member = await addDocumentMember(
      props.document.id,
      normalizedEmail,
      newMemberRole.value,
    )
    members.value = sortMembers([...members.value, member])
    email.value = ''
    successMessage.value = `已添加 ${member.displayName}。`
  } catch (error) {
    errorMessage.show(presentError(error))
  } finally {
    adding.value = false
  }
}

async function handleRoleChange(
  member: DocumentMember,
  event: Event,
): Promise<void> {
  const role = (event.target as HTMLSelectElement)
    .value as AssignableDocumentMemberRole

  if (role === member.role || operatingUserId.value) {
    return
  }

  operatingUserId.value = member.userId
  errorMessage.close()
  successMessage.value = ''

  try {
    const updated = await updateDocumentMemberRole(
      props.document.id,
      member.userId,
      role,
    )
    members.value = sortMembers(
      members.value.map((item) =>
        item.userId === updated.userId ? updated : item,
      ),
    )
    successMessage.value = `已将 ${updated.displayName} 设置为${roleLabels[updated.role]}。`
  } catch (error) {
    ;(event.target as HTMLSelectElement).value = member.role
    errorMessage.show(presentError(error))
  } finally {
    operatingUserId.value = null
  }
}

async function handleRemoveMember(member: DocumentMember): Promise<void> {
  if (
    operatingUserId.value ||
    !window.confirm(`确定移除成员“${member.displayName}”吗？`)
  ) {
    return
  }

  operatingUserId.value = member.userId
  errorMessage.close()
  successMessage.value = ''

  try {
    await removeDocumentMember(props.document.id, member.userId)
    members.value = members.value.filter(
      (item) => item.userId !== member.userId,
    )
    successMessage.value = `已移除 ${member.displayName}。`
  } catch (error) {
    errorMessage.show(presentError(error))
  } finally {
    operatingUserId.value = null
  }
}

async function handleTransferOwnership(member: DocumentMember): Promise<void> {
  if (
    operatingUserId.value ||
    !window.confirm(
      `确定将“${props.document.title}”的所有权转让给“${member.displayName}”吗？转让后你将变为编辑者。`,
    )
  ) {
    return
  }

  operatingUserId.value = member.userId
  errorMessage.close()
  successMessage.value = ''

  try {
    members.value = sortMembers(
      await transferDocumentOwnership(props.document.id, member.userId),
    )
    ownershipTransferred.value = true
    successMessage.value = `已将所有权转让给 ${member.displayName}，你现在是编辑者。`
    emit('ownershipTransferred')
  } catch (error) {
    errorMessage.show(presentError(error))
  } finally {
    operatingUserId.value = null
  }
}

function handleDialogKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    emit('close')
  }
}

onMounted(() => void loadMembers())
</script>

<template>
  <Teleport to="body">
    <div class="members-dialog__backdrop" @click.self="emit('close')">
      <section
        class="members-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="members-dialog-title"
        tabindex="-1"
        @keydown="handleDialogKeydown"
      >
        <header class="members-dialog__header">
          <div>
            <p>成员与权限</p>
            <h2 id="members-dialog-title">{{ document.title }}</h2>
          </div>
          <button type="button" aria-label="关闭成员管理" @click="emit('close')">
            ×
          </button>
        </header>

        <form
          v-if="canManage"
          class="member-invite"
          novalidate
          @submit.prevent="handleAddMember"
        >
          <label for="member-email">通过已注册邮箱添加成员</label>
          <div class="member-invite__controls">
            <input
              id="member-email"
              v-model="email"
              type="email"
              required
              maxlength="320"
              autocomplete="off"
              placeholder="name@example.com"
            />
            <select v-model="newMemberRole" aria-label="新成员权限">
              <option value="editor">可编辑</option>
              <option value="viewer">只读</option>
            </select>
            <button type="submit" :disabled="adding">
              {{ adding ? '添加中…' : '添加成员' }}
            </button>
          </div>
          <p>对方需要先注册 WeaveOffice；邮件邀请将在分享功能阶段提供。</p>
        </form>

        <p v-else class="members-dialog__readonly">
          你可以查看成员列表；只有文档所有者可以调整权限。
        </p>

        <p v-if="successMessage" class="members-dialog__success" role="status">
          {{ successMessage }}
        </p>
        <p v-if="loading" class="members-dialog__loading">正在加载成员…</p>

        <ul v-else class="member-list" data-testid="document-member-list">
          <li v-for="member in members" :key="member.userId" class="member-row">
            <span class="member-row__avatar" aria-hidden="true">
              {{ member.displayName.slice(0, 1).toUpperCase() }}
            </span>
            <div class="member-row__identity">
              <strong>{{ member.displayName }}</strong>
              <span>{{ member.email }}</span>
            </div>
            <span v-if="member.role === 'owner'" class="member-row__owner">
              所有者
            </span>
            <template v-else-if="canManage">
              <select
                :value="member.role"
                :aria-label="`${member.displayName}的权限`"
                :disabled="operatingUserId === member.userId"
                @change="handleRoleChange(member, $event)"
              >
                <option value="editor">可编辑</option>
                <option value="viewer">只读</option>
              </select>
              <div class="member-row__actions">
                <button
                  type="button"
                  :disabled="operatingUserId === member.userId"
                  @click="handleTransferOwnership(member)"
                >
                  转让所有权
                </button>
                <button
                  class="member-row__remove"
                  type="button"
                  :disabled="operatingUserId === member.userId"
                  @click="handleRemoveMember(member)"
                >
                  移除
                </button>
              </div>
            </template>
            <span v-else class="member-row__role">{{ roleLabels[member.role] }}</span>
          </li>
        </ul>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.members-dialog__backdrop {
  position: fixed;
  z-index: 1000;
  inset: 0;
  display: grid;
  padding: 1rem;
  overflow-y: auto;
  place-items: center;
  background: rgb(15 23 42 / 48%);
}

.members-dialog {
  width: min(100%, 46rem);
  max-height: min(48rem, calc(100vh - 2rem));
  overflow-y: auto;
  border-radius: 1rem;
  background: #fff;
  box-shadow: 0 1.5rem 4rem rgb(15 23 42 / 24%);
}

.members-dialog__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  padding: 1.3rem 1.5rem;
  border-bottom: 1px solid #e2e8f0;
}

.members-dialog__header p,
.members-dialog__header h2 {
  margin: 0;
}

.members-dialog__header p {
  color: #17735b;
  font-size: 0.78rem;
  font-weight: 800;
}

.members-dialog__header h2 {
  margin-top: 0.25rem;
  color: #0f172a;
  font-size: 1.25rem;
}

.members-dialog__header button {
  border: 0;
  color: #64748b;
  background: transparent;
  font-size: 1.75rem;
  cursor: pointer;
}

.member-invite {
  display: grid;
  gap: 0.55rem;
  margin: 1.25rem 1.5rem;
  padding: 1rem;
  border-radius: 0.8rem;
  background: #f1f5f9;
}

.member-invite label {
  color: #334155;
  font-size: 0.86rem;
  font-weight: 800;
}

.member-invite__controls {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  gap: 0.6rem;
}

.member-invite input,
.member-invite select,
.member-row select {
  min-width: 0;
  min-height: 2.5rem;
  padding: 0 0.7rem;
  border: 1px solid #cbd5e1;
  border-radius: 0.55rem;
  background: #fff;
}

.member-invite button {
  padding: 0 1rem;
  border: 0;
  border-radius: 0.55rem;
  color: #fff;
  background: #17735b;
  font-weight: 800;
  cursor: pointer;
}

.member-invite button:disabled,
.member-row button:disabled,
.member-row select:disabled {
  cursor: wait;
  opacity: 0.6;
}

.member-invite p,
.members-dialog__readonly,
.members-dialog__loading {
  margin: 0;
  color: #64748b;
  font-size: 0.8rem;
}

.members-dialog__readonly,
.members-dialog__loading {
  margin: 1.25rem 1.5rem;
}

.members-dialog__success {
  margin: 1rem 1.5rem;
}

.members-dialog__success {
  padding: 0.75rem;
  border: 1px solid #bbf7d0;
  border-radius: 0.7rem;
  color: #166534;
  background: #f0fdf4;
}

.member-list {
  display: grid;
  gap: 0;
  margin: 0;
  padding: 0 1.5rem 1.5rem;
  list-style: none;
}

.member-row {
  display: grid;
  grid-template-columns: auto minmax(8rem, 1fr) auto auto;
  align-items: center;
  gap: 0.8rem;
  padding: 0.9rem 0;
  border-bottom: 1px solid #edf2f7;
}

.member-row:last-child {
  border-bottom: 0;
}

.member-row__avatar {
  display: grid;
  width: 2.25rem;
  height: 2.25rem;
  place-items: center;
  border-radius: 50%;
  color: #fff;
  background: #17735b;
  font-weight: 850;
}

.member-row__identity {
  display: grid;
  min-width: 0;
}

.member-row__identity strong {
  overflow: hidden;
  color: #0f172a;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.member-row__identity span,
.member-row__role {
  overflow: hidden;
  color: #64748b;
  font-size: 0.78rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.member-row__owner {
  padding: 0.35rem 0.6rem;
  border-radius: 999px;
  color: #166534;
  background: #dcfce7;
  font-size: 0.78rem;
  font-weight: 800;
}

.member-row__actions {
  display: flex;
  gap: 0.55rem;
}

.member-row__actions button {
  padding: 0;
  border: 0;
  color: #2563eb;
  background: transparent;
  font-size: 0.78rem;
  cursor: pointer;
}

.member-row__actions .member-row__remove {
  color: #dc2626;
}

@media (max-width: 640px) {
  .member-invite__controls {
    grid-template-columns: 1fr;
  }

  .member-invite button {
    min-height: 2.5rem;
  }

  .member-row {
    grid-template-columns: auto minmax(0, 1fr) auto;
  }

  .member-row__actions {
    grid-column: 2 / -1;
  }
}
</style>
