import { pathToFileURL } from 'node:url'
import { readConversionConfig } from '@weaveoffice/office-conversion'
import { createConversionServer } from './server.js'

async function start(): Promise<void> {
  const service = createConversionServer(readConversionConfig())
  const port = await service.listen()
  console.log(`Office conversion service listening on port ${port}.`)
  let stopping = false
  const stop = () => { if (stopping) return; stopping = true; void service.close().catch(() => { process.exitCode = 1 }) }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void start().catch(error => { console.error('Conversion service startup failed.', error instanceof Error ? error.message : 'Unknown error'); process.exitCode = 1 })
