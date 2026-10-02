<script setup lang="ts">
import type { ICollaborator } from '@univerjs/protocol'
import { UnitRole } from '@univerjs/protocol'
import { EditStateEnum, ViewStateEnum } from '@univerjs/sheets'
import {
  ElButton,
  ElDialog,
  ElEmpty,
  ElInput,
  ElMessage,
  ElMessageBox,
  ElRadio,
  ElRadioGroup,
  ElTag,
  ElTree,
  type TreeInstance,
} from 'element-plus'
import { computed, nextTick, onMounted, ref, watch } from 'vue'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/dialog/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/message-box/style/css'
import 'element-plus/es/components/radio/style/css'
import 'element-plus/es/components/tag/style/css'
import 'element-plus/es/components/tree/style/css'

import type { SpreadsheetPermissionViewMode } from '../collaboration'
import type {
  SpreadsheetPermissionDirectoryNode,
  SpreadsheetPermissionUserSelectorBridge,
} from './spreadsheet-permission-user-selector'
import { getSpreadsheetPermissionDirectoryMembers } from './spreadsheet-permission-user-selector'
import {
  reconcileSpreadsheetPermissionEditSelection,
  spreadsheetPermissionCollaboratorUserId,
  uniqueSpreadsheetPermissionCollaborators,
} from './spreadsheet-permission-user-selection'

const props = defineProps<{
  bridge: SpreadsheetPermissionUserSelectorBridge
  editState: EditStateEnum
  onEditStateChange(value: EditStateEnum): void
  onViewStateChange(value: ViewStateEnum): void
  permissionId: string
  viewState: ViewStateEnum
}>()

type PickerTarget = 'edit' | 'view'

const directory = ref<SpreadsheetPermissionDirectoryNode[]>([])
const editSelected = ref<ICollaborator[]>([])
const loading = ref(false)
const pickerTarget = ref<PickerTarget>('edit')
const pickerVisible = ref(false)
const searchText = ref('')
const tree = ref<TreeInstance>()
const viewMode = ref<SpreadsheetPermissionViewMode>('allMembers')
const viewSelected = ref<ICollaborator[]>([])

function collaboratorUserId(collaborator: ICollaborator): string {
  return spreadsheetPermissionCollaboratorUserId(collaborator)
}

const editUserIds = computed(() =>
  editSelected.value.map(collaboratorUserId),
)
const editUserIdSet = computed(() => new Set(editUserIds.value))
const viewUserIds = computed(() =>
  viewSelected.value.map(collaboratorUserId),
)
const pickerTitle = computed(() =>
  pickerTarget.value === 'edit' ? '添加编辑成员' : '添加查看成员',
)
const pickerDirectory = computed(() =>
  decorateDirectory(directory.value, pickerTarget.value),
)

function decorateDirectory(
  nodes: readonly SpreadsheetPermissionDirectoryNode[],
  target: PickerTarget,
): SpreadsheetPermissionDirectoryNode[] {
  return nodes.map((node) => ({
    ...node,
    disabled:
      node.type === 'user' &&
      (target === 'edit'
        ? node.member?.role !== 'editor'
        : editUserIdSet.value.has(node.id)),
    children: node.children
      ? decorateDirectory(node.children, target)
      : undefined,
  }))
}

function createCollaborator(
  node: SpreadsheetPermissionDirectoryNode,
  role: UnitRole,
): ICollaborator | undefined {
  if (node.type !== 'user' || !node.member || node.disabled) return undefined
  return {
    id: node.member.id,
    role,
    subject: {
      avatar: node.member.avatar ?? '',
      name: node.member.userName,
      userID: node.member.id,
    },
  }
}

function flattenNodes(
  nodes: readonly SpreadsheetPermissionDirectoryNode[],
): SpreadsheetPermissionDirectoryNode[] {
  return nodes.flatMap((node) => [node, ...flattenNodes(node.children ?? [])])
}

function uniqueCollaborators(
  collaborators: readonly ICollaborator[],
): ICollaborator[] {
  return uniqueSpreadsheetPermissionCollaborators(collaborators)
}

function syncEditSelection(): void {
  props.bridge.setSelected(editSelected.value)
}

function syncViewSelection(): void {
  viewSelected.value = uniqueCollaborators(viewSelected.value).filter(
    (collaborator) => !editUserIdSet.value.has(collaboratorUserId(collaborator)),
  )
  props.bridge.setViewSelection(props.permissionId, {
    viewMode: viewMode.value,
    viewSubjects: viewSelected.value,
  })
}

async function initialize(): Promise<void> {
  loading.value = true
  try {
    directory.value = await props.bridge.loadDirectory()
    props.bridge.setKnownMembers(
      getSpreadsheetPermissionDirectoryMembers(directory.value),
    )
    editSelected.value = await props.bridge.loadEditCollaborators(
      props.permissionId,
    )
    const viewSelection = props.bridge.loadViewSelection(props.permissionId)
    viewMode.value = viewSelection.viewMode
    viewSelected.value = viewSelection.viewSubjects.filter(
      (collaborator) =>
        !editUserIdSet.value.has(collaboratorUserId(collaborator)),
    )
    syncEditSelection()
    props.bridge.setOldSelected(editSelected.value)
    syncViewSelection()
  } catch (error) {
    console.error('Failed to load spreadsheet permission members.', error)
    ElMessage.error('成员列表加载失败，请稍后重试。')
  } finally {
    loading.value = false
  }
}

async function openPicker(target: PickerTarget): Promise<void> {
  if (target === 'edit' && viewMode.value === 'ownerOnly') {
    ElMessage.warning('请先将查看权限调整为“指定成员”或“所有文档成员”。')
    return
  }
  pickerTarget.value = target
  pickerVisible.value = true
  searchText.value = ''
  await nextTick()
  tree.value?.setCheckedKeys(
    target === 'edit' ? editUserIds.value : viewUserIds.value,
  )
}

function confirmPicker(): void {
  const checkedNodes = (tree.value?.getCheckedNodes(false, true) ?? []) as
    | SpreadsheetPermissionDirectoryNode[]
  if (pickerTarget.value === 'edit') {
    const nextEditSelection = checkedNodes
      .map((node) => createCollaborator(node, UnitRole.Editor))
      .filter(
        (collaborator): collaborator is ICollaborator =>
          collaborator !== undefined,
      )
    const reconciledSelection = reconcileSpreadsheetPermissionEditSelection(
      editSelected.value,
      nextEditSelection,
      viewSelected.value,
      viewMode.value,
      UnitRole.Reader,
    )
    editSelected.value = reconciledSelection.editSelection
    viewSelected.value = reconciledSelection.viewSelection
    syncEditSelection()
    syncViewSelection()
  } else {
    viewSelected.value = checkedNodes
      .map((node) => createCollaborator(node, UnitRole.Reader))
      .filter(
        (collaborator): collaborator is ICollaborator =>
          collaborator !== undefined,
      )
    syncViewSelection()
  }
  pickerVisible.value = false
}

function removeEditUser(userId: string): void {
  if (!props.bridge.canManage) return
  const removed = editSelected.value.find(
    (collaborator) => collaboratorUserId(collaborator) === userId,
  )
  editSelected.value = editSelected.value.filter(
    (collaborator) => collaboratorUserId(collaborator) !== userId,
  )
  if (removed && viewMode.value === 'specified') {
    viewSelected.value = uniqueCollaborators([
      ...viewSelected.value,
      { ...removed, role: UnitRole.Reader },
    ])
  }
  syncEditSelection()
  syncViewSelection()
}

function removeViewUser(userId: string): void {
  if (!props.bridge.canManage) return
  viewSelected.value = viewSelected.value.filter(
    (collaborator) => collaboratorUserId(collaborator) !== userId,
  )
  syncViewSelection()
}

function filterNode(value: string, data: Record<string, unknown>): boolean {
  return (
    !value ||
    String(data.label ?? '')
      .toLocaleLowerCase()
      .includes(value.toLocaleLowerCase())
  )
}

function handleSearch(value: string): void {
  tree.value?.filter(value)
}

function handleEditStateChange(
  value: string | number | boolean | undefined,
): void {
  if (!props.bridge.canManage) return
  const nextState = value as EditStateEnum
  if (
    nextState === EditStateEnum.OnlyMe &&
    viewMode.value === 'specified'
  ) {
    viewSelected.value = uniqueCollaborators([
      ...viewSelected.value,
      ...editSelected.value.map((collaborator) => ({
        ...collaborator,
        role: UnitRole.Reader,
      })),
    ])
  }
  if (nextState === EditStateEnum.OnlyMe) {
    editSelected.value = []
    syncEditSelection()
    syncViewSelection()
  }
  props.onEditStateChange(nextState)
}

async function handleViewModeChange(
  value: string | number | boolean | undefined,
): Promise<void> {
  if (!props.bridge.canManage) return
  const nextMode = value as SpreadsheetPermissionViewMode
  if (nextMode === 'ownerOnly' && editSelected.value.length > 0) {
    try {
      await ElMessageBox.confirm(
        '切换为“仅自己可以查看”将清空指定编辑成员，是否继续？',
        '调整查看权限',
        {
          cancelButtonText: '取消',
          confirmButtonText: '继续',
          type: 'warning',
        },
      )
    } catch {
      return
    }
    editSelected.value = []
    props.onEditStateChange(EditStateEnum.OnlyMe)
    syncEditSelection()
  }
  viewMode.value = nextMode
  if (nextMode !== 'specified') viewSelected.value = []
  props.onViewStateChange(
    nextMode === 'allMembers'
      ? ViewStateEnum.OthersCanView
      : ViewStateEnum.NoOneElseCanView,
  )
  syncViewSelection()
}

function nodeTypeLabel(type: SpreadsheetPermissionDirectoryNode['type']): string {
  if (type === 'organization') return '机构'
  if (type === 'department') return '部门'
  if (type === 'group') return '分组'
  return '人员'
}

function memberRoleLabel(node: SpreadsheetPermissionDirectoryNode): string {
  if (node.member?.role === 'viewer') return '仅可查看'
  if (node.member?.role === 'editor') return '可编辑'
  return nodeTypeLabel(node.type)
}

onMounted(() => void initialize())
watch(
  () => props.permissionId,
  () => void initialize(),
)
</script>

<template>
  <div class="permission-user-part">
    <section class="permission-user-part__section">
      <div class="permission-user-part__label">编辑权限</div>
      <el-radio-group
        :model-value="editState"
        :disabled="!bridge.canManage"
        class="permission-user-part__radios"
        @update:model-value="handleEditStateChange"
      >
        <el-radio :value="EditStateEnum.OnlyMe">仅自己可以编辑</el-radio>
        <el-radio :value="EditStateEnum.DesignedUserCanEdit">
          指定成员可以编辑
        </el-radio>
      </el-radio-group>
    </section>

    <section
      v-if="editState === EditStateEnum.DesignedUserCanEdit"
      class="permission-user-part__selected"
    >
      <div class="permission-user-part__selected-header">
        <span>指定编辑成员</span>
        <el-button
          link
          type="primary"
          :disabled="!bridge.canManage"
          @click="openPicker('edit')"
        >
          添加人员
        </el-button>
      </div>
      <div class="permission-user-part__tags">
        <el-tag
          v-for="collaborator in editSelected"
          :key="collaboratorUserId(collaborator)"
          :closable="bridge.canManage"
          :disable-transitions="true"
          @close="removeEditUser(collaboratorUserId(collaborator))"
        >
          {{ collaborator.subject?.name ?? collaborator.id }}
        </el-tag>
        <span v-if="editSelected.length === 0" class="permission-user-part__empty">
          尚未添加编辑成员
        </span>
      </div>
    </section>

    <section class="permission-user-part__section">
      <div class="permission-user-part__label">查看权限</div>
      <el-radio-group
        :model-value="viewMode"
        :disabled="!bridge.canManage"
        class="permission-user-part__radios"
        @update:model-value="handleViewModeChange"
      >
        <el-radio value="allMembers">所有文档成员可以查看</el-radio>
        <el-radio value="specified">指定成员可以查看</el-radio>
        <el-radio value="ownerOnly">仅自己可以查看</el-radio>
      </el-radio-group>
    </section>

    <section v-if="viewMode === 'specified'" class="permission-user-part__selected">
      <div class="permission-user-part__selected-header">
        <span>指定查看成员</span>
        <el-button
          link
          type="primary"
          :disabled="!bridge.canManage"
          @click="openPicker('view')"
        >
          添加人员
        </el-button>
      </div>
      <div class="permission-user-part__tags">
        <el-tag
          v-for="collaborator in viewSelected"
          :key="collaboratorUserId(collaborator)"
          :closable="bridge.canManage"
          :disable-transitions="true"
          type="info"
          @close="removeViewUser(collaboratorUserId(collaborator))"
        >
          {{ collaborator.subject?.name ?? collaborator.id }}
        </el-tag>
        <span v-if="viewSelected.length === 0" class="permission-user-part__empty">
          尚未添加仅查看成员
        </span>
      </div>
      <div v-if="editSelected.length > 0" class="permission-user-part__derived">
        <div>因编辑权限自动可查看</div>
        <div class="permission-user-part__tags">
          <el-tag
            v-for="collaborator in editSelected"
            :key="`derived:${collaboratorUserId(collaborator)}`"
            :disable-transitions="true"
            effect="plain"
          >
            {{ collaborator.subject?.name ?? collaborator.id }}（可编辑）
          </el-tag>
        </div>
      </div>
    </section>

    <el-dialog
      v-model="pickerVisible"
      :title="pickerTitle"
      width="min(620px, calc(100vw - 24px))"
      append-to-body
      destroy-on-close
    >
      <el-input
        v-model="searchText"
        clearable
        placeholder="搜索人员、部门、分组或机构"
        @input="handleSearch"
      />
      <div class="permission-user-part__tree">
        <el-tree
          v-if="!loading && flattenNodes(pickerDirectory).length > 0"
          ref="tree"
          :data="pickerDirectory"
          node-key="id"
          show-checkbox
          default-expand-all
          :filter-node-method="filterNode"
          :props="{ children: 'children', disabled: 'disabled', label: 'label' }"
        >
          <template #default="{ data }">
            <span class="permission-user-part__tree-node">
              <span>{{ data.label }}</span>
              <el-tag size="small" effect="plain">{{ memberRoleLabel(data) }}</el-tag>
            </span>
          </template>
        </el-tree>
        <el-empty v-else :description="loading ? '正在加载人员列表…' : '暂无可选择的人员'" />
      </div>
      <p v-if="pickerTarget === 'view'" class="permission-user-part__hint">
        已有编辑权限的成员自动可查看，无需重复添加。
      </p>
      <template #footer>
        <el-button @click="pickerVisible = false">取消</el-button>
        <el-button type="primary" @click="confirmPicker">确定</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.permission-user-part {
  color: #1f2329;
  font-size: 14px;
}

.permission-user-part__section {
  margin-bottom: 16px;
}

.permission-user-part__label {
  margin-bottom: 8px;
  font-weight: 500;
}

.permission-user-part__radios {
  align-items: flex-start;
  display: flex;
  flex-direction: column;
}

.permission-user-part__selected {
  border: 1px solid #dcdfe6;
  border-radius: 8px;
  margin-bottom: 16px;
  min-height: 96px;
  padding: 12px;
}

.permission-user-part__selected-header {
  align-items: center;
  border-bottom: 1px solid #ebeef5;
  display: flex;
  justify-content: space-between;
  padding-bottom: 8px;
}

.permission-user-part__tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 12px;
}

.permission-user-part__empty,
.permission-user-part__hint {
  color: #909399;
  font-size: 13px;
}

.permission-user-part__derived {
  border-top: 1px dashed #dcdfe6;
  color: #606266;
  margin-top: 12px;
  padding-top: 12px;
}

.permission-user-part__tree {
  border: 1px solid #dcdfe6;
  border-radius: 6px;
  height: 360px;
  margin-top: 12px;
  overflow: auto;
  padding: 8px;
}

.permission-user-part__tree-node {
  align-items: center;
  display: flex;
  flex: 1;
  gap: 8px;
  justify-content: space-between;
  padding-right: 8px;
}

.permission-user-part__hint {
  margin: 10px 0 0;
}
</style>
