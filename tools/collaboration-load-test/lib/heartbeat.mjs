import { createWriteStream } from 'node:fs'
import { finished } from 'node:stream/promises'
import { performance } from 'node:perf_hooks'

// Only decode the service's bounded, versioned control frame. Never log raw frames.
const probe = /^wo1:([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}):([1-9]\d{0,9}):(\d{13})$/u

export function heartbeatLog(filename) {
  const stream = createWriteStream(filename, { mode: 0o600, highWaterMark: 1024 * 1024 })
  const stats = { pingsReceived: 0, pongsWritten: 0, pongErrors: 0, untaggedPings: 0,
    maxPongWriteMs: 0, firstUnexpectedClose: null, droppedRecords: 0, logError: false }
  const flushed = finished(stream).catch(() => { stats.logError = true })
  let ended = false
  function record(event, fields) {
    if (ended) return
    if (stream.destroyed || stream.writableNeedDrain) { stats.droppedRecords++; return }
    stream.write(JSON.stringify({ event, timestamp: new Date().toISOString(), ...fields }) + '\n')
  }
  return {
    attach(ws, role, clientIndex, isClosing) {
      let connectionId = null, lastSequence = null, lastPing
      ws.on('ping', data => {
        if (ws.readyState !== ws.OPEN) return
        lastPing = performance.now()
        const start = lastPing
        const tag = probe.exec(data.toString('utf8'))
        if (tag) connectionId = tag[1]
        else stats.untaggedPings++
        lastSequence = tag ? Number(tag[2]) : null
        const info = { role, clientIndex, connectionId, sequence: lastSequence }
        const bufferedBytes = ws.bufferedAmount
        stats.pingsReceived++
        // autoPong is disabled on these sockets. Echo exactly once, before disk I/O.
        ws.pong(data, true, error => {
          if (ended) return
          const pongWriteMs = Math.round((performance.now() - start) * 1000) / 1000
          if (error) stats.pongErrors++
          else {
            stats.pongsWritten++
            stats.maxPongWriteMs = Math.max(stats.maxPongWriteMs, pongWriteMs)
          }
          record(error ? 'pong_error' : 'pong_written', { ...info, pongWriteMs, bufferedBytes: ws.bufferedAmount })
        })
        record('ping_received', { ...info, serverPingAt: tag ? new Date(Number(tag[3])).toISOString() : null, bufferedBytes })
      })
      ws.once('close', code => {
        if (ended || isClosing()) return
        const fields = { role, clientIndex, connectionId, lastSequence, code,
          lastPingAgoMs: lastPing === undefined ? null : Math.round(performance.now() - lastPing) }
        stats.firstUnexpectedClose ??= fields
        record('unexpected_close', fields)
      })
    },
    async finish() {
      ended = true
      stream.end()
      await flushed
      return stats
    },
  }
}
