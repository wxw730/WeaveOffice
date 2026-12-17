import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'

const tool = new URL('./collaboration-cpu-profile.mjs', import.meta.url)
function run(args) {
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', data => { output += data })
  child.stderr.on('data', data => { output += data })
  const finished = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve({ code, signal, output }))
  })
  return { child, finished, output: () => output }
}

await test('external CPU profiler targets an existing PID, guards output/identity and cleans up its session', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'weave-cpu-profile-'))
  // Keep the fixture callback identifiable across repeated captures; V8 may
  // otherwise inline this tiny synthetic probe into Node's timer dispatcher.
  // This flag affects only the disposable test child, never the real service.
  const service = run(['--no-opt', '--inspect-port=127.0.0.1:0', '--input-type=module', '-e', `
    function collaborativeCpuProbe() {
      const end = performance.now() + 25;
      while (performance.now() < end) Math.sqrt(Math.random());
    }
    setInterval(collaborativeCpuProbe, 50);
    console.log('PROBE_READY');
  `])
  try {
    const deadline = Date.now() + 5000
    while (!service.output().includes('PROBE_READY')) {
      assert.ok(Date.now() < deadline, 'Probe did not start'); await sleep(10)
    }
    assert.ok(service.child.kill('SIGUSR1'), 'Enable Inspector on the already-running service')
    while (!/ws:\/\/127\.0\.0\.1:(\d+)\//u.test(service.output())) {
      assert.ok(Date.now() < deadline, 'Inspector did not start after SIGUSR1'); await sleep(10)
    }
    const port = /ws:\/\/127\.0\.0\.1:(\d+)\//u.exec(service.output())?.[1]
    assert.ok(port)
    const wrongOutput = join(directory, 'wrong.cpuprofile')
    const wrong = await run([tool.pathname, '--pid', String(service.child.pid + 1), '--port', port,
      '--seconds', '1', '--output', wrongOutput, '--close-inspector']).finished
    assert.equal(wrong.code, 1, wrong.output)
    assert.match(wrong.output, /Wrong target PID/u)
    await assert.rejects(stat(wrongOutput), { code: 'ENOENT' })
    assert.equal((await fetch(`http://127.0.0.1:${port}/json/list`)).status, 200, 'Wrong PID must not close an unrelated listener')

    const existing = join(directory, 'existing.cpuprofile')
    await writeFile(existing, 'previous capture')
    const overwrite = await run([tool.pathname, '--pid', String(service.child.pid), '--port', port,
      '--seconds', '1', '--output', existing]).finished
    assert.equal(overwrite.code, 1)
    assert.equal(await readFile(existing, 'utf8'), 'previous capture')

    const interruptedOutput = join(directory, 'interrupted.cpuprofile')
    const interrupted = run([tool.pathname, '--pid', String(service.child.pid), '--port', port,
      '--seconds', '30', '--output', interruptedOutput])
    const captureDeadline = Date.now() + 5000
    while (!interrupted.output().includes('CPU profiling started')) {
      assert.ok(Date.now() < captureDeadline, 'Capture did not start'); await sleep(10)
    }
    await sleep(120)
    interrupted.child.kill('SIGINT')
    const stopped = await interrupted.finished
    assert.equal(stopped.code, 0, stopped.output)
    assert.match(stopped.output, /stopped early/u)
    assert.ok(JSON.parse(await readFile(interruptedOutput, 'utf8')).samples.length > 0)
    assert.equal((await fetch(`http://127.0.0.1:${port}/json/list`)).status, 200, 'Existing Inspector remains available without --close-inspector')

    const output = join(directory, 'actual.cpuprofile')
    const actual = await run([tool.pathname, '--pid', String(service.child.pid), '--port', port,
      '--seconds', '1', '--output', output, '--close-inspector']).finished
    assert.equal(actual.code, 0, actual.output)
    assert.match(actual.output, new RegExp(`Target PID ${service.child.pid},`))
    const profile = JSON.parse(await readFile(output, 'utf8'))
    assert.ok(profile.samples.length > 0)
    assert.ok(profile.endTime > profile.startTime)
    const hotspot = profile.nodes.find(node => node.callFrame.functionName === 'collaborativeCpuProbe')
    assert.ok(hotspot, `The sampled function must belong to the target, not the helper: ${JSON.stringify({ samples: profile.samples.length, names: profile.nodes.map(node => node.callFrame.functionName) })}`)
    assert.ok(profile.samples.includes(hotspot.id))
    assert.equal((await stat(output)).mode & 0o777, 0o600)
    await sleep(800)
    await assert.rejects(fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) }))
    assert.ok(service.child.kill(0), `Closing Inspector must keep the service running: ${service.output()}`)
  } finally {
    service.child.kill('SIGTERM')
    await service.finished
    await rm(directory, { recursive: true, force: true })
  }
})
