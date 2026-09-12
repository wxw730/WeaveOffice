import type { Univer } from '@univerjs/core'
import type { ICollaborator } from '@univerjs/protocol'
import {
  EditStateEnum,
  ViewStateEnum,
} from '@univerjs/sheets'
import {
  SheetPermissionUserManagerService,
  type IPermissionDetailUserPartProps,
} from '@univerjs/sheets-ui'
import { defineComponent, h, type PropType } from 'vue'

import type { SpreadsheetPermissionMember } from '../adapters/weaveoffice-spreadsheet-authz.service'
import {
  type SpreadsheetPermissionViewSelection,
  WeaveOfficeSpreadsheetAuthzService,
} from '../adapters/weaveoffice-spreadsheet-authz.service'
import SpreadsheetPermissionUserSelector from './SpreadsheetPermissionUserSelector.vue'

export type SpreadsheetPermissionDirectoryNodeType =
  | 'organization'
  | 'department'
  | 'group'
  | 'user'

export interface SpreadsheetPermissionDirectoryNode {
  children?: SpreadsheetPermissionDirectoryNode[]
  disabled?: boolean
  id: string
  label: string
  member?: SpreadsheetPermissionMember
  type: SpreadsheetPermissionDirectoryNodeType
}

export interface SpreadsheetPermissionUserSelectorBridge {
  canManage: boolean
  loadDirectory(): Promise<SpreadsheetPermissionDirectoryNode[]>
  loadEditCollaborators(permissionId: string): Promise<ICollaborator[]>
  loadViewSelection(permissionId: string): SpreadsheetPermissionViewSelection
  setOldSelected(collaborators: ICollaborator[]): void
  setSelected(collaborators: ICollaborator[]): void
  setViewSelection(
    permissionId: string,
    selection: SpreadsheetPermissionViewSelection,
  ): void
  setKnownMembers(members: SpreadsheetPermissionMember[]): void
}

export interface SpreadsheetPermissionUserSelectorRegistration {
  beginSession(permissionId: string): void
  component: ReturnType<typeof defineComponent>
}

interface CreateSpreadsheetPermissionUserSelectorOptions {
  authzService: WeaveOfficeSpreadsheetAuthzService
  canManage: boolean
  loadDirectory(): Promise<SpreadsheetPermissionDirectoryNode[]>
  univer: Univer
}

function collectMembers(
  nodes: readonly SpreadsheetPermissionDirectoryNode[],
): SpreadsheetPermissionMember[] {
  return nodes.flatMap((node) => [
    ...(node.member ? [node.member] : []),
    ...collectMembers(node.children ?? []),
  ])
}

export function createSpreadsheetPermissionUserSelector(
  options: CreateSpreadsheetPermissionUserSelectorOptions,
): SpreadsheetPermissionUserSelectorRegistration {
  const getUserListService = (): SheetPermissionUserManagerService =>
    options.univer.__getInjector().get(SheetPermissionUserManagerService)
  let activePermissionId: string | null = null
  let editCollaboratorsInitialized = false

  const beginSession = (permissionId: string): void => {
    activePermissionId = permissionId
    editCollaboratorsInitialized = false
    options.authzService.beginPermissionViewDraft(permissionId)
  }

  const ensureSession = (permissionId: string): void => {
    if (activePermissionId !== permissionId) beginSession(permissionId)
  }

  const bridge: SpreadsheetPermissionUserSelectorBridge = {
    canManage: options.canManage,
    loadDirectory: options.loadDirectory,
    async loadEditCollaborators(permissionId) {
      ensureSession(permissionId)
      if (editCollaboratorsInitialized) {
        return [...getUserListService().selectUserList]
      }
      editCollaboratorsInitialized = true
      const collaborators = permissionId
        ? await options.authzService.listCollaborators({
            objectID: permissionId,
            unitID: options.authzService.unitId,
          })
        : []
      getUserListService().setSelectUserList(collaborators)
      getUserListService().setOldCollaboratorList(collaborators)
      return collaborators
    },
    loadViewSelection(permissionId) {
      ensureSession(permissionId)
      return options.authzService.getPermissionViewSelection(permissionId)
    },
    setKnownMembers(members) {
      options.authzService.setKnownMembers(members)
    },
    setOldSelected(collaborators) {
      getUserListService().setOldCollaboratorList(collaborators)
    },
    setSelected(collaborators) {
      getUserListService().setSelectUserList(collaborators)
    },
    setViewSelection(permissionId, selection) {
      ensureSession(permissionId)
      options.authzService.setPermissionViewSelection(permissionId, selection)
    },
  }

  const component = defineComponent({
    name: 'WeaveOfficeSpreadsheetPermissionUserSelector',
    props: {
      editState: {
        type: String as PropType<EditStateEnum>,
        required: true,
      },
      onEditStateChange: {
        type: Function as PropType<IPermissionDetailUserPartProps['onEditStateChange']>,
        required: true,
      },
      onViewStateChange: {
        type: Function as PropType<IPermissionDetailUserPartProps['onViewStateChange']>,
        required: true,
      },
      permissionId: {
        type: String,
        required: true,
      },
      viewState: {
        type: String as PropType<ViewStateEnum>,
        required: true,
      },
    },
    setup(props) {
      return () =>
        h(SpreadsheetPermissionUserSelector, {
          bridge,
          editState: props.editState,
          onEditStateChange: props.onEditStateChange,
          onViewStateChange: props.onViewStateChange,
          permissionId: props.permissionId,
          viewState: props.viewState,
        })
    },
  })

  return { beginSession, component }
}

export function getSpreadsheetPermissionDirectoryMembers(
  nodes: readonly SpreadsheetPermissionDirectoryNode[],
): SpreadsheetPermissionMember[] {
  return collectMembers(nodes)
}
