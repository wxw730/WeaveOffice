import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { OfficeConversionError, type OfficeConversionOperation } from '@weaveoffice/shared'
import { CONVERSION_CONTENT_TYPE, type ConversionConfig } from '@weaveoffice/office-conversion'

export type TaskStage = 'unpack' | 'validateInput' | 'archiveCheck' | 'import' | 'encode' | 'decode' | 'modelCheck'
  | 'export' | 'fetchImage' | 'pack' | 'outputCheck'
type Stage = 'authorization' | 'route' | 'admission' | 'protocol' | 'queue' | 'receive' | 'startChild' | TaskStage
export type TaskProgress = { stage: TaskStage; payloadBytes?: number; imageHttpStatus?: number; imageElapsedMs?: number }

function systemCode(error: unknown) {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' && /^(?:E|UND_ERR_)[A-Z0-9_]{2,48}$/.test(code) ? code : undefined
}

// Do not log raw exception text, paths, request URLs or a stack that may include file data.
export function errorDetails(error: unknown) {
  const type = error instanceof Error ? error.name : ''
  const errorType = /^[A-Za-z]{1,64}Error$|^Error$/.test(type) ? type : 'UnknownError'
  const locations = error instanceof Error ? error.stack?.split('\n').slice(1)
    .map(line => line.match(/^\s+at .*\/([\w.-]+\.[cm]?[jt]s:\d+:\d+)\)?$/)?.[1])
    .filter(Boolean).slice(0, 3) : undefined
  return { errorType, systemCode: systemCode(error) ?? systemCode(error instanceof Error ? error.cause : null), locations }
}

export type ChildMessage = TaskProgress | { data: Uint8Array } | {
  error: { code: string; message: string; statusCode: number }
  details: ReturnType<typeof errorDetails>
}

function logMessage(message: string, type: string) {
  if (!['OfficeConversionError', 'DocumentImportError', 'SpreadsheetImportError', 'DocumentExportError',
    'SpreadsheetExportError', 'CollaborativeDocumentDecodeError', 'CollaborativeWorkbookDecodeError'].includes(type)) {
    return '文件转换失败，请稍后重试。'
  }
  // Some importer and decoder messages interpolate a worksheet name or an untrusted schema version.
  return message.replace(/工作表“[\s\S]*”/g, '工作表[redacted]')
    .replace(/数据版本 [\s\S]*$/, '数据版本 [redacted]。').slice(0, 512)
}

export function createConversionTrace(req: IncomingMessage, operation: OfficeConversionOperation | null,
  config: ConversionConfig, capacity: { active: number; queued: number }) {
  const requestId = randomUUID()
  const started = performance.now()
  let current: Stage = 'authorization'
  let since = started
  const stageMs: Partial<Record<Stage, number>> = {}
  const child: {
    pid?: number; exitCode?: number | null; exitSignal?: NodeJS.Signals | null
    details?: ReturnType<typeof errorDetails>
  } = {}
  const requestBody: { binary: true; frameBytes?: number; payloadBytes?: number } = { binary: true }
  let imageFailure: Pick<TaskProgress, 'imageHttpStatus' | 'imageElapsedMs'> | undefined
  const summary = () => ({
    timestamp: new Date().toISOString(), requestId, method: req.method, operation,
    elapsedMs: Math.round(performance.now() - started),
  })
  function stage(next: Stage) {
    const now = performance.now()
    stageMs[current] = (stageMs[current] ?? 0) + Math.round(now - since)
    since = now
    current = next
  }
  return {
    requestId, child, requestBody, stage,
    progress(message: TaskProgress) {
      stage(message.stage)
      if (message.payloadBytes !== undefined) requestBody.payloadBytes = message.payloadBytes
      if (message.stage === 'fetchImage') {
        imageFailure = { imageHttpStatus: message.imageHttpStatus, imageElapsedMs: message.imageElapsedMs }
      }
    },
    completed(outputBytes: number) {
      console.log(JSON.stringify({ event: 'conversion_completed', ...summary(), statusCode: 200,
        inputBytes: requestBody.frameBytes, outputBytes }))
    },
    failed(error: unknown, classified: OfficeConversionError, canRespond: boolean, cancelReason?: string) {
      stage(current)
      const details = child.details ?? errorDetails(error)
      const code = /^[A-Z][A-Z0-9_]{1,95}$/.test(classified.code) ? classified.code : 'CONVERSION_FAILED'
      const message = logMessage(classified.message, code === 'CONVERSION_FAILED' ? classified.name : details.errorType)
      console.warn(JSON.stringify({
        event: 'conversion_failed', ...summary(), statusCode: classified.statusCode, code, failedStage: current, stageMs,
        cancelReason, authorizationPresent: Boolean(req.headers.authorization),
        protocolMatched: req.headers['content-type'] === CONVERSION_CONTENT_TYPE,
        requestContentLength: req.headers['content-length'] === undefined ? null : Number(req.headers['content-length']),
        requestBody, canRespond, responseBody: canRespond ? { error: { code, message } } : null,
        errorMessage: message, ...details, ...imageFailure,
        childPid: child.pid, childExitCode: child.exitCode, childExitSignal: child.exitSignal,
        capacityAtArrival: capacity, maxConcurrentTasks: config.maxConcurrentTasks, maxQueuedTasks: config.maxQueuedTasks,
        taskTimeoutMs: config.taskTimeoutMs, childHeapMb: config.childHeapMb, maxOutputBytes: config.maxOutputBytes,
        limits: classified.statusCode === 413 ? config.limits : undefined,
      }))
    },
  }
}
