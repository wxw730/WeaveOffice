import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { normalizeConfig, loadUsers } from './config.mjs'
import { createBlankXlsx } from './blank-xlsx.mjs'

const workflowKeys = ['baseUrl', 'documents', 'clients', 'ownerUserId', 'titlePrefix']
const loadKeys = ['sheetName', 'range', 'usersFile', 'durationSeconds', 'warmupSeconds', 'intervalMs', 'editHoldMs',
  'ackTimeoutMs', 'connectTimeoutMs', 'requestTimeoutMs', 'setupConcurrency', 'connectionSpacingMs', 'healthUrls',
  'healthIntervalMs', 'maxBufferedBytes', 'maxPlannedOperations', 'randomSeed', 'resultsDirectory', 'websocketUrl']

export function normalizeFullFlowConfig(input, directory, overrides = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('全流程配置必须为 JSON 对象。')
  const allowed = new Set([...workflowKeys, ...loadKeys])
  for (const key of [...Object.keys(input), ...Object.keys(overrides)]) if (!allowed.has(key)) throw new Error(`未知全流程配置字段：${key}`)
  const config = { documents: 1, clients: 100, titlePrefix: '协同压测', sheetName: '工作表1', range: 'A2:Z501',
    durationSeconds: 180, intervalMs: 3000, resultsDirectory: 'results-full-flow', ...input, ...overrides }
  let origin
  try {
    const url = new URL(config.baseUrl)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error()
    origin = url.origin
  } catch { throw new Error('baseUrl 必须是不含路径、凭证或查询参数的服务地址，如 http://15.65.1.109:8080。') }
  if (!Number.isSafeInteger(config.documents) || config.documents < 1 || config.documents > 12) throw new Error('documents 必须为 1～12。')
  if (!Number.isSafeInteger(config.clients) || config.clients < 1 || config.clients > 500 || config.documents * config.clients > 2000) throw new Error('每文档 clients 必须为 1～500，总编辑连接不能超过 2000。')
  if (config.ownerUserId !== undefined && (typeof config.ownerUserId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/u.test(config.ownerUserId))) throw new Error('ownerUserId 不是有效工号。')
  if (typeof config.titlePrefix !== 'string' || !config.titlePrefix.trim() || config.titlePrefix.length > 80 || /[\u0000-\u001F<>:"/\\|?*]/u.test(config.titlePrefix)) throw new Error('titlePrefix 必须为 1～80 字符，不能含控制字符或文件名禁止字符。')
  const loadInput = Object.fromEntries(loadKeys.filter(key => config[key] !== undefined).map(key => [key, config[key]]))
  const load = normalizeConfig({ ...loadInput, stages: [config.clients], documentUrl: `${origin}/collaborative-sheet/new-test-document` }, directory)
  const planned = config.documents * config.clients * Math.ceil((load.durationSeconds + load.warmupSeconds) * 1000 / load.intervalMs)
  if (planned > load.maxPlannedOperations) throw new Error(`所有文档合计最多 ${planned} 次编辑，超过 maxPlannedOperations。`)
  // Build now: reject invalid sheet names/large dimensions before any HTTP or file mutation.
  const workbook = createBlankXlsx(load.sheetName, load.target.endRow + 1, load.target.endColumn + 1)
  return { origin, documents: config.documents, clients: config.clients, ownerUserId: config.ownerUserId,
    titlePrefix: config.titlePrefix, planned, loadInput, load, workbook }
}

export async function loadFullFlowConfig(file, overrides) {
  const filename = path.resolve(file)
  return normalizeFullFlowConfig(JSON.parse(await readFile(filename, 'utf8')), path.dirname(filename), overrides)
}

export async function validateFullFlowUsers(config) {
  return loadUsers(config.load.usersFile, config.clients)
}

export function documentLoadConfig(config, documentUrl, resultsDirectory) {
  return { ...config.loadInput, documentUrl, usersFile: config.load.usersFile, stages: [config.clients], resultsDirectory,
    // Make even omitted settings reproducible in the per-document configuration.
    durationSeconds: config.load.durationSeconds, warmupSeconds: config.load.warmupSeconds,
    intervalMs: config.load.intervalMs, editHoldMs: config.load.editHoldMs,
    sheetName: config.load.sheetName, range: config.load.range }
}
