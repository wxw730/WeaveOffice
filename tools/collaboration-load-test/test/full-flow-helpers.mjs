import http from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { WebSocketServer, WebSocket } from 'ws'
import * as Y from 'yjs'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import * as sync from 'y-protocols/sync'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import { fixtureDocument } from './helpers.mjs'
import { normalizeFullFlowConfig } from '../lib/full-flow-config.mjs'

// Test-only multi-document API/protocol server. All sockets are 127.0.0.1;
// persistence is intentionally in memory, not a production durability claim.
export async function fullFlowFixture({ users = 3, documents = 2, memberFailure = false, invalidUser = false, badImport = false } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'weaveoffice-full-flow-'))
  const userIds = Array.from({ length: users }, (_, index) => `flow_test_${index}`)
  const sessions = new Map(), rooms = new Map(), requests = [], members = []
  const metrics = { imports: 0, batches: 0, updates: 0, editStarts: 0, editReleases: 0, checkpointRequests: 0, activeRoomsDuringEdits: new Set() }
  const sockets = new WebSocketServer({ noServer: true })
  const send = (socket, data) => { if (socket.readyState === WebSocket.OPEN) socket.send(data) }
  const json = (response, status, body, headers = {}) => { response.writeHead(status, { 'content-type': 'application/json', ...headers }); response.end(body === undefined ? undefined : JSON.stringify(body)) }
  const error = (response, status, code) => json(response, status, { error: { code } })
  const body = async request => { const chunks = []; for await (const chunk of request) chunks.push(chunk); return Buffer.concat(chunks) }
  const createRoom = (ownerId, name) => {
    const fixture = fixtureDocument(), key = randomUUID(), documentId = randomUUID(), awareness = new Awareness(fixture.document)
    const room = { ...fixture, key, documentId, ownerId, name, awareness, sockets: new Set(), members: new Set([ownerId]), activeClaims: new Set() }
    awareness.setLocalState(null)
    awareness.on('update', ({ added, updated, removed }, socket) => {
      for (const id of [...added, ...updated]) socket?.awarenessIds?.add(id)
      const encoder = encoding.createEncoder(); encoding.writeVarUint(encoder, 1)
      encoding.writeVarUint8Array(encoder, encodeAwarenessUpdate(awareness, [...added, ...updated, ...removed]))
      for (const client of room.sockets) send(client, encoding.toUint8Array(encoder))
    })
    awareness.on('change', ({ added, updated, removed }) => {
      for (const id of [...added, ...updated, ...removed]) {
        const editing = !!awareness.getStates().get(id)?.editingCell
        if (editing && !room.activeClaims.has(id)) { room.activeClaims.add(id); metrics.editStarts++ }
        if (!editing && room.activeClaims.delete(id)) metrics.editReleases++
      }
    })
    fixture.document.on('update', update => {
      metrics.updates++
      if ([...rooms.values()].filter(value => value.sockets.size > 1).length > 1) metrics.activeRoomsDuringEdits.add(key)
      const encoder = encoding.createEncoder(); encoding.writeVarUint(encoder, 0); sync.writeUpdate(encoder, update)
      for (const client of room.sockets) send(client, encoding.toUint8Array(encoder))
    })
    rooms.set(key, room)
    return room
  }
  const server = http.createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url, 'http://localhost'), userId = sessions.get(request.headers.cookie)
      requests.push({ method: request.method, path: url.pathname })
      if (request.method === 'POST' && url.pathname === '/api/v1/auth/host-login') {
        const input = JSON.parse((await body(request)).toString())
        if (!userIds.includes(input.userId) || invalidUser && input.userId === userIds.at(-1)) return error(response, 401, 'HOST_USER_UNAVAILABLE')
        const cookie = `weaveoffice_session=secret-${randomUUID()}`
        sessions.set(cookie, input.userId)
        return json(response, 200, { user: { userId: input.userId, userName: 'Fixture user' } }, { 'set-cookie': [`${cookie}; Path=/; HttpOnly; SameSite=Lax`] })
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/auth/logout') { sessions.delete(request.headers.cookie); return json(response, 204) }
      if (!userId) return error(response, 401, 'AUTHENTICATION_REQUIRED')
      if (request.method === 'POST' && url.pathname === '/api/v1/imports/xlsx') {
        const bytes = await body(request)
        if (bytes.readUInt32LE(0) !== 0x04034B50 || request.headers['content-type'] !== 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return error(response, 400, 'XLSX_FILE_INVALID')
        metrics.imports++
        const room = createRoom(userId, url.searchParams.get('fileName').replace(/\.xlsx$/u, ''))
        return json(response, 201, { document: { id: room.documentId, collaborationKey: badImport ? '../wrong' : room.key,
          title: room.name, type: 'spreadsheet', status: 'active', role: 'owner' },
        import: { sheetCount: 1, populatedCellCount: 0, warningCount: 0, warnings: [] } })
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/documents/members/batch') {
        const input = JSON.parse((await body(request)).toString()), room = [...rooms.values()].find(room => room.documentId === input.documentId)
        metrics.batches++
        if (!room || room.ownerId !== userId || input.members.some(member => member.userId === userId || !userIds.includes(member.userId) || member.role !== 'editor')) return error(response, 400, 'DOCUMENT_MEMBER_BATCH_INVALID')
        if (memberFailure) return error(response, 503, 'COLLABORATION_ACCESS_REFRESH_FAILED')
        members.push(input)
        for (const member of input.members) room.members.add(member.userId)
        return json(response, 200, { members: input.members, addedUserIds: input.members.map(member => member.userId), existingUserIds: [] })
      }
      const access = /^\/api\/v1\/documents\/([^/]+)\/access$/u.exec(url.pathname)
      if (access) {
        const room = rooms.get(access[1])
        if (!room || !room.members.has(userId)) return error(response, 403, 'DOCUMENT_ACCESS_DENIED')
        return json(response, 200, { user: { userId, userName: 'Fixture user' }, role: room.ownerId === userId ? 'owner' : 'editor',
          document: { id: room.documentId, type: 'spreadsheet', title: room.name, collaborationGeneration: 1 } })
      }
      return error(response, 404, 'NOT_FOUND')
    })().catch(() => { if (!response.headersSent) error(response, 500, 'FIXTURE_FAILURE'); else response.destroy() })
  })
  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url, 'http://localhost'), key = url.pathname.replace('/collaboration/sheet:', ''), room = rooms.get(key)
    const userId = sessions.get(request.headers.cookie), role = room?.ownerId === userId ? 'owner' : 'editor'
    if (!room || !room.members.has(userId) || !request.headers.origin || url.searchParams.get('generation') !== '1' || url.searchParams.get('roomKey') !== key || url.searchParams.get('role') !== role) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return
    }
    sockets.handleUpgrade(request, socket, head, ws => {
      room.sockets.add(ws); ws.awarenessIds = new Set()
      ws.on('close', () => { room.sockets.delete(ws); removeAwarenessStates(room.awareness, [...ws.awarenessIds], ws) })
      const status = encoding.createEncoder(); encoding.writeVarUint(status, 4); encoding.writeVarString(status, 'healthy'); send(ws, encoding.toUint8Array(status))
      const hello = encoding.createEncoder(); encoding.writeVarUint(hello, 0); sync.writeSyncStep1(hello, room.document); send(ws, encoding.toUint8Array(hello))
      const presence = encoding.createEncoder(); encoding.writeVarUint(presence, 1)
      encoding.writeVarUint8Array(presence, encodeAwarenessUpdate(room.awareness, [...room.awareness.getStates().keys()])); send(ws, encoding.toUint8Array(presence))
      ws.on('message', message => {
        const decoder = decoding.createDecoder(new Uint8Array(message)), type = decoding.readVarUint(decoder)
        if (type === 0) {
          const encoder = encoding.createEncoder(); encoding.writeVarUint(encoder, 0)
          sync.readSyncMessage(decoder, encoder, room.document, ws)
          if (encoding.length(encoder) > 1) send(ws, encoding.toUint8Array(encoder))
        } else if (type === 1) applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(decoder), ws)
        else if (type === 5) {
          metrics.checkpointRequests++
          const id = decoding.readVarString(decoder), encoder = encoding.createEncoder()
          encoding.writeVarUint(encoder, 5); encoding.writeVarString(encoder, id)
          encoding.writeVarString(encoder, 'secret-ticket'); encoding.writeVarString(encoder, ''); send(ws, encoding.toUint8Array(encoder))
        }
      })
    })
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const origin = `http://127.0.0.1:${server.address().port}`
  await writeFile(path.join(directory, 'users.txt'), userIds.join('\n'))
  const input = { baseUrl: origin, documents, clients: users, durationSeconds: 2, warmupSeconds: 0,
    intervalMs: 500, editHoldMs: 50, setupConcurrency: 2, connectionSpacingMs: 0, connectTimeoutMs: 3000 }
  return { directory, origin, input, config: normalizeFullFlowConfig(input, directory), userIds, sessions, rooms, metrics, requests, members,
    async close() {
      for (const socket of sockets.clients) socket.terminate()
      await new Promise(resolve => sockets.close(resolve))
      server.closeAllConnections(); await new Promise(resolve => server.close(resolve))
      for (const room of rooms.values()) { room.awareness.destroy(); room.document.destroy() }
      await rm(directory, { recursive: true, force: true })
    } }
}
