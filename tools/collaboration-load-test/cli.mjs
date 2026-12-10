import { loadConfig } from './lib/config.mjs'
import { execute } from './lib/runner.mjs'

const args = process.argv.slice(2)
const options = {}, overrides = {}
let run = false, configFile = 'config.json'
function value(argument, name) { return argument.slice(name.length + 3) }
try {
  for (const argument of args) {
    if (argument === '--help') {
      console.log('独立协同压测工具（Node >=20.9.0）\n默认/--check：只检查登录、权限、文档及区域，不写单元格。\n--config=config.json\n--clients=10 或 --stages=10,20,50,100\n--duration=300 --warmup=10 --interval=2000 --edit-hold=800\n写入必须同时提供：--run --confirm-document=协作标识\n详见 README.txt。')
      process.exit(0)
    } else if (argument === '--check') options.check = true
    else if (argument === '--run') run = true
    else if (argument.startsWith('--config=')) configFile = value(argument, 'config')
    else if (argument.startsWith('--confirm-document=')) options.confirmDocument = value(argument, 'confirm-document')
    else if (argument.startsWith('--clients=')) overrides.stages = [Number(value(argument, 'clients'))]
    else if (argument.startsWith('--stages=')) overrides.stages = value(argument, 'stages').split(',').map(Number)
    else if (argument.startsWith('--duration=')) overrides.durationSeconds = Number(value(argument, 'duration'))
    else if (argument.startsWith('--warmup=')) overrides.warmupSeconds = Number(value(argument, 'warmup'))
    else if (argument.startsWith('--interval=')) overrides.intervalMs = Number(value(argument, 'interval'))
    else if (argument.startsWith('--edit-hold=')) overrides.editHoldMs = Number(value(argument, 'edit-hold'))
    else throw new Error(`未知参数：${argument}`)
  }
  if (run && options.check) throw new Error('--run 与 --check 不能同时使用。')
  const config = await loadConfig(configFile, overrides)
  const controller = new AbortController()
  const stop = () => { console.log('收到停止信号，停止新写入并关闭测试连接、退出本次测试 Session…'); controller.abort() }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    const report = await execute(config, { ...options, run, signal: controller.signal })
    process.exitCode = report.status === 'completed' ? 0 : 1
  } finally {
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
  }
} catch (error) {
  console.error(`无法启动：${error.message}`)
  process.exitCode = 1
}
