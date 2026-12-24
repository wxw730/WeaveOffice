import { createReadStream } from 'node:fs'
import { isIP, type Socket } from 'node:net'
import { endianness } from 'node:os'

// Never emit endpoints, raw kernel records, paths or exception messages.
type Table = 'tcp' | 'tcp6'
type TcpSample = {
  tcpStatus: 'ok'
  tcpState: string
  tcpSendQueueBytes: number
  tcpReceiveQueueBytes: number
  tcpTimerActive: number
  tcpUnrecoveredRto: number
  tcpZeroWindowProbes: number
} | { tcpStatus: 'unsupported' | 'no_endpoint' | 'not_found' | 'unavailable' | 'scan_limit' | 'malformed' }
type Request = { key: string; report: (sample: TcpSample) => void }
const MAX_SCAN_BYTES = 4 * 1024 * 1024

// Linux prints each 32-bit word of a network address in host byte order.
function endpoint(ip: string, port: number): string | undefined {
  let address = ip.split('%')[0]
  const family = isIP(address)
  if (!family) return
  const v4 = address.slice(address.lastIndexOf(':') + 1)
  let bytes: Buffer
  if (family === 4) {
    bytes = Buffer.from(address.split('.').map(Number))
  } else {
    if (v4.includes('.')) {
      const hex = Buffer.from(v4.split('.').map(Number)).toString('hex')
      address = address.slice(0, -v4.length) + hex.slice(0, 4) + ':' + hex.slice(4)
    }
    const [head, tail] = address.split('::')
    const left = head ? head.split(':') : []
    const right = tail ? tail.split(':') : []
    const words = [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]
    bytes = Buffer.from(words.map(word => word.padStart(4, '0')).join(''), 'hex')
  }
  if (endianness() === 'LE') bytes.swap32()
  return (bytes.toString('hex') + ':' + port.toString(16).padStart(4, '0')).toUpperCase()
}

function parseRow(fields: string[]): TcpSample {
  const [, , , state, queues, timer, retries, , probes] = fields
  if (!/^[A-F\d]{2}$/.test(state) || !/^[A-F\d]{8}:[A-F\d]{8}$/.test(queues)
    || !/^[A-F\d]{2}:[A-F\d]+$/.test(timer) || !/^[A-F\d]{8}$/.test(retries)
    || !/^\d+$/.test(probes)) return { tcpStatus: 'malformed' }
  const [tx, rx] = queues.split(':')
  return {
    tcpStatus: 'ok', tcpState: state, tcpSendQueueBytes: parseInt(tx, 16),
    tcpReceiveQueueBytes: parseInt(rx, 16), tcpTimerActive: parseInt(timer.split(':')[0], 16),
    tcpUnrecoveredRto: parseInt(retries, 16), tcpZeroWindowProbes: Number(probes),
  }
}

async function* readTable(table: Table) {
  const stream = createReadStream('/proc/net/' + table, { encoding: 'ascii', signal: AbortSignal.timeout(2000) })
  for await (const chunk of stream) yield String(chunk)
}

// Only scan the address families with pending requests. One scan per family per
// second at most, shared across rooms. Never put the scan on the send path.
export class TcpSampler {
  private pending = new Map<Table, Request[]>()
  private scheduled = false
  private nextScan = 0

  constructor(private readonly read: (table: Table) => AsyncIterable<string> = readTable) {}

  request(socket: Socket, report: Request['report']): void {
    if (this.read === readTable && process.platform !== 'linux') return report({ tcpStatus: 'unsupported' })
    const local = socket.localAddress && socket.localPort && endpoint(socket.localAddress, socket.localPort)
    const remote = socket.remoteAddress && socket.remotePort && endpoint(socket.remoteAddress, socket.remotePort)
    if (!local || !remote) return report({ tcpStatus: 'no_endpoint' })
    const table = local.length === 13 ? 'tcp' : 'tcp6'
    const requests = this.pending.get(table) ?? []
    requests.push({ key: local + ' ' + remote, report })
    this.pending.set(table, requests)
    if (!this.scheduled) this.scheduleNext()
  }

  private async flush(): Promise<void> {
    this.nextScan = performance.now() + 1000
    const batch = this.pending
    this.pending = new Map()
    await Promise.all([...batch].map(([table, requests]) => this.scan(table, requests)))
    this.scheduled = false
    if (this.pending.size) this.scheduleNext()
  }

  private scheduleNext(): void {
    this.scheduled = true
    setTimeout(() => void this.flush(), Math.max(25, this.nextScan - performance.now())).unref()
  }

  private async scan(table: Table, requests: Request[]): Promise<void> {
    const wanted = new Set(requests.map(item => item.key))
    const found = new Map<string, TcpSample>()
    let missing: TcpSample = { tcpStatus: 'not_found' }
    let rest = '', size = 0
    try {
      for await (const chunk of this.read(table)) {
        size += chunk.length
        if (size > MAX_SCAN_BYTES) { missing = { tcpStatus: 'scan_limit' }; break }
        const lines = (rest + chunk).split('\n')
        rest = lines.pop()!
        for (const line of lines) {
          const fields = line.trim().split(/\s+/)
          const key = fields[1] + ' ' + fields[2]
          if (wanted.has(key)) found.set(key, parseRow(fields))
        }
        if (found.size === wanted.size) break
      }
    } catch { missing = { tcpStatus: 'unavailable' } }
    for (const { key, report } of requests) {
      try { report(found.get(key) ?? missing) } catch { /* Ignore diagnostic sink failures. */ }
    }
  }
}

export const tcpSampler = new TcpSampler()
