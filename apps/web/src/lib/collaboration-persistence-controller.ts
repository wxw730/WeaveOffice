import type { WebsocketProvider } from 'y-websocket'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import {
  COLLABORATION_PERSISTENCE_MESSAGE_TYPE,
  COLLABORATION_EXPORT_MESSAGE_TYPE,
  isCollaborationPersistenceStatus,
  type CollaborationPersistenceStatus,
} from '@weaveoffice/shared'
import { createUuidV4 } from './random-uuid.js'

export function createCollaborationPersistenceController(
  provider: WebsocketProvider,
  onStatus?: (status: CollaborationPersistenceStatus) => void,
) {
  let status: CollaborationPersistenceStatus = 'healthy'
  const pending = new Map<string, { resolve(ticket: string): void; reject(error: Error): void }>()
  const failPending = () => { for (const request of pending.values()) request.reject(new Error('协作连接已断开，请重新连接后导出。')) }
  provider.on('connection-close', failPending)
  const previousExportHandler = provider.messageHandlers[COLLABORATION_EXPORT_MESSAGE_TYPE]
  provider.messageHandlers[COLLABORATION_EXPORT_MESSAGE_TYPE] = (_encoder, decoder) => {
    const id = decoding.readVarString(decoder)
    const ticket = decoding.readVarString(decoder)
    const error = decoding.readVarString(decoder)
    const request = pending.get(id)
    if (!request) return
    if (error || !ticket) request.reject(new Error(error || '导出保存确认失败，请稍后重试。'))
    else request.resolve(ticket)
  }
  const previousHandler = provider.messageHandlers[COLLABORATION_PERSISTENCE_MESSAGE_TYPE]
  provider.messageHandlers[COLLABORATION_PERSISTENCE_MESSAGE_TYPE] = (_encoder, decoder) => {
    const value = decoding.readVarString(decoder)
    if (!isCollaborationPersistenceStatus(value)) return
    status = value
    onStatus?.(status)
  }
  return {
    getStatus: () => status,
    prepareExport(): Promise<string> {
      if (!provider.wsconnected || !provider.synced || !provider.ws || status !== 'healthy') {
        return Promise.reject(new Error('当前文档尚未同步或保存异常，请等待连接恢复后导出。'))
      }
      if (pending.size > 0) return Promise.reject(new Error('正在确认保存，请稍候。'))
      const id = createUuidV4()
      return new Promise<string>((resolve, reject) => {
        const finish = (error?: Error, ticket?: string) => {
          clearTimeout(timeout)
          pending.delete(id)
          if (error) reject(error)
          else resolve(ticket!)
        }
        const timeout = setTimeout(() => finish(new Error('确认保存超时，请稍后重试。')), 20_000)
        pending.set(id, { resolve: ticket => finish(undefined, ticket), reject: error => finish(error) })
        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, COLLABORATION_EXPORT_MESSAGE_TYPE)
        encoding.writeVarString(encoder, id)
        try { provider.ws!.send(encoding.toUint8Array(encoder)) } catch { finish(new Error('协作连接不可用，请重新连接后导出。')) }
      })
    },
    recover() {
      if (!provider.wsconnected || !provider.ws || status === 'healthy') return
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, COLLABORATION_PERSISTENCE_MESSAGE_TYPE)
      encoding.writeVarString(encoder, 'recover')
      provider.ws.send(encoding.toUint8Array(encoder))
    },
    dispose() {
      failPending()
      provider.off('connection-close', failPending)
      if (previousExportHandler) provider.messageHandlers[COLLABORATION_EXPORT_MESSAGE_TYPE] = previousExportHandler
      else delete provider.messageHandlers[COLLABORATION_EXPORT_MESSAGE_TYPE]
      if (previousHandler) provider.messageHandlers[COLLABORATION_PERSISTENCE_MESSAGE_TYPE] = previousHandler
      else delete provider.messageHandlers[COLLABORATION_PERSISTENCE_MESSAGE_TYPE]
    },
  }
}
