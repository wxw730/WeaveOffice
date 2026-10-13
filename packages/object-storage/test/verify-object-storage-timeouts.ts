import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { Socket } from 'node:net'
import { performance } from 'node:perf_hooks'

import { createS3ObjectStorage, readOptionalObjectStorageConfig } from '../src/index.js'

const environment = {
  OBJECT_STORAGE_ENABLED: 'true', OBJECT_STORAGE_ENDPOINT: 'http://127.0.0.1:9000',
  OBJECT_STORAGE_BUCKET: 'timeout-test', OBJECT_STORAGE_ACCESS_KEY: 'test-key',
  OBJECT_STORAGE_SECRET_KEY: 'test-secret',
}
const defaults = readOptionalObjectStorageConfig(environment)
assert.ok(defaults)
assert.equal(defaults.connectionTimeoutMs, 10_000)
assert.equal(defaults.requestTimeoutMs, 120_000)
for (const name of ['OBJECT_STORAGE_CONNECTION_TIMEOUT_MS', 'OBJECT_STORAGE_REQUEST_TIMEOUT_MS']) {
  for (const value of ['0', '-1', '1.5', 'NaN', 'Infinity', '2147483648']) {
    assert.throws(() => readOptionalObjectStorageConfig({ ...environment, [name]: value }), /must be an integer/)
  }
}
const configured = readOptionalObjectStorageConfig({ ...environment,
  OBJECT_STORAGE_CONNECTION_TIMEOUT_MS: '1000', OBJECT_STORAGE_REQUEST_TIMEOUT_MS: '150',
})
assert.ok(configured)
assert.equal(configured.connectionTimeoutMs, 1000)
assert.equal(configured.requestTimeoutMs, 150)

let mode: 'normal' | 'no-headers' | 'partial-body' = 'normal'
let requestClosed = 0
const sockets = new Set<Socket>()
const server = createServer((request, response) => {
  response.on('close', () => { requestClosed++ })
  if (mode === 'no-headers') return
  if (mode === 'partial-body') {
    response.writeHead(200, { 'content-length': '10', 'content-type': 'text/plain' })
    response.write('ab')
    return
  }
  if (request.method === 'GET') {
    response.writeHead(200, { 'content-length': '2', 'content-type': 'text/plain' })
    response.end('ok')
  } else { response.writeHead(200); response.end() }
})
server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
assert.ok(address && typeof address !== 'string')
// Disable SDK retry only in this test process to observe one transport attempt.
const previousAttempts = process.env.AWS_MAX_ATTEMPTS
process.env.AWS_MAX_ATTEMPTS = '1'
const storage = createS3ObjectStorage({ ...configured, endpoint: `http://127.0.0.1:${address.port}` })
try {
  await storage.check()
  assert.equal(new TextDecoder().decode((await storage.getObject('ok.txt')).body), 'ok')
  mode = 'no-headers'
  for (const [name, operation] of [
    ['check', () => storage.check()], ['head', () => storage.headObject('timeout.txt')],
    ['get', () => storage.getObject('timeout.txt')], ['delete', () => storage.deleteObject('timeout.txt')],
    ['put', () => storage.putObject({ key: 'timeout.txt', body: new Uint8Array([1]), contentType: 'text/plain' })],
  ] as const) {
    const started = performance.now()
    await assert.rejects(operation(), error => error instanceof Error && error.name === 'TimeoutError')
    assert.ok(performance.now() - started < 3000, `${name} should fail within its attempt budget`)
  }
  // Plan A does not claim a full response-body deadline. Existing caller abort
  // must still terminate a body read even after SDK request timers are cleared.
  mode = 'partial-body'
  const controller = new AbortController()
  let settled = false
  const pending = storage.getObject('partial.txt', { signal: controller.signal })
  const observed = pending.then(() => { settled = true }, () => { settled = true })
  await new Promise(resolve => setTimeout(resolve, 350))
  assert.equal(settled, false, 'Plan A alone does not bound body consumption')
  controller.abort(new Error('test caller cancellation'))
  await assert.rejects(pending)
  await observed
  mode = 'normal'
  assert.equal(new TextDecoder().decode((await storage.getObject('after-timeout.txt')).body), 'ok')
  assert.ok(requestClosed >= 5)
  console.log('Object storage timeout verification passed: config validation, five stalled-header operations, normal recovery and existing body cancellation; body total deadline remains outside Plan A.')
} finally {
  await storage.close()
  for (const socket of sockets) socket.destroy()
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  if (previousAttempts === undefined) delete process.env.AWS_MAX_ATTEMPTS
  else process.env.AWS_MAX_ATTEMPTS = previousAttempts
}
