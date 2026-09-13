import type { IAuthzIoService } from '@univerjs/core'
import {
  ObjectScope,
  UnitAction,
  UnitObject,
  UnitRole,
  type IActionInfo,
  type IAllowedRequest,
  type IBatchAllowedResponse,
  type ICollaborator,
  type ICreateCollaboratorRequest,
  type ICreateRequest,
  type IDeleteCollaboratorRequest,
  type IListCollaboratorRequest,
  type IListPermPointRequest,
  type IPermissionPoint,
  type IPutCollaboratorsRequest,
  type IUpdateCollaboratorRequest,
  type IUpdatePermPointRequest,
} from '@univerjs/protocol'

import type {
  CollaborativeSpreadsheetPermissionRule,
  SpreadsheetPermissionSubject,
  SpreadsheetPermissionViewMode,
} from '../collaboration'
import { createUuidV4 } from '../collaboration/random-uuid.js'
import { resolveSpreadsheetProtectedRangeReadAccess } from './spreadsheet-permission-access.js'

interface PermissionObject {
  createdBy?: string
  editSubjects: SpreadsheetPermissionSubject[]
  editState: CollaborativeSpreadsheetPermissionRule['editState']
  name: string
  objectID: string
  objectType: UnitObject
  strategies: IPermissionPoint['strategies']
  unitID: string
  viewMode: SpreadsheetPermissionViewMode
  viewSubjects: SpreadsheetPermissionSubject[]
}

interface PermissionViewDraft {
  permissionId: string
  viewMode: SpreadsheetPermissionViewMode
  viewSubjects: SpreadsheetPermissionSubject[]
}

export interface SpreadsheetPermissionViewSelection {
  viewMode: SpreadsheetPermissionViewMode
  viewSubjects: ICollaborator[]
}

export interface SpreadsheetPermissionMember {
  avatar?: string
  displayName: string
  id: string
  role: 'owner' | 'editor' | 'viewer'
}

export interface WeaveOfficeSpreadsheetAuthzOptions {
  allowCopy?: boolean
  canManage: boolean
  currentUserId?: string
  documentRole: SpreadsheetPermissionMember['role']
  unitId: string
  viewAllProtectedRanges?: boolean
}

function toUnitRole(role: SpreadsheetPermissionMember['role']): UnitRole {
  if (role === 'owner') return UnitRole.Owner
  if (role === 'editor') return UnitRole.Editor
  return UnitRole.Reader
}

function collaboratorToSubject(
  collaborator: ICollaborator,
): SpreadsheetPermissionSubject | undefined {
  const userId = collaborator.subject?.userID
  return userId ? { id: userId, type: 'user' } : undefined
}

function uniqueSubjects(
  subjects: readonly SpreadsheetPermissionSubject[],
): SpreadsheetPermissionSubject[] {
  return Array.from(
    new Map(
      subjects
        .filter((subject) => subject.id)
        .map((subject) => [`${subject.type}:${subject.id}`, subject]),
    ).values(),
  ).map((subject) => ({ ...subject }))
}

/**
 * Application identity adapter for Univer's native permission engine.
 *
 * Univer owns protection commands, models, permission points and UI. This
 * service only supplies WeaveOffice users and per-rule collaborators to those
 * native APIs; its durable state is mirrored by the Yjs permission adapter.
 */
export class WeaveOfficeSpreadsheetAuthzService implements IAuthzIoService {
  private readonly knownCollaborators = new Map<string, ICollaborator>()
  private readonly listeners = new Set<(permissionId: string) => void>()
  private readonly permissionObjects = new Map<string, PermissionObject>()
  private permissionViewDraft: PermissionViewDraft | null = null
  private cfgEnableObjInherit = true

  constructor(private readonly options: WeaveOfficeSpreadsheetAuthzOptions) {}

  get unitId(): string {
    return this.options.unitId
  }

  subscribe(listener: (permissionId: string) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  setKnownMembers(members: readonly SpreadsheetPermissionMember[]): void {
    for (const member of members) {
      const subject: NonNullable<ICollaborator['subject']> = {
        avatar: member.avatar ?? '',
        name: member.displayName,
        userID: member.id,
      }
      this.knownCollaborators.set(member.id, {
        id: member.id,
        role: toUnitRole(member.role),
        subject,
      })
    }
  }

  getEditSubjects(permissionId: string): SpreadsheetPermissionSubject[] {
    return this.permissionObjects.get(permissionId)?.editSubjects.map(
      (subject) => ({ ...subject }),
    ) ?? []
  }

  getPermissionState(permissionId: string): Pick<
    PermissionObject,
    | 'editState'
    | 'editSubjects'
    | 'strategies'
    | 'viewMode'
    | 'viewSubjects'
  > | undefined {
    const object = this.permissionObjects.get(permissionId)
    return object
      ? {
          editSubjects: object.editSubjects.map((subject) => ({
            ...subject,
          })),
          editState: object.editState,
          strategies: object.strategies.map((strategy) => ({ ...strategy })),
          viewMode: object.viewMode,
          viewSubjects: object.viewSubjects.map((subject) => ({ ...subject })),
        }
      : undefined
  }

  beginPermissionViewDraft(permissionId: string): void {
    const object = this.permissionObjects.get(permissionId)
    this.permissionViewDraft = {
      permissionId,
      viewMode: object?.viewMode ?? 'allMembers',
      viewSubjects: object?.viewSubjects.map((subject) => ({ ...subject })) ?? [],
    }
  }

  getPermissionViewSelection(
    permissionId: string,
  ): SpreadsheetPermissionViewSelection {
    if (
      !this.permissionViewDraft ||
      this.permissionViewDraft.permissionId !== permissionId
    ) {
      this.beginPermissionViewDraft(permissionId)
    }
    const draft = this.permissionViewDraft!
    return {
      viewMode: draft.viewMode,
      viewSubjects: this.subjectsToCollaborators(
        draft.viewSubjects,
        UnitRole.Reader,
      ),
    }
  }

  setPermissionViewSelection(
    permissionId: string,
    selection: SpreadsheetPermissionViewSelection,
  ): void {
    const viewSubjects = selection.viewSubjects
      .map(collaboratorToSubject)
      .filter(
        (subject): subject is SpreadsheetPermissionSubject =>
          subject !== undefined,
      )
    this.permissionViewDraft = {
      permissionId,
      viewMode: selection.viewMode,
      viewSubjects: uniqueSubjects(viewSubjects),
    }
  }

  commitPermissionViewDraft(permissionId: string): void {
    const object = this.permissionObjects.get(permissionId)
    if (!object || !this.permissionViewDraft) return
    this.applyPermissionViewDraft(object, permissionId)
  }

  upsertCollaborativeRule(
    rule: CollaborativeSpreadsheetPermissionRule,
  ): void {
    this.permissionObjects.set(rule.permissionId, {
      createdBy: rule.createdBy,
      editSubjects: rule.editSubjects.map((subject) => ({ ...subject })),
      editState: rule.editState,
      name: rule.description,
      objectID: rule.permissionId,
      objectType:
        rule.unitType === 'worksheet'
          ? UnitObject.Worksheet
          : UnitObject.SelectRange,
      strategies: rule.strategies.map((strategy) => ({ ...strategy })),
      unitID: this.options.unitId,
      viewMode: rule.viewMode,
      viewSubjects: rule.viewSubjects.map((subject) => ({ ...subject })),
    })
  }

  deleteCollaborativeRule(permissionId: string): void {
    this.permissionObjects.delete(permissionId)
    if (this.permissionViewDraft?.permissionId === permissionId) {
      this.permissionViewDraft = null
    }
  }

  async create(config: ICreateRequest): Promise<string> {
    const objectID = createUuidV4()
    const source = config.selectRangeObject ?? config.worksheetObject
    const editSubjects = (source?.collaborators ?? [])
      .map(collaboratorToSubject)
      .filter(
        (subject): subject is SpreadsheetPermissionSubject =>
          subject !== undefined,
      )
    const object: PermissionObject = {
      createdBy: this.options.currentUserId,
      editSubjects: uniqueSubjects(editSubjects),
      editState:
        source?.scope?.edit === ObjectScope.SomeCollaborator
          ? 'designedUserCanEdit'
          : 'onlyMe',
      name: source?.name ?? '',
      objectID,
      objectType: config.objectType,
      strategies: config.worksheetObject?.strategies ?? [],
      unitID: source?.unitID ?? this.options.unitId,
      viewMode:
        source?.scope?.read === ObjectScope.SomeCollaborator
          ? 'ownerOnly'
          : 'allMembers',
      viewSubjects: [],
    }
    this.applyPermissionViewDraft(object)
    this.permissionObjects.set(objectID, object)
    return objectID
  }

  async allowed(config: IAllowedRequest): Promise<IActionInfo[]> {
    return config.actions.map((action) => ({
      action,
      allowed: this.isActionAllowed(config.objectID, action),
    }))
  }

  async batchAllowed(
    configs: IAllowedRequest[],
  ): Promise<IBatchAllowedResponse['objectActions']> {
    return Promise.all(
      configs.map(async (config) => ({
        actions: await this.allowed(config),
        objectID: config.objectID,
        unitID: config.unitID,
      })),
    )
  }

  async list(config: IListPermPointRequest): Promise<IPermissionPoint[]> {
    return Promise.all(
      config.objectIDs.map(async (objectID) => {
        const object = this.permissionObjects.get(objectID)
        return {
          actions: await this.allowed({
            actions: config.actions,
            objectID,
            objectType: object?.objectType ?? UnitObject.SelectRange,
            unitID: config.unitID,
          }),
          creator: this.getUser(object?.createdBy),
          name: object?.name ?? '',
          objectID,
          objectType: object?.objectType ?? UnitObject.SelectRange,
          scope: {
            edit:
              object?.editState === 'designedUserCanEdit'
                ? ObjectScope.SomeCollaborator
                : ObjectScope.OneSelf,
            read:
              object?.viewMode === 'allMembers'
                ? ObjectScope.AllCollaborator
                : ObjectScope.SomeCollaborator,
          },
          shareOn: false,
          shareRole: UnitRole.Owner,
          shareScope: 0,
          strategies: object?.strategies ?? [],
          unitID: config.unitID,
        }
      }),
    )
  }

  async listRoles(): Promise<{
    roles: Array<{ name: string; role: UnitRole }>
    actions: UnitAction[]
  }> {
    return {
      actions: [UnitAction.View, UnitAction.Edit],
      roles: [
        { name: '查看者', role: UnitRole.Reader },
        { name: '编辑者', role: UnitRole.Editor },
        { name: '所有者', role: UnitRole.Owner },
      ],
    }
  }

  async update(config: IUpdatePermPointRequest): Promise<void> {
    const object = this.permissionObjects.get(config.objectID)
    if (!object) return
    const collaborators = config.collaborators?.collaborators
    if (collaborators) {
      object.editSubjects = uniqueSubjects(
        collaborators
          .map(collaboratorToSubject)
          .filter(
            (subject): subject is SpreadsheetPermissionSubject =>
              subject !== undefined,
          ),
      )
    }
    if (config.scope) {
      object.editState =
        config.scope.edit === ObjectScope.SomeCollaborator
          ? 'designedUserCanEdit'
          : 'onlyMe'
      if (this.permissionViewDraft?.permissionId !== config.objectID) {
        object.viewMode =
          config.scope.read === ObjectScope.SomeCollaborator
            ? 'ownerOnly'
            : 'allMembers'
      }
    }
    this.applyPermissionViewDraft(object, config.objectID)
    object.name = config.name || object.name
    object.strategies = config.strategies.length
      ? [...config.strategies]
      : object.strategies
    this.emit(config.objectID)
  }

  async listCollaborators(
    config: IListCollaboratorRequest,
  ): Promise<ICollaborator[]> {
    if (config.objectID === config.unitID) {
      return [...this.knownCollaborators.values()]
    }
    return this.subjectsToCollaborators(
      this.getEditSubjects(config.objectID),
      UnitRole.Editor,
    )
  }

  async createCollaborator(config: ICreateCollaboratorRequest): Promise<void> {
    await this.putCollaborators(config)
  }

  async updateCollaborator(config: IUpdateCollaboratorRequest): Promise<void> {
    if (!config.collaborator) return
    const current = await this.listCollaborators({
      objectID: config.objectID,
      unitID: config.unitID,
    })
    const userId = config.collaborator.subject?.userID
    await this.putCollaborators({
      objectID: config.objectID,
      unitID: config.unitID,
      collaborators: [
        ...current.filter((item) => item.subject?.userID !== userId),
        config.collaborator,
      ],
    })
  }

  async deleteCollaborator(config: IDeleteCollaboratorRequest): Promise<void> {
    const current = await this.listCollaborators(config)
    await this.putCollaborators({
      objectID: config.objectID,
      unitID: config.unitID,
      collaborators: current.filter(
        (item) =>
          item.id !== config.collaboratorID &&
          item.subject?.userID !== config.collaboratorID,
      ),
    })
  }

  async putCollaborators(config: IPutCollaboratorsRequest): Promise<void> {
    const object = this.permissionObjects.get(config.objectID)
    if (!object) return
    object.editSubjects = uniqueSubjects(
      config.collaborators
        .map(collaboratorToSubject)
        .filter(
          (subject): subject is SpreadsheetPermissionSubject =>
            subject !== undefined,
        ),
    )
    object.editState = object.editSubjects.length
      ? 'designedUserCanEdit'
      : 'onlyMe'
    this.emit(config.objectID)
  }

  setCfgEnableObjInherit(enabled: boolean): void {
    this.cfgEnableObjInherit = enabled
  }

  getCfgEnableObjInherit(): boolean {
    return this.cfgEnableObjInherit
  }

  private emit(permissionId: string): void {
    for (const listener of this.listeners) listener(permissionId)
  }

  private getCurrentUser(): NonNullable<ICollaborator['subject']> {
    const collaborator = this.options.currentUserId
      ? this.knownCollaborators.get(this.options.currentUserId)
      : undefined
    return (
      collaborator?.subject ?? {
        avatar: '',
        name: this.options.currentUserId ?? 'WeaveOffice user',
        userID: this.options.currentUserId ?? 'anonymous',
      }
    )
  }

  private getUser(userId?: string): NonNullable<ICollaborator['subject']> {
    return userId
      ? (this.knownCollaborators.get(userId)?.subject ?? {
          avatar: '',
          name: userId,
          userID: userId,
        })
      : this.getCurrentUser()
  }

  private subjectsToCollaborators(
    subjects: readonly SpreadsheetPermissionSubject[],
    role: UnitRole,
  ): ICollaborator[] {
    return subjects.flatMap((subject) => {
      if (subject.type !== 'user') return []
      const known = this.knownCollaborators.get(subject.id)
      return known
        ? [{ ...known, role }]
        : [
            {
              id: subject.id,
              role,
              subject: {
                avatar: '',
                name: subject.id,
                userID: subject.id,
              },
            },
          ]
    })
  }

  private applyPermissionViewDraft(
    object: PermissionObject,
    expectedPermissionId?: string,
  ): void {
    const draft = this.permissionViewDraft
    if (
      !draft ||
      (expectedPermissionId !== undefined &&
        draft.permissionId !== expectedPermissionId)
    ) {
      return
    }
    const editKeys = new Set(
      object.editSubjects.map((subject) => `${subject.type}:${subject.id}`),
    )
    object.viewMode =
      draft.viewMode === 'ownerOnly' && object.editSubjects.length > 0
        ? 'specified'
        : draft.viewMode
    object.viewSubjects =
      object.viewMode === 'specified'
        ? uniqueSubjects(draft.viewSubjects).filter(
            (subject) => !editKeys.has(`${subject.type}:${subject.id}`),
          )
        : []
    this.permissionViewDraft = null
  }

  private isActionAllowed(objectID: string, action: UnitAction): boolean {
    const canManage = this.options.canManage

    if (
      action === UnitAction.CreatePermissionObject ||
      action === UnitAction.ManageCollaborator ||
      action === UnitAction.Delete
    ) {
      return canManage
    }

    const object = this.permissionObjects.get(objectID)
    if (!object) {
      return (
        action === UnitAction.View ||
        (action === UnitAction.Copy && this.options.allowCopy === true) ||
        this.options.documentRole !== 'viewer'
      )
    }

    const readAccess = resolveSpreadsheetProtectedRangeReadAccess({
      allowCopy: this.options.allowCopy === true,
      canManage,
      currentUserId: this.options.currentUserId,
      editSubjects: object.editSubjects,
      viewAllProtectedRanges: this.options.viewAllProtectedRanges,
      viewMode: object.viewMode,
      viewSubjects: object.viewSubjects,
    })
    if (action === UnitAction.View) {
      return readAccess.canView
    }
    if (action === UnitAction.Copy && this.options.allowCopy) {
      return readAccess.canCopy
    }
    const strategy = object.strategies.find((item) => item.action === action)
    if (strategy) {
      if (strategy.role === UnitRole.Owner) return canManage
      if (strategy.role === UnitRole.Reader) return true
    }
    const currentUserId = this.options.currentUserId
    const canEditByRule = Boolean(
      currentUserId &&
        object.editSubjects.some(
          (subject) =>
            subject.type === 'user' && subject.id === currentUserId,
        ),
    )
    return (
      canManage ||
      (this.options.documentRole !== 'viewer' &&
        object.editState === 'designedUserCanEdit' &&
        canEditByRule)
    )
  }

}
