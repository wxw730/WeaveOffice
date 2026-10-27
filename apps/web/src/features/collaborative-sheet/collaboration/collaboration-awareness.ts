import type { IRange } from '@univerjs/core'
import type { WebsocketProvider } from 'y-websocket'

import { createUuidV4 } from './random-uuid.js'

const USER_COLORS = [
  '#2563EB',
  '#DC2626',
  '#059669',
  '#7C3AED',
  '#D97706',
  '#0891B2',
  '#DB2777',
  '#4F46E5',
] as const

const MAX_SELECTIONS = 20
const MAX_ROW_INDEX = 999_999
const MAX_COLUMN_INDEX = 16_383

export type CollaborationConnectionStatus =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'

export interface CollaborationUser {
  id: string
  name: string
  color: string
}

export interface CollaborationUserIdentity {
  id: string
  name: string
}

export interface CollaborationSelection {
  startRow: number
  startColumn: number
  endRow: number
  endColumn: number
}

/** Ephemeral UI-only editing claim. Never stored in the workbook/Y.Doc. */
export interface CollaborationEditingCell {
  claimId: string
  sheetId: string
  range: CollaborationSelection
}

export interface CollaborationPresence {
  clientId: number
  connectionCount: number
  isLocal: boolean
  user: CollaborationUser
  selectedSheetId: string | null
  selections: CollaborationSelection[]
  documentSelections?: CollaborationDocumentSelection[]
  editingCell?: CollaborationEditingCell | null
}

/** Encoded Yjs relative positions, carried only by the Awareness protocol. */
export interface CollaborationDocumentSelection {
  anchor: number[]
  focus: number[]
  segmentId: string
  segmentPage: number
}

function parseDocumentSelection(value: unknown): CollaborationDocumentSelection | null {
  if (!isRecord(value) || typeof value.segmentId !== 'string' || value.segmentId.length > 128 ||
    !isNonNegativeInteger(value.segmentPage) || value.segmentPage > 100_000) return null
  const isPosition = (position: unknown): position is number[] => Array.isArray(position) &&
    position.length > 0 && position.length <= 128 &&
    position.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)
  if (!isPosition(value.anchor) || !isPosition(value.focus)) return null
  return { anchor: [...value.anchor], focus: [...value.focus],
    segmentId: value.segmentId, segmentPage: value.segmentPage }
}

export interface CollaborationAwarenessSnapshot {
  connections: CollaborationPresence[]
  connectionStatus: CollaborationConnectionStatus
  users: CollaborationPresence[]
  /** A reconnect must receive the initial peer state before reclaiming a cell. */
  synced?: boolean
}

export type CollaborationAwarenessListener = (
  snapshot: CollaborationAwarenessSnapshot,
) => void

interface LocalAwarenessState {
  user: CollaborationUser
  selectedSheetId: string | null
  selections: CollaborationSelection[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0
}

function parseUser(value: unknown): CollaborationUser | null {
  if (!isRecord(value)) {
    return null
  }

  const { id, name, color } = value

  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    id.length > 128 ||
    typeof name !== 'string' ||
    name.length === 0 ||
    name.length > 40 ||
    typeof color !== 'string' ||
    !/^#[0-9A-F]{6}$/i.test(color)
  ) {
    return null
  }

  return { id, name, color }
}

function parseSelection(value: unknown): CollaborationSelection | null {
  if (!isRecord(value)) {
    return null
  }

  const { startRow, startColumn, endRow, endColumn } = value

  if (
    !isNonNegativeInteger(startRow) ||
    !isNonNegativeInteger(startColumn) ||
    !isNonNegativeInteger(endRow) ||
    !isNonNegativeInteger(endColumn) ||
    endRow < startRow ||
    endColumn < startColumn ||
    endRow > MAX_ROW_INDEX ||
    endColumn > MAX_COLUMN_INDEX
  ) {
    return null
  }

  return { startRow, startColumn, endRow, endColumn }
}

function parseEditingCell(value: unknown): CollaborationEditingCell | null {
  if (!isRecord(value) || typeof value.claimId !== 'string' ||
    !/^[a-zA-Z0-9-]{1,64}$/u.test(value.claimId) || typeof value.sheetId !== 'string' ||
    value.sheetId.length === 0 || value.sheetId.length > 128) return null
  const range = parseSelection(value.range)
  return range ? { claimId: value.claimId, sheetId: value.sheetId, range } : null
}

function parsePresence(
  clientId: number,
  localClientId: number,
  value: unknown,
): CollaborationPresence | null {
  if (!isRecord(value)) {
    return null
  }

  const user = parseUser(value.user)

  if (!user) {
    return null
  }

  const selectedSheetId =
    typeof value.selectedSheetId === 'string' &&
    value.selectedSheetId.length > 0 &&
    value.selectedSheetId.length <= 128
      ? value.selectedSheetId
      : null
  const selections = Array.isArray(value.selections)
    ? value.selections
        .slice(0, MAX_SELECTIONS)
        .map(parseSelection)
        .filter((selection): selection is CollaborationSelection => !!selection)
    : []

  return {
    clientId,
    connectionCount: 1,
    isLocal: clientId === localClientId,
    user,
    selectedSheetId,
    selections,
    editingCell: parseEditingCell(value.editingCell),
    documentSelections: Array.isArray(value.documentSelections)
      ? value.documentSelections.slice(0, MAX_SELECTIONS).map(parseDocumentSelection)
        .filter((selection): selection is CollaborationDocumentSelection => selection !== null)
      : [],
  }
}

function cloneSelections(
  selections: readonly CollaborationSelection[],
): CollaborationSelection[] {
  return selections.slice(0, MAX_SELECTIONS).map((selection) => ({
    startRow: selection.startRow,
    startColumn: selection.startColumn,
    endRow: selection.endRow,
    endColumn: selection.endColumn,
  }))
}

export function toCollaborationSelection(
  range: IRange,
): CollaborationSelection {
  return {
    startRow: range.startRow,
    startColumn: range.startColumn,
    endRow: range.endRow,
    endColumn: range.endColumn,
  }
}

function colorForIdentity(identity: string): string {
  let hash = 0

  for (const character of identity) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0
  }

  return USER_COLORS[hash % USER_COLORS.length]
}

function createLocalUser(
  clientId: number,
  identity?: CollaborationUserIdentity,
): CollaborationUser {
  const shortId = clientId.toString(36).slice(-4).toUpperCase()
  const id = identity?.id || createUuidV4()
  const authenticatedName = identity?.name.trim().slice(0, 40)

  return {
    id,
    name: authenticatedName || `协作者 ${shortId}`,
    color: colorForIdentity(id),
  }
}

function aggregateUsers(
  connections: readonly CollaborationPresence[],
): CollaborationPresence[] {
  const groupedUsers = new Map<string, CollaborationPresence>()

  for (const connection of connections) {
    const existing = groupedUsers.get(connection.user.id)

    if (!existing) {
      groupedUsers.set(connection.user.id, { ...connection })
      continue
    }

    existing.connectionCount += 1

    if (connection.isLocal && !existing.isLocal) {
      groupedUsers.set(connection.user.id, {
        ...connection,
        connectionCount: existing.connectionCount,
      })
    }
  }

  return [...groupedUsers.values()]
}

export class CollaborationAwareness {
  private readonly awareness: WebsocketProvider['awareness']
  private readonly listeners = new Set<CollaborationAwarenessListener>()
  private readonly localUser: CollaborationUser
  private connectionStatus: CollaborationConnectionStatus
  private hasConnected = false
  private destroyed = false
  private readonly handleProviderSync = (): void => {
    if (!this.destroyed) this.notifyListeners()
  }

  private readonly handleAwarenessChange = (): void => {
    if (!this.destroyed) {
      this.notifyListeners()
    }
  }

  private readonly handleProviderStatus = (event: {
    status: 'connected' | 'disconnected' | 'connecting'
  }): void => {
    if (this.destroyed) {
      return
    }

    if (event.status === 'connected') {
      const isReconnect = this.hasConnected
      this.hasConnected = true
      this.connectionStatus = 'connected'

      // y-websocket announces a manual/network disconnect with the current
      // awareness clock. Bump that clock immediately after reconnect so peers
      // accept the returning presence instead of waiting for the next heartbeat.
      if (isReconnect) {
        const localState = this.awareness.getLocalState()
        if (localState) {
          this.awareness.setLocalState(localState)
        }
      }
    } else if (event.status === 'connecting') {
      this.connectionStatus = this.hasConnected ? 'reconnecting' : 'connecting'
    } else {
      this.connectionStatus = 'disconnected'
    }

    if (event.status !== 'connected' && this.awareness.getLocalState()?.editingCell) {
      this.awareness.setLocalStateField('editingCell', null)
    }
    this.notifyListeners()
  }

  constructor(
    private readonly provider: WebsocketProvider,
    localIdentity?: CollaborationUserIdentity,
  ) {
    this.awareness = provider.awareness
    this.hasConnected = provider.wsconnected
    this.connectionStatus = provider.wsconnected
      ? 'connected'
      : provider.wsconnecting
        ? 'connecting'
        : 'disconnected'
    this.localUser = createLocalUser(this.awareness.clientID, localIdentity)

    this.awareness.on('change', this.handleAwarenessChange)
    this.provider.on('status', this.handleProviderStatus)
    this.provider.on('sync', this.handleProviderSync)
    this.setLocalState({
      user: this.localUser,
      selectedSheetId: null,
      selections: [],
    })
  }

  getSnapshot(): CollaborationAwarenessSnapshot {
    const connections: CollaborationPresence[] = []

    for (const [clientId, state] of this.awareness.getStates()) {
      const presence = parsePresence(
        clientId,
        this.awareness.clientID,
        state,
      )

      if (presence) {
        connections.push(presence)
      }
    }

    connections.sort(
      (left, right) =>
        Number(right.isLocal) - Number(left.isLocal) ||
        left.user.name.localeCompare(right.user.name),
    )
    const users = aggregateUsers(connections)

    return {
      connections,
      connectionStatus: this.connectionStatus,
      users,
      synced: this.provider.synced,
    }
  }

  subscribe(listener: CollaborationAwarenessListener): () => void {
    if (this.destroyed) {
      throw new Error('Collaboration awareness has already been destroyed.')
    }

    this.listeners.add(listener)
    listener(this.getSnapshot())

    return () => {
      this.listeners.delete(listener)
    }
  }

  updateLocation(
    selectedSheetId: string,
    selections: readonly CollaborationSelection[],
  ): void {
    if (this.destroyed) {
      return
    }

    this.setLocalState({
      ...this.awareness.getLocalState(),
      user: this.localUser,
      selectedSheetId,
      selections: cloneSelections(selections),
    })
  }

  updateDocumentSelections(selections: readonly CollaborationDocumentSelection[]): void {
    if (this.destroyed) return
    this.awareness.setLocalStateField('documentSelections', selections.slice(0, MAX_SELECTIONS))
  }

  updateEditingCell(editingCell: CollaborationEditingCell | null): void {
    if (this.destroyed) return
    this.awareness.setLocalStateField('editingCell', editingCell ? {
      claimId: editingCell.claimId, sheetId: editingCell.sheetId,
      range: { ...editingCell.range },
    } : null)
  }

  destroy(): void {
    if (this.destroyed) {
      return
    }

    this.destroyed = true
    this.awareness.off('change', this.handleAwarenessChange)
    this.provider.off('status', this.handleProviderStatus)
    this.provider.off('sync', this.handleProviderSync)
    this.awareness.setLocalState(null)
    this.listeners.clear()
  }

  private setLocalState(state: LocalAwarenessState): void {
    this.awareness.setLocalState(state)
  }

  private notifyListeners(): void {
    const snapshot = this.getSnapshot()

    for (const listener of this.listeners) {
      listener(snapshot)
    }
  }
}

export function createCollaborationAwareness(
  provider: WebsocketProvider,
  localIdentity?: CollaborationUserIdentity,
): CollaborationAwareness {
  return new CollaborationAwareness(provider, localIdentity)
}
