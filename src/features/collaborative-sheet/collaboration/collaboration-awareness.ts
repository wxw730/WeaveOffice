import type { IRange } from '@univerjs/core'
import type { WebsocketProvider } from 'y-websocket'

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

export interface CollaborationSelection {
  startRow: number
  startColumn: number
  endRow: number
  endColumn: number
}

export interface CollaborationPresence {
  clientId: number
  isLocal: boolean
  user: CollaborationUser
  selectedSheetId: string | null
  selections: CollaborationSelection[]
}

export interface CollaborationAwarenessSnapshot {
  connectionStatus: CollaborationConnectionStatus
  users: CollaborationPresence[]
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
    isLocal: clientId === localClientId,
    user,
    selectedSheetId,
    selections,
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

function createLocalUser(clientId: number): CollaborationUser {
  const shortId = clientId.toString(36).slice(-4).toUpperCase()

  return {
    id: crypto.randomUUID(),
    name: `协作者 ${shortId}`,
    color: USER_COLORS[clientId % USER_COLORS.length],
  }
}

export class CollaborationAwareness {
  private readonly awareness: WebsocketProvider['awareness']
  private readonly listeners = new Set<CollaborationAwarenessListener>()
  private readonly localUser: CollaborationUser
  private connectionStatus: CollaborationConnectionStatus
  private hasConnected = false
  private destroyed = false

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

    this.notifyListeners()
  }

  constructor(private readonly provider: WebsocketProvider) {
    this.awareness = provider.awareness
    this.hasConnected = provider.wsconnected
    this.connectionStatus = provider.wsconnected
      ? 'connected'
      : provider.wsconnecting
        ? 'connecting'
        : 'disconnected'
    this.localUser = createLocalUser(this.awareness.clientID)

    this.awareness.on('change', this.handleAwarenessChange)
    this.provider.on('status', this.handleProviderStatus)
    this.setLocalState({
      user: this.localUser,
      selectedSheetId: null,
      selections: [],
    })
  }

  getSnapshot(): CollaborationAwarenessSnapshot {
    const users: CollaborationPresence[] = []

    for (const [clientId, state] of this.awareness.getStates()) {
      const presence = parsePresence(
        clientId,
        this.awareness.clientID,
        state,
      )

      if (presence) {
        users.push(presence)
      }
    }

    users.sort(
      (left, right) =>
        Number(right.isLocal) - Number(left.isLocal) ||
        left.user.name.localeCompare(right.user.name),
    )

    return {
      connectionStatus: this.connectionStatus,
      users,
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
      user: this.localUser,
      selectedSheetId,
      selections: cloneSelections(selections),
    })
  }

  destroy(): void {
    if (this.destroyed) {
      return
    }

    this.destroyed = true
    this.awareness.off('change', this.handleAwarenessChange)
    this.provider.off('status', this.handleProviderStatus)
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
): CollaborationAwareness {
  return new CollaborationAwareness(provider)
}
