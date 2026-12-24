import { pathToFileURL } from 'node:url'
import { readConversionConfig } from '@weaveoffice/office-conversion'
import { errorDetails } from './diagnostics.js'
import { createConversionServer } from './server.js'

function lifecycleFailure(stage: 'configuration' | 'listen' | 'shutdown', error: unknown) {
  // Config validation identifies the offending setting without including its value.
  const message = stage === 'configuration' && error instanceof TypeError
    ? error.message.slice(0, 256)
    : stage === 'listen' ? '转换服务监听失败。' : stage === 'shutdown' ? '转换服务停止失败。' : '转换服务配置无效。'
  console.error(JSON.stringify({ event: 'conversion_service_failed', timestamp: new Date().toISOString(),
    failedStage: stage, errorMessage: message, ...errorDetails(error) }))
  process.exitCode = 1
}

async function start(): Promise<void> {
  let stage: 'configuration' | 'listen' = 'configuration'
  try {
    const service = createConversionServer(readConversionConfig())
    stage = 'listen'
    const port = await service.listen()
    console.log(`Office conversion service listening on port ${port}.`)
    let stopping = false
    const stop = () => {
      if (stopping) return
      stopping = true
      void service.close().catch(error => lifecycleFailure('shutdown', error))
    }
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
  } catch (error) { lifecycleFailure(stage, error) }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void start()
