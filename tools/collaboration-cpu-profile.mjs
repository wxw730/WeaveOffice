#!/usr/bin/env node
// Standalone Inspector client. Run inside the collaboration Pod with Node >=22.
// Profiles the EXISTING service process, never this short-lived helper process.
import { open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

function optionsFrom(args) {
  const options = { pid: 1, port: 9229, seconds: 30, output: null, closeInspector: false }
  for (let index = 0; index < args.length; index++) {
    const name = args[index]
    if (name === '--close-inspector') { options.closeInspector = true; continue }
    if (!['--pid', '--port', '--seconds', '--output'].includes(name) || !args[index + 1] || args[index + 1].startsWith('--')) {
      throw new Error(`Invalid argument: ${name}`)
    }
    const value = args[++index]
    if (name === '--output') options.output = value
    else options[name.slice(2)] = Number(value)
  }
  for (const name of ['pid', 'port', 'seconds']) {
    if (!Number.isSafeInteger(options[name]) || options[name] < 1) throw new Error(`${name} must be a positive integer`)
  }
  if (options.port > 65535 || options.seconds > 120) throw new Error('port must be <=65535 and seconds <=120')
  options.output = resolve(options.output ?? `/tmp/collaboration-${options.pid}-${Date.now()}.cpuprofile`)
  return options
}

async function connect(port) {
  if (typeof WebSocket !== 'function') throw new Error('This helper needs Node >=22. Use the Node runtime inside the collaboration image (default Node 24).')
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000), redirect: 'error' })
  if (!response.ok) throw new Error(`Inspector discovery returned HTTP ${response.status}`)
  const targets = await response.json()
  const target = Array.isArray(targets) ? targets.find(value => value.type === 'node') : null
  if (!target?.webSocketDebuggerUrl) throw new Error('No Node Inspector target found')
  const url = new URL(target.webSocketDebuggerUrl)
  // Never send debugger commands to a remote or redirected endpoint.
  if (url.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.port !== String(port) || url.username || url.password) throw new Error('Inspector endpoint must be the requested loopback port')
  const socket = new WebSocket(url)
  let sequence = 0
  const pending = new Map()
  const rejectPending = error => {
    for (const waiter of [...pending.values()]) waiter.finish(error)
  }
  socket.addEventListener('message', event => {
    try {
      const message = JSON.parse(String(event.data))
      const waiter = pending.get(message.id)
      if (waiter) waiter.finish(message.error ? new Error(`Inspector: ${message.error.message}`) : null, message.result)
    } catch (error) { rejectPending(error) }
  })
  socket.addEventListener('close', () => rejectPending(new Error('Inspector connection closed')))
  socket.addEventListener('error', () => rejectPending(new Error('Inspector connection error')))
  try {
    await new Promise((resolveOpen, reject) => {
      const timer = setTimeout(() => reject(new Error('Inspector connection timed out')), 5000)
      socket.addEventListener('open', () => { clearTimeout(timer); resolveOpen() }, { once: true })
      socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Inspector connection failed')) }, { once: true })
    })
  } catch (error) { socket.close(); throw error }
  return {
    post(method, params = {}) {
      return new Promise((resolveResult, reject) => {
        const id = ++sequence
        const timer = setTimeout(() => pending.get(id)?.finish(new Error(`Inspector command timed out: ${method}`)), 20000)
        const waiter = { finish(error, result) {
          clearTimeout(timer); pending.delete(id)
          if (error) reject(error); else resolveResult(result)
        } }
        pending.set(id, waiter)
        try { socket.send(JSON.stringify({ id, method, params })) } catch (error) { waiter.finish(error) }
      })
    },
    async close() {
      if (socket.readyState === WebSocket.CLOSED) return
      await new Promise(resolveClosed => {
        const timer = setTimeout(resolveClosed, 2000)
        socket.addEventListener('close', () => { clearTimeout(timer); resolveClosed() }, { once: true })
        socket.close()
      })
    },
  }
}

async function capture(options) {
  // Exclusive creation verifies output permissions and avoids replacing an
  // earlier capture before touching the service's profiler.
  const file = await open(options.output, 'wx', 0o600)
  let client, enabled = false, profiling = false, verified = false, written = false, interrupted = false
  const controller = new AbortController()
  const interrupt = () => { interrupted = true; controller.abort() }
  process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt)
  try {
    client = await connect(options.port)
    const identity = await client.post('Runtime.evaluate', {
      expression: '({ pid: process.pid, node: process.versions.node })', returnByValue: true,
    })
    const target = identity.result?.value
    if (identity.exceptionDetails || target?.pid !== options.pid || target.pid === process.pid) {
      throw new Error(`Wrong target PID (expected ${options.pid}, received ${target?.pid ?? 'unknown'}); profiler was not started`)
    }
    verified = true
    console.log(`Target PID ${target.pid}, Node ${target.node}; helper PID ${process.pid}.`)
    if (interrupted) throw new Error('Capture cancelled before start')
    await client.post('Profiler.enable'); enabled = true
    await client.post('Profiler.setSamplingInterval', { interval: 2000 })
    await client.post('Profiler.start'); profiling = true
    console.log(`CPU profiling started for ${options.seconds}s. Keep the 100-user test editing during this window.`)
    await sleep(options.seconds * 1000, undefined, { signal: controller.signal }).catch(error => {
      if (error.name !== 'AbortError') throw error
    })
    const { profile } = await client.post('Profiler.stop'); profiling = false
    if (!Array.isArray(profile?.nodes) || !Array.isArray(profile?.samples)) throw new Error('Inspector returned no CPU profile')
    await file.writeFile(JSON.stringify(profile))
    written = true
    console.log(`Saved ${profile.samples.length} samples: ${options.output}${interrupted ? ' (stopped early)' : ''}`)
  } finally {
    process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt)
    if (profiling) await client?.post('Profiler.stop').catch(() => console.error('Could not stop the profiler; check the Inspector session.'))
    if (enabled) await client?.post('Profiler.disable').catch(() => console.error('Could not disable the profiler.'))
    if (options.closeInspector && verified) {
      // Queue close only after returning this response. close() waits for
      // Inspector clients, so disconnect our own client before the timer fires.
      const shutdown = await client?.post('Runtime.evaluate', {
        // Dynamic import from Runtime.evaluate can reject without an import
        // callback. Use Node's synchronous builtin accessor and never allow a
        // cleanup callback to throw into the service.
        expression: '(() => { if (typeof process.getBuiltinModule !== "function") return false; setTimeout(() => { try { process.getBuiltinModule("node:inspector").close(); } catch {} }, 500); return true; })()',
        returnByValue: true,
      }).catch(() => console.error('Profile cleanup could not schedule Inspector shutdown.'))
      if (shutdown && (shutdown.exceptionDetails || shutdown.result?.value !== true)) console.error('Profile saved; Inspector remains open. Automatic listener cleanup needs target Node >=22.3 or >=20.16.')
    }
    await client?.close()
    await file.close()
    if (!written) {
      // Remove only the empty/incomplete file exclusively created by this run.
      const { unlink } = await import('node:fs/promises')
      await unlink(options.output).catch(() => {})
    }
  }
}

if (process.argv.includes('--help')) {
  console.log('Inside the collaboration Pod (Node >=22):\n  node /tmp/collaboration-cpu-profile.mjs --pid 1 --seconds 30 --output /tmp/collaboration-1.cpuprofile --close-inspector\nEnable the EXISTING Node service Inspector with SIGUSR1 first. This helper never sends process signals.\n--close-inspector also closes its Inspector listener; omit when an existing debugging session must stay available.')
} else {
  await capture(optionsFrom(process.argv.slice(2))).catch(error => {
    console.error(`CPU profile failed: ${error.message}`)
    process.exitCode = 1
  })
}
