import { loadFullFlowConfig } from './lib/full-flow-config.mjs'
import { executeFullFlow } from './lib/full-flow.mjs'

const names = { 'base-url': 'baseUrl', users: 'usersFile', owner: 'ownerUserId', documents: 'documents', clients: 'clients',
  duration: 'durationSeconds', warmup: 'warmupSeconds', interval: 'intervalMs', 'edit-hold': 'editHoldMs',
  'title-prefix': 'titlePrefix', results: 'resultsDirectory' }
const numeric = new Set(['documents', 'clients', 'duration', 'warmup', 'interval', 'edit-hold'])
const options = {}, overrides = {}
let configFile = 'full-flow.example.json', run = false, check = false
try {
  for (const argument of process.argv.slice(2)) {
    if (argument === '--help') {
      console.log('独立全流程压测（Node >=20.9.0）\n本地检查：node full-flow.mjs --check\n默认配置 full-flow.example.json；工号文件 users.txt，第一人为所有者。\n--config=文件 --base-url=http://地址:端口 --users=users.txt --owner=可选所有者工号\n--documents=6 --clients=100 --duration=180 --interval=3000 --edit-hold=800 --warmup=10\n--title-prefix=协同压测 --results=结果目录\n实际创建/授权/写入必须同时提供 --run --confirm-origin=http://地址:端口\n每次创建全新文档，不复用或删除旧文档；详见 README.txt。')
      process.exit(0)
    } else if (argument === '--run') run = true
    else if (argument === '--check') check = true
    else {
      const match = /^--([a-z-]+)=(.*)$/u.exec(argument)
      if (!match || !match[2]) throw new Error(`未知或空参数：${argument}；参数使用 --名称=值。`)
      const [, name, value] = match
      if (name === 'config') configFile = value
      else if (name === 'confirm-origin') options.confirmOrigin = value
      else if (names[name]) overrides[names[name]] = numeric.has(name) ? Number(value) : value
      else throw new Error(`未知参数：--${name}`)
    }
  }
  if (run && check) throw new Error('--run 与 --check 不能同时使用。')
  const config = await loadFullFlowConfig(configFile, overrides)
  const controller = new AbortController()
  const stop = () => { console.log('停止全流程，取消准备请求并通知各压测进程退出；测试文档保留。'); controller.abort() }
  process.once('SIGINT', stop); process.once('SIGTERM', stop)
  try {
    const report = await executeFullFlow(config, { ...options, run, signal: controller.signal })
    process.exitCode = ['checked', 'completed'].includes(report.status) ? 0 : 1
  } finally {
    process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop)
  }
} catch (error) {
  console.error(`无法启动全流程：${error.message}`)
  process.exitCode = 1
}
