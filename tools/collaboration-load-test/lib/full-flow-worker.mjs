// Internal subprocess entry. Credentials are acquired in this process, never
// passed on the command line, over IPC, or written to the per-document config.
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { loadConfig } from './config.mjs'
import { execute } from './runner.mjs'

const [configFile, confirmDocument] = process.argv.slice(2)
const controller = new AbortController()
const stop = () => { console.log('停止新写入，清理本进程连接和 Session…'); controller.abort() }
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
try {
  if (!configFile || !confirmDocument || process.argv.length !== 4) throw new Error('内部压测入口参数无效。')
  const config = await loadConfig(configFile)
  const report = await execute(config, { run: true, confirmDocument, signal: controller.signal })
  await writeFile(path.join(config.resultsDirectory, 'worker-report.json'), JSON.stringify(report, null, 2), { mode: 0o600 })
  process.exitCode = report.status === 'completed' ? 0 : 1
} catch (error) {
  console.error(`压测子进程失败：${error.message}`)
  process.exitCode = 1
} finally {
  process.removeListener('SIGINT', stop)
  process.removeListener('SIGTERM', stop)
}
