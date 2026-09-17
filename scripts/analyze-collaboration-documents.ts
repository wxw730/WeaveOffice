import * as Y from 'yjs'

import {
  analyzeCollaborationDocument,
  createMySqlCollaborationPersistence,
  createObjectStorageCollaborationSnapshotStore,
  type CollaborationDocumentMetrics,
} from '@weaveoffice/collaboration-core'
import {
  createMySqlDatabase,
  readDatabaseConfig,
} from '@weaveoffice/database'
import {
  createS3ObjectStorage,
  readOptionalObjectStorageConfig,
} from '@weaveoffice/object-storage'

interface CliOptions {
  all: boolean
  json: boolean
  selectors: string[]
}

interface DocumentStorageRow {
  id: string
  collaboration_key: string
  title: string
  status: string
  sequence: string
  snapshot_count: string
  snapshot_bytes: string
  latest_snapshot_bytes: string
  update_count: string
  update_bytes: string
}

interface StorageMetrics {
  sequence: number
  snapshotCount: number
  snapshotBytes: number
  latestSnapshotBytes: number
  updateCount: number
  updateBytes: number
}

interface DocumentDiagnosticResult {
  document: {
    id: string
    collaborationKey: string
    title: string
    status: string
  }
  storage: StorageMetrics
  timings: {
    loadMilliseconds: number
    applyMilliseconds: number
    analyzeMilliseconds: number
  }
  metrics: CollaborationDocumentMetrics
}

const HELP = `用法：
  npm run analyze:collaboration-documents -- --document <文档 ID|协作键|完整标题>
  npm run analyze:collaboration-documents -- --all

选项：
  --document <值>  可重复指定；完整匹配文档 ID、collaboration_key 或标题
  --all            分析数据库中的全部文档（包括回收站文档）
  --json           输出便于保存和比较的 JSON
  --help            显示帮助

该命令只读取 MySQL 和 Yjs 文档，不会保存、压缩或迁移数据。`

function parseOptions(arguments_: string[]): CliOptions | undefined {
  const options: CliOptions = { all: false, json: false, selectors: [] }

  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index]

    if (argument === '--help' || argument === '-h') {
      console.log(HELP)
      return undefined
    }

    if (argument === '--all') {
      options.all = true
      continue
    }

    if (argument === '--json') {
      options.json = true
      continue
    }

    if (argument === '--document') {
      const selector = arguments_[index + 1]?.trim()

      if (!selector) {
        throw new TypeError('--document 后必须提供文档 ID、协作键或完整标题。')
      }

      options.selectors.push(selector)
      index += 1
      continue
    }

    if (argument.startsWith('--document=')) {
      const selector = argument.slice('--document='.length).trim()

      if (!selector) {
        throw new TypeError('--document 后必须提供文档 ID、协作键或完整标题。')
      }

      options.selectors.push(selector)
      continue
    }

    throw new TypeError(`无法识别的参数：${argument}`)
  }

  if (options.all === (options.selectors.length > 0)) {
    throw new TypeError('请使用 --all，或至少提供一个 --document，但不能同时使用。')
  }

  return options
}

function toSafeInteger(value: string, field: string): number {
  const parsed = Number(value)

  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new TypeError(`数据库字段 ${field} 不是安全的非负整数：${value}`)
  }

  return parsed
}

function toStorageMetrics(row: DocumentStorageRow): StorageMetrics {
  return {
    sequence: toSafeInteger(row.sequence, 'sequence'),
    snapshotCount: toSafeInteger(row.snapshot_count, 'snapshot_count'),
    snapshotBytes: toSafeInteger(row.snapshot_bytes, 'snapshot_bytes'),
    latestSnapshotBytes: toSafeInteger(
      row.latest_snapshot_bytes,
      'latest_snapshot_bytes',
    ),
    updateCount: toSafeInteger(row.update_count, 'update_count'),
    updateBytes: toSafeInteger(row.update_bytes, 'update_bytes'),
  }
}

function selectDocuments(
  rows: DocumentStorageRow[],
  options: CliOptions,
): DocumentStorageRow[] {
  if (options.all) return rows

  const selected = new Map<string, DocumentStorageRow>()

  for (const selector of options.selectors) {
    const matches = rows.filter(
      (row) =>
        row.id === selector ||
        row.collaboration_key === selector ||
        row.title === selector,
    )

    if (matches.length === 0) {
      throw new Error(`没有找到完整匹配“${selector}”的文档。`)
    }

    for (const match of matches) selected.set(match.id, match)
  }

  return [...selected.values()]
}

function roundMilliseconds(value: number): number {
  return Math.round(value * 100) / 100
}

function formatBytes(value: number): string {
  if (value < 1_024) return `${value} B`

  const units = ['KiB', 'MiB', 'GiB']
  let size = value
  let unit = -1

  do {
    size /= 1_024
    unit += 1
  } while (size >= 1_024 && unit < units.length - 1)

  return `${size.toFixed(2)} ${units[unit]}`
}

function printResults(results: DocumentDiagnosticResult[]): void {
  console.table(
    results.map((result) => ({
      标题: result.document.title,
      文档ID: result.document.id,
      状态: result.document.status,
      工作表: result.metrics.totals.sheetCount,
      单元格记录: result.metrics.totals.cells.records,
      仅样式单元格: result.metrics.totals.cells.styleOnlyCells,
      空记录: result.metrics.totals.cells.logicallyEmptyCells,
      重复样式单元格: result.metrics.totals.cells.repeatedStyleCells,
      样式引用单元格: result.metrics.totals.cells.styleReferenceCells,
      样式字典: result.metrics.styleCatalogEntries,
      合并后Yjs: formatBytes(result.metrics.encodedBytes),
      持久化总量: formatBytes(
        result.storage.snapshotBytes + result.storage.updateBytes,
      ),
      对象快照: formatBytes(result.storage.snapshotBytes),
      MySQL增量: formatBytes(result.storage.updateBytes),
      加载毫秒: result.timings.loadMilliseconds,
    })),
  )

  for (const result of results) {
    console.log(`\n${result.document.title}（${result.document.id}）工作表明细：`)
    console.table(
      result.metrics.sheets.map((sheet) => ({
        工作表: sheet.name ?? sheet.id,
        行数: sheet.rows,
        列数: sheet.columns,
        单元格记录: sheet.cells.records,
        有值: sheet.cells.valueCells,
        有公式: sheet.cells.formulaCells,
        有样式: sheet.cells.styledCells,
        样式引用: sheet.cells.styleReferenceCells,
        仅样式: sheet.cells.styleOnlyCells,
        空记录: sheet.cells.logicallyEmptyCells,
        不重复样式: sheet.cells.distinctStyles,
        重复样式单元格: sheet.cells.repeatedStyleCells,
        样式JSON潜在节省: formatBytes(
          sheet.cells.potentialRepeatedStyleBytes,
        ),
      })),
    )
  }
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2))
  if (!options) return

  const database = createMySqlDatabase(readDatabaseConfig())
  const storageConfig = readOptionalObjectStorageConfig()
  if (!storageConfig) {
    await database.close()
    throw new Error('对象存储未启用，无法读取协作文档快照。')
  }
  const objectStorage = createS3ObjectStorage(storageConfig)
  const persistence = createMySqlCollaborationPersistence(database, {
    snapshots: createObjectStorageCollaborationSnapshotStore(objectStorage),
  })

  try {
    const rows = selectDocuments(await database.queryRows<DocumentStorageRow>(
      `select
         d.id,
         d.collaboration_key,
         d.title,
         d.status,
         d.collaboration_sequence as sequence,
         coalesce((select count(*) from yjs_document_snapshots s where s.document_id = d.id), 0) as snapshot_count,
         coalesce((select sum(s.byte_size) from yjs_document_snapshots s where s.document_id = d.id), 0) as snapshot_bytes,
         coalesce((select s.byte_size from yjs_document_snapshots s where s.document_id = d.id order by s.revision_no desc limit 1), 0) as latest_snapshot_bytes,
         coalesce((select count(*) from yjs_document_updates u where u.document_id = d.id), 0) as update_count,
         coalesce((select sum(octet_length(u.\`update\`)) from yjs_document_updates u where u.document_id = d.id), 0) as update_bytes
       from documents d
       order by d.updated_at desc, d.id`,
    ), options)
    const results: DocumentDiagnosticResult[] = []

    for (const row of rows) {
      const loadStartedAt = performance.now()
      const update = await persistence.load(row.collaboration_key)
      const loadMilliseconds = roundMilliseconds(
        performance.now() - loadStartedAt,
      )
      const document = new Y.Doc()

      try {
        const applyStartedAt = performance.now()
        if (update) Y.applyUpdate(document, update)
        const applyMilliseconds = roundMilliseconds(
          performance.now() - applyStartedAt,
        )
        const analyzeStartedAt = performance.now()
        const metrics = analyzeCollaborationDocument(
          document,
          update?.byteLength ?? 0,
        )
        const analyzeMilliseconds = roundMilliseconds(
          performance.now() - analyzeStartedAt,
        )

        results.push({
          document: {
            id: row.id,
            collaborationKey: row.collaboration_key,
            title: row.title,
            status: row.status,
          },
          storage: toStorageMetrics(row),
          timings: {
            loadMilliseconds,
            applyMilliseconds,
            analyzeMilliseconds,
          },
          metrics,
        })
      } finally {
        document.destroy()
      }
    }

    if (options.json) {
      console.log(JSON.stringify(results, null, 2))
    } else {
      printResults(results)
    }
  } finally {
    await persistence.close()
    await objectStorage.close()
    await database.close()
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
