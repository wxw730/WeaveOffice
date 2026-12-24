import { createServer, type ServerResponse } from 'node:http'
import { fork, type ChildProcess } from 'node:child_process'
import { timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { OfficeConversionError, type OfficeConversionOperation } from '@weaveoffice/shared'
import { CONVERSION_CONTENT_TYPE, readBoundedBody, type ConversionConfig } from '@weaveoffice/office-conversion'
import { createConversionTrace, errorDetails, type ChildMessage } from './diagnostics.js'

const operations: readonly OfficeConversionOperation[] = ['import-xls', 'import-xlsx', 'import-docx', 'export-xlsx', 'export-docx']

export function createConversionServer(config: ConversionConfig) {
  let accepting = true, active = 0, queued = 0
  const children = new Set<ChildProcess>()
  const waiters: Array<() => void> = []
  const json = (res: ServerResponse, status: number, body: object) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) }
  const authorized = (header: string | undefined) => {
    const expected = Buffer.from(`Bearer ${config.token}`), actual = Buffer.from(header ?? '')
    return actual.length === expected.length && timingSafeEqual(actual, expected)
  }
  const server = createServer((req, res) => {
    if (req.method === 'GET' && ['/health', '/ready'].includes(req.url ?? '')) { json(res, accepting ? 200 : 503, { status: accepting ? 'ready' : 'stopping', service: 'weaveoffice-conversion', active, queued }); return }
    const operation = operations.find(name => req.url === '/internal/convert/' + name) ?? null
    const trace = createConversionTrace(req, operation, config, { active, queued })
    res.setHeader('X-Request-Id', trace.requestId)
    let cancelReason: 'client_disconnected' | 'deadline' | 'shutdown' | undefined
    void (async () => {
      if (!authorized(req.headers.authorization)) throw new OfficeConversionError('CONVERSION_ACCESS_DENIED', '转换服务访问被拒绝。', 401)
      trace.stage('route')
      if (req.method !== 'POST' || !operation) throw new OfficeConversionError('CONVERSION_ROUTE_NOT_FOUND', '转换接口不存在。', 404)
      trace.stage('admission')
      if (!accepting || active >= config.maxConcurrentTasks && queued >= config.maxQueuedTasks) throw new OfficeConversionError('CONVERSION_BUSY', '转换服务繁忙，请稍后重试。', 503)
      trace.stage('protocol')
      if (req.headers['content-type'] !== CONVERSION_CONTENT_TYPE) throw new OfficeConversionError('CONVERSION_PROTOCOL_INVALID', '转换协议不匹配。', 400)
      const abort = new AbortController()
      const disconnected = () => {
        if (res.writableEnded) return
        cancelReason ??= accepting ? 'client_disconnected' : 'shutdown'
        abort.abort()
      }
      res.once('close', disconnected)
      const deadline = setTimeout(() => { cancelReason ??= 'deadline'; abort.abort() }, config.taskTimeoutMs)
      let admitted = false
      let child: ChildProcess | undefined
      const reapChild = async () => {
        if (!child) return
        if (child.exitCode === null && child.signalCode === null && child.pid) {
          await new Promise<void>(resolve => { child!.once('exit', () => resolve()); child!.kill('SIGKILL') })
        }
        children.delete(child)
        child = undefined
      }
      try {
        if (active >= config.maxConcurrentTasks) {
          trace.stage('queue')
          queued++
          try {
            await new Promise<void>((resolve, reject) => {
              const wake = () => { abort.signal.removeEventListener('abort', cancel); resolve() }
              const cancel = () => { const index = waiters.indexOf(wake); if (index >= 0) waiters.splice(index, 1); reject(new OfficeConversionError('CONVERSION_TIMEOUT', '转换等待超时或已取消。', 504)) }
              waiters.push(wake)
              abort.signal.addEventListener('abort', cancel, { once: true })
            })
          } finally { queued-- }
        } else active++
        admitted = true
        if (!accepting) throw new OfficeConversionError('CONVERSION_BUSY', '转换服务正在停止，请稍后重试。', 503)
        abort.signal.throwIfAborted()
        trace.stage('receive')
        const input = await new Promise<Buffer>((resolve, reject) => {
          const cancel = () => reject(new OfficeConversionError('CONVERSION_TIMEOUT', '文件接收超时或已取消。', 504))
          abort.signal.addEventListener('abort', cancel, { once: true })
          void readBoundedBody(req, (operation.startsWith('import-') ? config.limits.maxInputBytes : config.maxOutputBytes) + 1024 * 1024)
            .then(resolve, reject).finally(() => abort.signal.removeEventListener('abort', cancel))
          if (abort.signal.aborted) cancel()
        })
        abort.signal.throwIfAborted()
        if (!accepting) throw new OfficeConversionError('CONVERSION_BUSY', '转换服务正在停止，请稍后重试。', 503)
        trace.requestBody.frameBytes = input.byteLength
        trace.stage('startChild')
        const process = fork(fileURLToPath(new URL('./child.ts', import.meta.url)), [], {
          execArgv: ['--import', 'tsx', `--max-old-space-size=${config.childHeapMb}`], serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
          env: { PATH: globalThis.process.env.PATH, NODE_ENV: 'production' },
        })
        trace.child.pid = process.pid
        child = process
        children.add(process)
        const result = await new Promise<Uint8Array>((resolve, reject) => {
          let settled = false
          const finish = (error?: unknown, data?: Uint8Array) => { if (settled) return; settled = true; abort.signal.removeEventListener('abort', cancel); error ? reject(error) : resolve(data!); process.kill('SIGKILL') }
          const cancel = () => finish(new OfficeConversionError('CONVERSION_TIMEOUT', '文件转换超时或已取消，请稍后重试。', 504))
          abort.signal.addEventListener('abort', cancel, { once: true })
          process.once('error', error => {
            if (settled) return
            trace.child.details = errorDetails(error)
            finish(new OfficeConversionError('CONVERSION_FAILED', '转换进程启动失败。'))
          })
          process.once('exit', (code, signal) => {
            // The normal cleanup SIGKILL must not be mistaken for a worker crash.
            if (settled) return
            trace.child.exitCode = code
            trace.child.exitSignal = signal
            finish(new OfficeConversionError('CONVERSION_FAILED', '转换进程异常退出，请检查资源配置。'))
          })
          process.on('message', (message: ChildMessage) => {
            if (settled) return
            if ('stage' in message) { trace.progress(message); return }
            if ('error' in message) {
              trace.child.details = message.details
              finish(new OfficeConversionError(message.error.code, message.error.message, message.error.statusCode))
            } else if (message.data instanceof Uint8Array && message.data.byteLength <= config.maxOutputBytes) finish(undefined, message.data)
            else finish(new OfficeConversionError('CONVERSION_PROTOCOL_INVALID', '转换进程返回数据无效。', 502))
          })
          process.send({ input, operation, config }, error => { if (error) finish(error) })
          if (abort.signal.aborted) cancel()
        })
        await reapChild()
        // Publish success only after capacity is actually available again.
        res.writeHead(200, { 'content-type': CONVERSION_CONTENT_TYPE, 'cache-control': 'no-store' })
        res.end(result)
        trace.completed(result.byteLength)
      } finally {
        // Always reap the child before releasing capacity, including failed tasks.
        await reapChild()
        clearTimeout(deadline)
        res.off('close', disconnected)
        if (admitted) {
          const next = waiters.shift()
          if (next) next()
          else active--
        }
      }
    })().catch((error: unknown) => {
      const classified = error instanceof OfficeConversionError ? error : new OfficeConversionError('CONVERSION_FAILED', '文件转换失败，请稍后重试。')
      const canRespond = !res.headersSent && !res.destroyed
      trace.failed(error, classified, canRespond, cancelReason)
      if (canRespond) {
        if (!req.complete) res.once('finish', () => req.destroy())
        json(res, classified.statusCode, { error: { code: classified.code, message: classified.message } })
      }
    })
  })
  return {
    server,
    async listen(): Promise<number> {
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(config.port, config.host, () => { server.off('error', reject); resolve() }) })
      return (server.address() as import('node:net').AddressInfo).port
    },
    async close(): Promise<void> {
      accepting = false
      // Pending/active HTTP responses are aborted; all child processes are reaped.
      const exits = [...children].filter(child => child.pid && child.exitCode === null && child.signalCode === null).map(child => new Promise<void>(resolve => { child.once('exit', () => resolve()); child.kill('SIGKILL') }))
      server.closeAllConnections()
      await Promise.all(exits)
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
  }
}
