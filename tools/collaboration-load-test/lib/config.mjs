import { readFile } from 'node:fs/promises'
import path from 'node:path'

export function parseRange(value) {
  const match = /^([A-Z]{1,3})([1-9]\d*):([A-Z]{1,3})([1-9]\d*)$/u.exec(String(value).toUpperCase())
  if (!match) throw new Error('range 必须是 A2:Z501 这样的连续区域。')
  const column = text => [...text].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
  const range = { startRow: Number(match[2]) - 1, endRow: Number(match[4]) - 1, startColumn: column(match[1]), endColumn: column(match[3]) }
  if (range.endRow < range.startRow || range.endColumn < range.startColumn || range.endRow > 999999 || range.endColumn > 16383 ||
      (range.endRow - range.startRow + 1) * (range.endColumn - range.startColumn + 1) > 100000) throw new Error('range 无效或超过 100000 个候选单元格。')
  return range
}

function integer(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${name} 必须为 ${min}～${max} 的整数。`)
  return value
}

export function normalizeConfig(input, directory, overrides = {}) {
  const defaults = { stages: [10, 20, 50, 100], durationSeconds: 300, warmupSeconds: 10, intervalMs: 2000,
    ackTimeoutMs: 10000, connectTimeoutMs: 30000, requestTimeoutMs: 15000, setupConcurrency: 3,
    connectionSpacingMs: 100, healthUrls: [], healthIntervalMs: 2000, maxBufferedBytes: 1048576,
    maxPlannedOperations: 200000, randomSeed: 20261208, usersFile: 'users.txt', resultsDirectory: 'results' }
  const allowed = new Set([...Object.keys(defaults), 'documentUrl', 'sheetName', 'range', 'websocketUrl', 'editHoldMs'])
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('配置必须为 JSON 对象。')
  for (const key of Object.keys(input)) if (!allowed.has(key)) throw new Error(`未知配置字段：${key}`)
  const config = { ...defaults, ...input, ...overrides }
  let url
  try { url = new URL(config.documentUrl) } catch { throw new Error('documentUrl 必须是完整的文档详情页地址。') }
  const matched = /^\/collaborative-sheet\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,127})\/?$/u.exec(url.pathname)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !matched) throw new Error('documentUrl 必须是不含查询参数的 /collaborative-sheet/协作标识 地址。')
  config.collaborationKey = matched[1]
  config.origin = url.origin
  config.apiBase = `${url.origin}/api/v1`
  const websocket = new URL(config.websocketUrl || `${url.origin.replace(/^http/u, 'ws')}/collaboration`)
  if (!['ws:', 'wss:'].includes(websocket.protocol) || websocket.host !== url.host || websocket.username || websocket.password || websocket.search || websocket.hash ||
      (url.protocol === 'https:' && websocket.protocol !== 'wss:')) throw new Error('websocketUrl 必须与详情地址同主机、同端口，不允许携带凭证或 HTTPS 降级。')
  config.websocketUrl = websocket.href.replace(/\/$/u, '')
  if (typeof config.sheetName !== 'string' || !config.sheetName.trim()) throw new Error('必须明确配置 sheetName。')
  config.target = parseRange(config.range)
  if (!Array.isArray(config.stages) || !config.stages.length || config.stages.length > 12) throw new Error('stages 必须包含 1～12 个人数档位。')
  config.stages.forEach((n, i) => { integer(n, '人数', 1, 500); if (i && n <= config.stages[i - 1]) throw new Error('stages 必须递增且不能重复。') })
  if (config.target.endRow - config.target.startRow + 1 < Math.max(...config.stages)) throw new Error('目标区域行数必须不少于最大人数；每人使用一行。')
  for (const [name, min, max] of [
    ['durationSeconds', 1, 3600], ['warmupSeconds', 0, 120], ['intervalMs', 100, 60000],
    ['ackTimeoutMs', 100, 60000], ['connectTimeoutMs', 1000, 120000], ['requestTimeoutMs', 1000, 60000],
    ['setupConcurrency', 1, 10], ['connectionSpacingMs', 0, 5000], ['healthIntervalMs', 1000, 60000],
    ['maxBufferedBytes', 1024, 16777216], ['maxPlannedOperations', 1, 200000], ['randomSeed', 1, 2147483647],
  ]) integer(config[name], name, min, max)
  config.editHoldMs ??= Math.min(800, Math.floor(config.intervalMs / 2))
  integer(config.editHoldMs, 'editHoldMs', 0, Math.min(10000, config.intervalMs - 1))
  const planned = config.stages.reduce((sum, n) => sum + n * Math.ceil((config.durationSeconds + config.warmupSeconds) * 1000 / config.intervalMs), 0)
  if (planned > config.maxPlannedOperations) throw new Error(`本次最多 ${planned} 次编辑，超过 maxPlannedOperations，拒绝启动。`)
  if (!Array.isArray(config.healthUrls) || config.healthUrls.length > 8) throw new Error('healthUrls 最多 8 个地址。')
  config.healthUrls.forEach(value => {
    const health = new URL(value)
    if (!['http:', 'https:'].includes(health.protocol) || health.username || health.password || health.search || health.hash) throw new Error('健康检查地址不能包含凭证或查询参数。')
  })
  for (const key of ['usersFile', 'resultsDirectory']) {
    if (typeof config[key] !== 'string' || !config[key]) throw new Error(`${key} 必须是路径。`)
    config[key] = path.resolve(directory, config[key])
  }
  return config
}

export async function loadConfig(file, overrides) {
  const filename = path.resolve(file)
  return normalizeConfig(JSON.parse(await readFile(filename, 'utf8')), path.dirname(filename), overrides)
}

export async function loadUsers(file, count) {
  const users = (await readFile(file, 'utf8')).replace(/^\uFEFF/u, '').split(/\r?\n/u).map(line => line.trim()).filter(line => line && !line.startsWith('#'))
  const seen = new Set()
  for (const user of users) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/u.test(user)) throw new Error('工号文件含无效工号；只允许字母、数字、点、下划线、连字符，最长 36 字符。')
    if (seen.has(user)) throw new Error('工号文件含重复工号；请去重，不能用同一用户冒充多名用户。')
    seen.add(user)
  }
  if (users.length < count) throw new Error(`需要 ${count} 个不同工号，文件只有 ${users.length} 个。`)
  return users.slice(0, count)
}

export async function mapLimit(items, concurrency, operation) {
  const results = new Array(items.length)
  let next = 0, failure
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (!failure) {
      const i = next++
      if (i >= items.length) return
      try { results[i] = await operation(items[i], i) } catch (error) { failure ||= error }
    }
  }))
  if (failure) throw failure
  return results
}
