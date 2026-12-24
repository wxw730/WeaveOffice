import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createConnection, createServer, type Socket } from 'node:net'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { TcpSampler } from '../src/tcp-diagnostics.js'

const v4 = { localAddress: '127.0.0.1', localPort: 1234, remoteAddress: '10.0.0.2', remotePort: 5678 } as Socket
const options = ' 01 00000200:0000000A 04:00000001 0000000F 1000 12 350\n'
const row = '  1: 0100007F:04D2 0200000A:162E' + options
const expected = {
  tcpStatus: 'ok', tcpState: '01', tcpSendQueueBytes: 512, tcpReceiveQueueBytes: 10,
  tcpTimerActive: 4, tcpUnrecoveredRto: 15, tcpZeroWindowProbes: 12,
}

await test('shared TCP scans require both endpoints, handle partial records and IPv6, never expose addresses', async () => {
  const scans: string[] = []
  const sampler = new TcpSampler(async function* (table) {
    scans.push(table)
    if (table === 'tcp6') {
      yield '  1: 00000000000000000000000001000000:04D2 0000000000000000FFFF00000200000A:162E' + options
    } else {
      yield row.slice(0, 19)
      yield row.slice(19) + row.replace('00000200','invalid!').replace('162E','162F')
    }
  })
  const results: object[] = []
  for (let i = 0; i < 100; i++) sampler.request(v4, data => results.push(data))
  sampler.request({ ...v4, remoteAddress: '10.0.0.3' } as Socket, data => results.push(data))
  sampler.request({ ...v4, remotePort: 5679 } as Socket, data => results.push(data))
  let mapped
  sampler.request({ ...v4, localAddress: '::1', remoteAddress: '::ffff:10.0.0.2' } as Socket, data => { mapped = data })
  await delay(100)
  assert.deepEqual(scans, ['tcp', 'tcp6'])
  assert.deepEqual(results.slice(0, 100), Array(100).fill(expected))
  assert.deepEqual(results.slice(100), [{ tcpStatus: 'not_found' }, { tcpStatus: 'malformed' }])
  assert.deepEqual(mapped, expected)
})

await test('unreadable or oversized proc tables degrade without leaking system errors', async () => {
  const results: object[] = []
  for (const sampler of [
    new TcpSampler(async function* () { throw new Error('private detail') }),
    new TcpSampler(async function* () { yield '0'.repeat(4 * 1024 * 1024 + 1) }),
  ]) sampler.request(v4, data => results.push(data))
  await delay(100)
  assert.deepEqual(results, [{ tcpStatus: 'unavailable' }, { tcpStatus: 'scan_limit' }])
})

await test('live loopback socket matches Linux proc or reports unsupported on other hosts', async () => {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const socket = createConnection(address.port, '127.0.0.1')
  try {
    await once(socket, 'connect')
    const data = await new Promise<{ tcpStatus: string }>(resolve => new TcpSampler().request(socket, resolve))
    assert.equal(data.tcpStatus, process.platform === 'linux' ? 'ok' : 'unsupported')
  } finally {
    socket.destroy()
    server.close()
  }
})
