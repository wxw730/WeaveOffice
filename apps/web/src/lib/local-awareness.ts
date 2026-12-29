import { readVarUint8Array } from 'lib0/decoding'
import { applyAwarenessUpdate, modifyAwarenessUpdate } from 'y-protocols/awareness'
import { COMPACT_AWARENESS_MESSAGE, expandAwareness } from '@weaveoffice/shared'
import type { WebsocketProvider } from 'y-websocket'

// y-websocket 3.1 also forwards remote updates and timeout removals. These
// sessions use one server connection per tab (disableBc), never a relay.
export function publishOnlyLocalAwareness(provider: WebsocketProvider): void {
  const { awareness, _awarenessUpdateHandler: publish } = provider
  awareness.off('update', publish)
  // Keep the provider's teardown path and its own heartbeat/leave handling.
  provider._awarenessUpdateHandler = ({ added, updated, removed }, origin) => {
    const id = awareness.clientID
    if (added.includes(id) || updated.includes(id) || removed.includes(id)) {
      publish({
        added: added.includes(id) ? [id] : [],
        updated: updated.includes(id) ? [id] : [],
        removed: removed.includes(id) ? [id] : [],
      }, origin)
    }
  }
  awareness.on('update', provider._awarenessUpdateHandler)
}

export function receiveCompactAwareness(provider: WebsocketProvider): void {
  provider.messageHandlers[COMPACT_AWARENESS_MESSAGE] = (_encoder, decoder) => {
    const update = modifyAwarenessUpdate(readVarUint8Array(decoder), expandAwareness)
    applyAwarenessUpdate(provider.awareness, update, provider)
  }
}
