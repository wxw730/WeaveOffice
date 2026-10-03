import type { WebsocketProvider } from 'y-websocket'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import {
  COLLABORATION_PERSISTENCE_MESSAGE_TYPE,
  isCollaborationPersistenceStatus,
  type CollaborationPersistenceStatus,
} from '@weaveoffice/shared'

export function createCollaborationPersistenceController(
  provider: WebsocketProvider,
  onStatus?: (status: CollaborationPersistenceStatus) => void,
) {
  let status: CollaborationPersistenceStatus = 'healthy'
  const previousHandler = provider.messageHandlers[COLLABORATION_PERSISTENCE_MESSAGE_TYPE]
  provider.messageHandlers[COLLABORATION_PERSISTENCE_MESSAGE_TYPE] = (_encoder, decoder) => {
    const value = decoding.readVarString(decoder)
    if (!isCollaborationPersistenceStatus(value)) return
    status = value
    onStatus?.(status)
  }
  return {
    getStatus: () => status,
    recover() {
      if (!provider.wsconnected || !provider.ws || status === 'healthy') return
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, COLLABORATION_PERSISTENCE_MESSAGE_TYPE)
      encoding.writeVarString(encoder, 'recover')
      provider.ws.send(encoding.toUint8Array(encoder))
    },
    dispose() {
      if (previousHandler) provider.messageHandlers[COLLABORATION_PERSISTENCE_MESSAGE_TYPE] = previousHandler
      else delete provider.messageHandlers[COLLABORATION_PERSISTENCE_MESSAGE_TYPE]
    },
  }
}
