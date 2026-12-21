import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { WebSocketServer, WebSocket } from 'ws'
import * as Y from 'yjs'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import * as sync from 'y-protocols/sync'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import { normalizeConfig } from '../lib/config.mjs'

export function fixtureDocument(rows = 510, columns = 26) {
  const document = new Y.Doc(), root = new Y.Map(), meta = new Y.Map()
  meta.set('name', '工作表1')
  root.set('meta', meta)
  for (const name of ['cells', 'rows', 'columns', 'config', 'merges', 'permissionRules', 'dataValidations', 'drawings', 'notes', 'conditionalFormats']) root.set(name, new Y.Map())
  for (const [axis, count] of [['row', rows], ['column', columns]]) {
    const ids = Array.from({ length: count }, (_, i) => `${axis}-${i}`), order = new Y.Array(), positions = new Y.Map()
    order.push(ids)
    ids.forEach((id, i) => positions.set(id, `${i}/1`))
    root.set(`${axis}Order`, order)
    root.set(`${axis}Positions`, positions)
  }
  document.getMap('collaborationMeta').set('schemaVersion', 13)
  document.getMap('sheets').set('sheet-1', root)
  document.getArray('sheetOrder').push(['sheet-1'])
  document.getMap('workbookMeta').set('name', 'Standalone fixture')
  return { document, root, cells: root.get('cells') }
}

export async function fixtureServer({ users = 4, dropUpdates = false, checkpointOk = true, denyIndex = -1, pauseAfterUpdate = false, onSocket } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'weaveoffice-load-unit-'))
  const fixture = fixtureDocument(), key = randomUUID(), sessions = new Map()
  const awareness = new Awareness(fixture.document)
  awareness.setLocalState(null)
  const metrics = { cellUpdates: 0, checkpointRequests: 0, httpCalls: [], websocketHeadersValidated: 0, outgoingDropped: 0,
    editStarts: 0, editReleases: 0, updatesWithoutClaim: 0 }
  const sockets = new WebSocketServer({ noServer: true })
  const send = (socket, bytes) => { if (socket.readyState === WebSocket.OPEN) socket.send(bytes) }
  const status = (socket, value) => { const out = encoding.createEncoder(); encoding.writeVarUint(out, 4); encoding.writeVarString(out, value); send(socket, encoding.toUint8Array(out)) }
  const json = (response, code, value, headers = {}) => { response.writeHead(code, { 'content-type': 'application/json', ...headers }); response.end(value ? JSON.stringify(value) : undefined) }
  const userIds = Array.from({ length: users }, (_, i) => `load_test_${i}`)
  awareness.on('update', ({ added, updated, removed }, socket) => {
    const ids = [...added, ...updated, ...removed]
    for (const id of added) socket?.awarenessIds?.add(id)
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, 1)
    encoding.writeVarUint8Array(encoder, encodeAwarenessUpdate(awareness, ids))
    for (const client of sockets.clients) send(client, encoding.toUint8Array(encoder))
  })
  const activeClaims = new Set()
  awareness.on('change', ({ added, updated, removed }) => {
    for (const id of [...added, ...updated, ...removed]) {
      const editing = !!awareness.getStates().get(id)?.editingCell
      if (editing && !activeClaims.has(id)) { activeClaims.add(id); metrics.editStarts++ }
      if (!editing && activeClaims.delete(id)) metrics.editReleases++
    }
  })
  const server = http.createServer(async (request, response) => {
    metrics.httpCalls.push({ method: request.method, path: request.url })
    const cookie = request.headers.cookie
    if (request.method === 'POST' && request.url === '/api/v1/auth/host-login') {
      let body = ''
      for await (const chunk of request) body += chunk
      const { userId } = JSON.parse(body)
      if (!userIds.includes(userId)) { json(response, 401, { error: { code: 'HOST_USER_UNAVAILABLE' } }); return }
      const token = `secret-${randomUUID()}`
      sessions.set(`weaveoffice_session=${token}`, userId)
      json(response, 200, { user: { userId, userName: `Test ${userId}` } }, { 'set-cookie': [`weaveoffice_session=${token}; Path=/; HttpOnly; SameSite=Lax`] })
    } else if (request.method === 'GET' && request.url === `/api/v1/documents/${key}/access`) {
      const userId = sessions.get(cookie)
      if (!userId) { json(response, 401, { error: { code: 'AUTH_REQUIRED' } }); return }
      json(response, 200, { user: { userId, userName: 'Test' }, role: userIds.indexOf(userId) === denyIndex ? 'viewer' : 'editor', document: { id: 'database-id-not-room-key', type: 'spreadsheet', title: 'Test', collaborationGeneration: 1 } })
    } else if (request.method === 'POST' && request.url === '/api/v1/auth/logout') {
      sessions.delete(cookie); json(response, 204)
    } else if (request.url === '/health') json(response, 200, {
      activeRooms: 1, connectedClients: sockets.clients.size, runtime: { cpuUserMicros: process.cpuUsage().user, cpuSystemMicros: process.cpuUsage().system, uptimeSeconds: process.uptime(), residentSetBytes: process.memoryUsage().rss },
      persistence: { enabled: true, status: 'healthy', pendingUpdates: 0, pendingBytes: 0, oldestPendingMs: 0 }, tokenMustNotLeak: 'secret-field',
    })
    else json(response, 404, { error: { code: 'NOT_FOUND' } })
  })
  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url, 'http://localhost')
    if (!sessions.has(request.headers.cookie) || !request.headers.origin || url.pathname !== `/collaboration/sheet:${key}` || url.searchParams.get('generation') !== '1' || url.searchParams.get('roomKey') !== key || url.searchParams.get('role') !== 'editor') {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return
    }
    metrics.websocketHeadersValidated++
    sockets.handleUpgrade(request, socket, head, ws => sockets.emit('connection', ws))
  })
  fixture.document.on('update', (update, socket) => {
    metrics.cellUpdates++
    if (![...(socket?.awarenessIds ?? [])].some(id => activeClaims.has(id))) metrics.updatesWithoutClaim++
    if (dropUpdates) { metrics.outgoingDropped++; return }
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, 0)
    sync.writeUpdate(encoder, update)
    for (const socket of sockets.clients) send(socket, encoding.toUint8Array(encoder))
    if (pauseAfterUpdate) for (const socket of sockets.clients) status(socket, 'paused')
  })
  sockets.on('connection', socket => {
    onSocket?.(socket, metrics.websocketHeadersValidated)
    socket.awarenessIds = new Set()
    socket.on('close', () => removeAwarenessStates(awareness, [...socket.awarenessIds], socket))
    status(socket, 'healthy')
    const hello = encoding.createEncoder(); encoding.writeVarUint(hello, 0); sync.writeSyncStep1(hello, fixture.document); send(socket, encoding.toUint8Array(hello))
    const presence = encoding.createEncoder(); encoding.writeVarUint(presence, 1)
    encoding.writeVarUint8Array(presence, encodeAwarenessUpdate(awareness, [...awareness.getStates().keys()]))
    send(socket, encoding.toUint8Array(presence))
    socket.on('message', message => {
      const decoder = decoding.createDecoder(new Uint8Array(message))
      const type = decoding.readVarUint(decoder)
      if (type === 0) {
        const encoder = encoding.createEncoder(); encoding.writeVarUint(encoder, 0)
        sync.readSyncMessage(decoder, encoder, fixture.document, socket)
        if (encoding.length(encoder) > 1) send(socket, encoding.toUint8Array(encoder))
      } else if (type === 1) {
        applyAwarenessUpdate(awareness, decoding.readVarUint8Array(decoder), socket)
      } else if (type === 5) {
        metrics.checkpointRequests++
        const id = decoding.readVarString(decoder), encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, 5); encoding.writeVarString(encoder, id)
        encoding.writeVarString(encoder, checkpointOk ? 'secret-export-ticket' : '')
        encoding.writeVarString(encoder, checkpointOk ? '' : 'injected checkpoint failure')
        send(socket, encoding.toUint8Array(encoder))
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${server.address().port}`
  await writeFile(path.join(directory, 'users.txt'), userIds.join('\n'))
  const config = normalizeConfig({ documentUrl: `${origin}/collaborative-sheet/${key}`, sheetName: '工作表1', range: 'A2:Z501',
    stages: [users], durationSeconds: 1, warmupSeconds: 0, intervalMs: 100, ackTimeoutMs: 150, connectTimeoutMs: 1000,
    setupConcurrency: 10, connectionSpacingMs: 0, healthUrls: [`${origin}/health`], healthIntervalMs: 1000 }, directory)
  return { config, key, sessions, metrics, awareness, ...fixture,
    async close() {
      for (const client of sockets.clients) client.terminate()
      await new Promise(resolve => sockets.close(resolve))
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
      awareness.destroy()
      fixture.document.destroy()
      await rm(directory, { recursive: true, force: true })
    } }
}
