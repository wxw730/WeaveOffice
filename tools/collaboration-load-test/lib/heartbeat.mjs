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
  const samplers = new Set()
  const timer = setInterval(() => { for (const sample of samplers) sample() }, 5000)
  timer.unref()
  let ended = false
  function record(event, fields) {
    if (ended) return
    if (stream.destroyed || stream.writableNeedDrain) { stats.droppedRecords++; return }
    stream.write(JSON.stringify({ event, timestamp: new Date().toISOString(), ...fields }) + '\n')
  }
  return {
    attach(ws, role, clientIndex, isClosing) {
      let connectionId = null, lastSequence = null, lastPing, lastPong, lastMessage
      let messages = 0, localPort = null, socket, reported = false
      const history = []
      const age = time => time === undefined ? null : Math.round(performance.now() - time)
      const snapshot = () => ({
        timestamp: new Date().toISOString(), localPort, readyState: ws.readyState, messages,
        lastMessageAgoMs: age(lastMessage), lastPingAgoMs: age(lastPing), lastPongWrittenAgoMs: age(lastPong),
        bytesRead: socket?.bytesRead ?? null, bytesWritten: socket?.bytesWritten ?? null,
        readableLength: socket?.readableLength ?? null, writableLength: socket?.writableLength ?? null,
        paused: socket?.isPaused() ?? null, writableNeedDrain: socket?.writableNeedDrain ?? null,
        bufferedBytes: ws.bufferedAmount,
      })
      const sample = () => {
        if (ended || isClosing() || reported) return
        history.push(snapshot())
        if (history.length > 12) history.shift()
      }
      ws.once('upgrade', response => {
        socket = response.socket
        localPort = socket?.localPort ?? null
      })
      ws.once('open', () => {
        if (ended || isClosing()) return
        samplers.add(sample)
        sample()
      })
      ws.on('message', () => { messages++; lastMessage = performance.now() })
      function unexpected(code, source, providerSilenceMs = null) {
        if (reported || ended || isClosing()) return
        reported = true
        samplers.delete(sample)
        const fields = { role, clientIndex, connectionId, lastSequence, code, source,
          providerSilenceMs, lastPingAgoMs: age(lastPing), socket: snapshot() }
        stats.firstUnexpectedClose ??= fields
        record('unexpected_close', { ...fields, history })
      }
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
            lastPong = performance.now()
            stats.pongsWritten++
            stats.maxPongWriteMs = Math.max(stats.maxPongWriteMs, pongWriteMs)
          }
          record(error ? 'pong_error' : 'pong_written', { ...info, pongWriteMs, bufferedBytes: ws.bufferedAmount })
        })
        record('ping_received', { ...info, serverPingAt: tag ? new Date(Number(tag[3])).toISOString() : null, bufferedBytes })
      })
      ws.once('close', code => {
        samplers.delete(sample)
        unexpected(code, 'websocket_close')
      })
      return {
        providerClose(lastReceived, connected) {
          const silence = lastReceived ? Math.max(0, Date.now() - lastReceived) : null
          // y-websocket 3.1 also uses null for explicit provider.disconnect().
          const watchdog = connected && silence !== null && silence > 30000
          unexpected(0, watchdog ? 'provider_watchdog' : 'provider_local', silence)
        },
      }
    },
    async finish() {
      ended = true
      clearInterval(timer)
      samplers.clear()
      stream.end()
      await flushed
      return stats
    },
  }
}
