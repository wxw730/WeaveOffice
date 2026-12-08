import * as Y from 'yjs'

function requiredMap(root, key) {
  const value = root.get(key)
  if (!(value instanceof Y.Map)) throw new Error(`文档缺少 ${key}，不自动初始化或迁移。`)
  return value
}

export function readOrder(root, axis) {
  const order = root.get(`${axis}Order`)
  if (!(order instanceof Y.Array)) throw new Error(`缺少 ${axis}Order。`)
  const ids = order.toArray()
  if (ids.some(id => typeof id !== 'string' || !id || id.length > 200) || new Set(ids).size !== ids.length) throw new Error('行列稳定 ID 无效或重复。')
  const positions = root.get(`${axis}Positions`)
  const ranks = new Map(ids.map((id, index) => {
    const rank = positions instanceof Y.Map && typeof positions.get(id) === 'string' ? positions.get(id) : `${index}/1`
    const match = /^(-?\d+)\/([1-9]\d*)$/u.exec(rank)
    if (!match || rank.length > 8192) throw new Error('行列位置格式无效。')
    return [id, [BigInt(match[1]), BigInt(match[2])]]
  }))
  return ids.sort((a, b) => {
    const left = ranks.get(a), right = ranks.get(b)
    const difference = left[0] * right[1] - right[0] * left[1]
    return difference < 0n ? -1 : difference > 0n ? 1 : a < b ? -1 : a > b ? 1 : 0
  })
}

export function inspectDocument(document, config, count) {
  const version = document.getMap('collaborationMeta').get('schemaVersion')
  if (![12, 13].includes(version)) throw new Error(`仅支持表格协同 Schema 12/13，实际为 ${String(version)}；不自动升级。`)
  const sheets = document.getMap('sheets')
  const matches = [...sheets.entries()].filter(([, root]) => root instanceof Y.Map && root.get('meta') instanceof Y.Map && root.get('meta').get('name') === config.sheetName)
  if (matches.length !== 1) throw new Error('未找到唯一同名工作表；请用 --check 查看名称后修改 sheetName。')
  const [sheetId, root] = matches[0]
  const cells = requiredMap(root, 'cells')
  for (const key of ['permissionRules', 'merges', 'dataValidations']) {
    const rules = requiredMap(root, key)
    if (rules.size) throw new Error(`工作表存在 ${key}；请先关闭防护并清除保护、合并或验证规则后测试，不绕过前端限制。`)
  }
  const rows = readOrder(root, 'row'), columns = readOrder(root, 'column')
  const range = config.target
  if (range.endRow >= rows.length || range.endColumn >= columns.length) throw new Error(`目标区域超出工作表现有尺寸（${rows.length} 行、${columns.length} 列），请缩小 range；脚本不新增行列。`)
  if (count > range.endRow - range.startRow + 1) throw new Error('目标区域行数不足。')
  return { version, sheetId, root, sheets, cells, rows, columns,
    targetRows: rows.slice(range.startRow, range.startRow + count), targetColumns: columns.slice(range.startColumn, range.endColumn + 1) }
}

export function assertSamePlan(left, right) {
  if (left.sheetId !== right.sheetId || JSON.stringify(left.targetRows) !== JSON.stringify(right.targetRows) || JSON.stringify(left.targetColumns) !== JSON.stringify(right.targetColumns)) throw new Error('各客户端行列结构不一致，停止写入。')
}

export function guardStructure(plan, onFailure) {
  const subscriptions = []
  const subscribe = (value, handler) => { value.observe(handler); subscriptions.push(() => value.unobserve(handler)) }
  const fail = () => onFailure(new Error('测试中工作表结构、合并、保护或验证规则发生变化，已停止写入。'))
  subscribe(plan.root, event => { if (event.keysChanged.size) fail() })
  subscribe(plan.sheets, event => { if (event.keysChanged.has(plan.sheetId)) fail() })
  for (const key of ['rowOrder', 'columnOrder', 'rowPositions', 'columnPositions', 'permissionRules', 'merges', 'dataValidations', 'meta']) {
    const value = plan.root.get(key)
    if (value instanceof Y.Map || value instanceof Y.Array) subscribe(value, fail)
  }
  return () => subscriptions.forEach(dispose => dispose())
}

export function writeNumber(document, cells, key, value) {
  const previous = cells.get(key)
  if (previous !== undefined && (!previous || typeof previous !== 'object' || Array.isArray(previous) || previous instanceof Y.AbstractType)) throw new Error('目标单元格不是兼容的普通记录。')
  const next = { ...previous, v: value, t: 2 }
  // Same sparse numeric cell shape as the normal adapter. Replacing a value
  // removes the old formula/rich text but retains shared style references.
  delete next.f
  delete next.si
  delete next.p
  document.transact(() => cells.set(key, next), 'standalone-load-test')
}

export function matchesExpected(cells, expected) {
  for (const [key, value] of expected) if (cells.get(key)?.v !== value || cells.get(key)?.t !== 2) return false
  return true
}

export function listSheets(document) {
  return [...document.getMap('sheets').entries()].filter(([, root]) => root instanceof Y.Map).map(([id, root]) => ({ id, name: root.get('meta') instanceof Y.Map ? root.get('meta').get('name') : null }))
}
