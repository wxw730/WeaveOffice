import type { DetailEditorPreparationTiming } from '../../../lib/detail-editor-preparation-timing.js'

export type SpreadsheetInitializationMilestone =
  | 'document-access-ready'
  | 'collaboration-connected'
  | 'collaboration-synced'
  | 'workbook-materialized'
  | 'editor-ready'
  | 'first-render'

export interface SpreadsheetEditorResourceTiming {
  decodedBodyBytes: number
  durationMs: number
  encodedBodyBytes: number
  name: string
  transferBytes: number
}

export interface SpreadsheetInitializationPerformanceSnapshot {
  documentId: string
  editorResource?: SpreadsheetEditorResourceTiming
  finishedAt: string
  phases: {
    collaborationConnectionMs: number
    documentAccessMs: number
    editorResourcesMs: number
    editorPreparationMs: number
    editorInitializationMs: number
    firstRenderMs: number
    initialSyncMs: number
    totalMs: number
    workbookMaterializationMs: number
  }
  version: 2
}

export interface SpreadsheetInitializationPerformanceRecorder {
  complete(): SpreadsheetInitializationPerformanceSnapshot
  mark(milestone: SpreadsheetInitializationMilestone): void
}

interface CreateRecorderOptions {
  documentId: string
  preparation?: DetailEditorPreparationTiming
  getEditorResourceTiming?: () => SpreadsheetEditorResourceTiming | undefined
  now?: () => number
  onComplete?(snapshot: SpreadsheetInitializationPerformanceSnapshot): void
  toISOString?: () => string
}

const PERFORMANCE_HISTORY_LIMIT = 20

function roundMilliseconds(value: number): number {
  return Math.round(Math.max(0, value) * 100) / 100
}

function readResourceSize(
  entry: PerformanceResourceTiming,
  property: 'decodedBodySize' | 'encodedBodySize' | 'transferSize',
): number {
  const value = entry[property]
  return Number.isFinite(value) ? value : 0
}

export function getSpreadsheetEditorResourceTiming():
  | SpreadsheetEditorResourceTiming
  | undefined {
  if (typeof performance === 'undefined') {
    return undefined
  }

  const entry = performance
    .getEntriesByType('resource')
    .filter(
      (candidate): candidate is PerformanceResourceTiming =>
        candidate.entryType === 'resource' &&
        'transferSize' in candidate &&
        'initiatorType' in candidate &&
        candidate.initiatorType === 'script' &&
        /\/StandaloneSpreadsheet(?:-|\.|\/)/.test(candidate.name),
    )
    .at(-1)

  if (!entry) {
    return undefined
  }

  let name = entry.name
  try {
    name = new URL(entry.name).pathname.split('/').at(-1) ?? entry.name
  } catch {
    // Keep the browser-provided name when it is not an absolute URL.
  }

  return {
    decodedBodyBytes: readResourceSize(entry, 'decodedBodySize'),
    durationMs: roundMilliseconds(entry.duration),
    encodedBodyBytes: readResourceSize(entry, 'encodedBodySize'),
    name,
    transferBytes: readResourceSize(entry, 'transferSize'),
  }
}

export function createSpreadsheetInitializationPerformanceRecorder(
  options: CreateRecorderOptions,
): SpreadsheetInitializationPerformanceRecorder {
  const now = options.now ?? (() => performance.now())
  const startedAt = options.preparation?.startedAt ?? now()
  const milestones = new Map<SpreadsheetInitializationMilestone, number>()
  if (options.preparation) {
    milestones.set('document-access-ready', startedAt + options.preparation.documentAccessMs)
  }
  let completedSnapshot: SpreadsheetInitializationPerformanceSnapshot | null =
    null

  const mark = (milestone: SpreadsheetInitializationMilestone): void => {
    if (completedSnapshot || milestones.has(milestone)) {
      return
    }

    const markedAt = now()

    if (
      milestone === 'collaboration-synced' &&
      !milestones.has('collaboration-connected')
    ) {
      milestones.set('collaboration-connected', markedAt)
    }

    milestones.set(milestone, markedAt)
  }

  const readMilestone = (
    milestone: SpreadsheetInitializationMilestone,
  ): number => {
    const value = milestones.get(milestone)
    if (value === undefined) {
      throw new Error(`Missing spreadsheet initialization milestone: ${milestone}`)
    }
    return value
  }

  return {
    mark,
    complete() {
      if (completedSnapshot) {
        return completedSnapshot
      }

      mark('first-render')
      const accessReadyAt = readMilestone('document-access-ready')
      const preparationReadyAt = options.preparation
        ? startedAt + options.preparation.totalMs : accessReadyAt
      const connectedAt = readMilestone('collaboration-connected')
      const syncedAt = readMilestone('collaboration-synced')
      const workbookMaterializedAt = readMilestone('workbook-materialized')
      const editorReadyAt = readMilestone('editor-ready')
      const firstRenderAt = readMilestone('first-render')

      completedSnapshot = {
        documentId: options.documentId,
        editorResource:
          options.getEditorResourceTiming?.() ??
          getSpreadsheetEditorResourceTiming(),
        finishedAt:
          options.toISOString?.() ?? new Date().toISOString(),
        phases: {
          collaborationConnectionMs: roundMilliseconds(
            connectedAt - preparationReadyAt,
          ),
          documentAccessMs: roundMilliseconds(accessReadyAt - startedAt),
          editorResourcesMs: roundMilliseconds(options.preparation?.editorResourcesMs ?? 0),
          editorPreparationMs: roundMilliseconds(preparationReadyAt - startedAt),
          editorInitializationMs: roundMilliseconds(
            editorReadyAt - workbookMaterializedAt,
          ),
          firstRenderMs: roundMilliseconds(firstRenderAt - editorReadyAt),
          initialSyncMs: roundMilliseconds(syncedAt - connectedAt),
          totalMs: roundMilliseconds(firstRenderAt - startedAt),
          workbookMaterializationMs: roundMilliseconds(
            workbookMaterializedAt - syncedAt,
          ),
        },
        version: 2,
      }
      options.onComplete?.(completedSnapshot)
      return completedSnapshot
    },
  }
}

export function publishSpreadsheetInitializationPerformance(
  snapshot: SpreadsheetInitializationPerformanceSnapshot,
): void {
  if (typeof window === 'undefined') {
    return
  }

  const diagnosticsWindow = window as typeof window & {
    __WEAVEOFFICE_DIAGNOSTICS__?: {
      spreadsheetInitializations: SpreadsheetInitializationPerformanceSnapshot[]
    }
  }
  const diagnostics = diagnosticsWindow.__WEAVEOFFICE_DIAGNOSTICS__ ?? {
    spreadsheetInitializations: [],
  }
  diagnostics.spreadsheetInitializations.push(snapshot)
  diagnostics.spreadsheetInitializations.splice(
    0,
    Math.max(
      0,
      diagnostics.spreadsheetInitializations.length - PERFORMANCE_HISTORY_LIMIT,
    ),
  )
  diagnosticsWindow.__WEAVEOFFICE_DIAGNOSTICS__ = diagnostics
  window.dispatchEvent(
    new CustomEvent('weaveoffice:spreadsheet-initialized', {
      detail: snapshot,
    }),
  )
  console.info('[CebOffice] 表格初始化性能', snapshot)
}
