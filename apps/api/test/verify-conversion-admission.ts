import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { createExpressApiServer } from '../src/routes/api-server.js'

const server = createExpressApiServer()
let active = 0, handlers = 0
let finish: (() => void) | undefined
let entered: (() => void) | undefined
let requestSignal: AbortSignal | undefined
const admission = () => {
  if (active) return undefined
  active++
  return () => { active-- }
}
server.post<{ Body: Buffer; Querystring: { wait?: string } }>('/convert', {
  admission,
  rawBody: { bodyLimit: 64, contentTypes: ['application/octet-stream'] },
  schema: { querystring: { type: 'object', additionalProperties: false, properties: { wait: { type: 'string' } } } },
}, async (request, reply) => {
  handlers++
  requestSignal = request.signal
  entered?.()
  if (request.query.wait) await new Promise<void>(resolve => { finish = resolve })
  return reply.send({ bytes: request.body.length })
})
server.get('/health', {}, (_request, reply) => reply.send({ active }))
server.finalize()
const portReservation = createServer()
await new Promise<void>(resolve => portReservation.listen(0, '127.0.0.1', resolve))
const port = (portReservation.address() as import('node:net').AddressInfo).port
await new Promise<void>(resolve => portReservation.close(() => resolve()))
await server.listen({ host: '127.0.0.1', port })
const send = (payload: Buffer, url = '/convert') => server.inject({
  method: 'POST', url, payload, headers: { 'content-type': 'application/octet-stream' },
})
try {
  const ready = new Promise<void>(resolve => { entered = resolve })
  const pending = send(Buffer.from('first'), '/convert?wait=1')
  await ready
  // A body that would fail parsing must get BUSY first; no second handler runs.
  const busy = await send(Buffer.alloc(128))
  assert.equal(busy.statusCode, 503)
  assert.equal(busy.json<{ error: { code: string } }>().error.code, 'CONVERSION_BUSY')
  assert.equal(handlers, 1)
  assert.equal((await server.inject({ method: 'GET', url: '/health' })).statusCode, 200)
  finish!()
  assert.equal((await pending).statusCode, 200)
  assert.equal(active, 0)
  assert.equal((await send(Buffer.alloc(128))).statusCode, 413)
  assert.equal(active, 0, 'Body parser rejection must release admission')
  assert.equal((await send(Buffer.from('x'), '/convert?unexpected=1')).statusCode, 400)
  assert.equal(active, 0, 'Schema rejection must release admission')
  assert.equal((await send(Buffer.from('next'))).statusCode, 200)
  assert.equal(active, 0)
  const abort = new AbortController()
  const started = new Promise<void>(resolve => { entered = resolve })
  const cancelled = fetch(`http://127.0.0.1:${port}/convert?wait=1`, {
    method: 'POST', body: 'cancelled', headers: { 'content-type': 'application/octet-stream' }, signal: abort.signal,
  })
  const rejected = assert.rejects(cancelled)
  await started
  abort.abort()
  await rejected
  const deadline = Date.now() + 5000
  while (!requestSignal?.aborted) {
    assert.ok(Date.now() < deadline, 'API did not propagate disconnect')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(active, 1, 'Disconnect must not release a handler still running')
  assert.equal((await send(Buffer.from('too-soon'))).statusCode, 503)
  finish!()
  while (active) {
    assert.ok(Date.now() < deadline, 'API did not release completed handler')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal((await send(Buffer.from('recovered'))).statusCode, 200)
  console.log('API conversion admission passed: reject before buffering, health unaffected, parser/schema cleanup, abort propagation, no premature release, subsequent request.')
} finally {
  finish?.()
  await server.close()
}
