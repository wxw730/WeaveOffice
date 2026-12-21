import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { login, logout, requestJson } from './http.mjs'
import { mapLimit } from './config.mjs'
import { documentLoadConfig, validateFullFlowUsers } from './full-flow-config.mjs'

const workerFile = fileURLToPath(new URL('./full-flow-worker.mjs', import.meta.url))
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
const roomKey = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/u
const stopped = signal => { if (signal?.aborted) throw new Error('用户已停止全流程测试。') }

async function saveReport(directory, report) {
  const temporary = path.join(directory, 'report.json.tmp')
  await writeFile(temporary, JSON.stringify(report, null, 2), { mode: 0o600 })
  await rename(temporary, path.join(directory, 'report.json'))
}

async function closeGrants(config, grants, report, log) {
  if (!grants.length) return
  const deadline = Date.now() + 30000
  await mapLimit(grants.splice(0), config.load.setupConcurrency, async identity => {
    try {
      if (Date.now() >= deadline) throw new Error('Session 清理预算用尽。')
      await logout(config.load, identity)
    } catch { report.setupLogoutFailures++ }
  })
  if (report.setupLogoutFailures) log(`${report.setupLogoutFailures} 个准备阶段 Session 未成功退出，将按服务端有效期过期。`)
}

function forwardLines(stream, prefix, log) {
  let pending = ''
  stream.setEncoding('utf8')
  stream.on('data', chunk => {
    pending += chunk
    let newline
    while ((newline = pending.indexOf('\n')) !== -1) {
      log(`${prefix} ${pending.slice(0, newline).replace(/\r$/u, '')}`)
      pending = pending.slice(newline + 1)
    }
    if (pending.length > 65536) { log(`${prefix} ${pending.slice(0, 65536)} [日志截断]`); pending = '' }
  })
  stream.on('end', () => { if (pending) log(`${prefix} ${pending}`) })
}

export function summarizeDocument(detail) {
  const stage = detail?.stages?.[0], measured = stage?.measurement, counts = measured?.counts
  const allSentObserved = !!counts && counts.sent > 0 && counts.sent === counts.observed && counts.timedOut === 0
  return {
    status: detail?.status ?? 'missing-report', stageStatus: stage?.status ?? null,
    allSentUpdatesObservedWithinTimeout: allSentObserved,
    finalStateConsistent: stage?.allClientsConsistent === true && stage?.freshClientConsistent === true,
    saveCheckpointOk: stage?.saveCheckpoint?.ok === true,
    performancePassed: stage?.clientCriteriaPassed === true && allSentObserved,
    counts: counts ?? null, propagationMs: measured?.propagationMs ?? null,
    heartbeat: stage?.heartbeat ?? null,
    generator: measured?.generator ?? null, logoutFailures: detail?.logoutFailures ?? null,
    error: stage?.error ?? detail?.error ?? null,
  }
}

async function runWorkers(jobs, signal, log) {
  const children = new Set(), completions = []
  let timer
  const stop = () => {
    for (const child of children) child.kill('SIGTERM')
    timer ??= setTimeout(() => {
      for (const child of children) { child.forced = true; child.kill('SIGKILL') }
    }, 40000)
    timer.unref()
  }
  signal?.addEventListener('abort', stop, { once: true })
  try {
    for (const job of jobs) {
      if (signal?.aborted) { job.phase = 'not-started'; continue }
      const child = spawn(process.execPath, [workerFile, job.configFile, job.collaborationKey], {
        stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      })
      children.add(child)
      job.phase = 'running'; job.pid = child.pid ?? null
      forwardLines(child.stdout, `[文档 ${job.index}]`, log)
      forwardLines(child.stderr, `[文档 ${job.index}]`, log)
      let startError
      child.once('error', error => { startError = error.code || 'SPAWN_FAILED' })
      completions.push(new Promise(resolve => {
        child.once('close', async (code, terminationSignal) => {
          children.delete(child)
          job.exitCode = code; job.terminationSignal = terminationSignal; job.forcedTermination = child.forced === true
          job.phase = startError ? 'start-failed' : 'finished'
          if (startError) job.error = `压测子进程启动失败：${startError}`
          try {
            const detail = JSON.parse(await readFile(job.reportFile, 'utf8'))
            job.result = summarizeDocument(detail)
          } catch {
            job.error ||= '子进程未生成有效报告；查看该进程日志。'
          }
          resolve()
        })
      }))
    }
    if (signal?.aborted) stop()
    await Promise.all(completions)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
  }
}

/** Only mutates documents returned by this invocation's successful XLSX imports. */
export async function executeFullFlow(config, { run = false, confirmOrigin, signal, log = console.log } = {}) {
  if (run && confirmOrigin !== config.origin) throw new Error(`创建、授权和写入必须显式传入 --confirm-origin=${config.origin}`)
  const users = await validateFullFlowUsers(config)
  if (!run) {
    log(`本地配置通过：将新建 ${config.documents} 份空表，每份 ${config.clients} 人，总编辑连接 ${config.documents * config.clients}。`)
    log(`同一份工号列表；${config.load.sheetName}!${config.load.range}；正式测试每人每 ${config.load.intervalMs}ms 修改一次，持续 ${config.load.durationSeconds} 秒。`)
    log('本次仅检查本地配置和工号文件；没有发起登录、创建、授权或写入，不证明内网服务连通或用户有效。')
    return { status: 'checked', mode: 'local-check-only' }
  }
  stopped(signal)
  const runId = `${new Date().toISOString().replace(/[:.]/gu, '-')}-${randomUUID().slice(0, 8)}`
  const directory = path.join(config.load.resultsDirectory, runId)
  await mkdir(config.load.resultsDirectory, { recursive: true })
  await mkdir(directory)
  const report = { version: 1, runId, mode: 'full-flow', status: 'preparing', origin: config.origin,
    documentCount: config.documents, clientsPerDocument: config.clients, totalEditorConnections: config.documents * config.clients,
    sheetName: config.load.sheetName, range: config.load.range, durationSeconds: config.load.durationSeconds,
    intervalMs: config.load.intervalMs, editHoldMs: config.load.editHoldMs, setupLogoutFailures: 0,
    documentsRetained: true, jobs: [],
    scope: '新建空表、授权同一批用户、每文档独立 Node 进程压测；并发启动但不保证严格同步起跑。不运行浏览器，不验证重启冷恢复。' }
  const grants = []
  try {
    await saveReport(directory, report)
    log(`全流程结果目录：${directory}`)
    log(`先校验 ${users.length} 个测试工号，默认第一人创建文档；不注册或修改用户表。`)
    const identities = await mapLimit(users, config.load.setupConcurrency, async (userId, index) => {
      stopped(signal)
      try {
        const identity = await login(config.load, userId, signal)
        grants.push(identity)
        if (identity.secureCookie && !config.origin.startsWith('https:')) throw new Error('HTTP 地址下发了 Secure Cookie，请改用 HTTPS 或校正服务端配置。')
        return identity
      } catch (error) { throw new Error(`第 ${index + 1} 个测试工号登录校验失败：${error.message}`) }
    })
    const ownerId = config.ownerUserId ?? users[0]
    let owner = identities.find(identity => identity.userId === ownerId)
    if (!owner) {
      stopped(signal)
      owner = await login(config.load, ownerId, signal)
      grants.push(owner)
      if (owner.secureCookie && !config.origin.startsWith('https:')) throw new Error('HTTP 地址下发了 Secure Cookie，请改用 HTTPS 或校正服务端配置。')
    }
    const members = users.filter(userId => userId !== ownerId).map(userId => ({ userId, role: 'editor' }))
    const keys = new Set(), ids = new Set()
    for (let index = 1; index <= config.documents; index++) {
      stopped(signal)
      const name = `document-${String(index).padStart(2, '0')}`
      const title = `${config.titlePrefix}-${runId}-${String(index).padStart(2, '0')}`
      const jobDirectory = path.join(directory, name)
      const job = { index, title, phase: 'creating', creationOutcome: 'unknown',
        configFile: path.join(jobDirectory, 'config.json'), reportFile: path.join(jobDirectory, 'worker-report.json') }
      report.jobs.push(job)
      // Persist the unique title BEFORE the non-idempotent request. If the
      // response is lost, never retry blindly; the owner can locate this title.
      await mkdir(jobDirectory)
      await saveReport(directory, report)
      log(`[文档 ${index}] 创建新的空 Excel，${config.load.sheetName}!${config.load.range}。`)
      const imported = await requestJson(`${config.origin}/api/v1/imports/xlsx?fileName=${encodeURIComponent(`${title}.xlsx`)}`, {
        method: 'POST', binaryBody: config.workbook,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        cookie: owner.cookie, timeoutMs: config.load.requestTimeoutMs, signal,
      })
      const document = imported.json?.document
      if (!document || typeof document.id !== 'string' || typeof document.collaborationKey !== 'string' ||
          !uuid.test(document.id) || !roomKey.test(document.collaborationKey) || document.type !== 'spreadsheet' ||
          document.status !== 'active' || document.role !== 'owner' || ids.has(document.id) || keys.has(document.collaborationKey.toLowerCase())) {
        throw new Error(`文档 ${index} 创建响应无效或返回重复目标；已停止，不向未知文档授权或写入。`)
      }
      job.documentId = document.id; job.collaborationKey = document.collaborationKey
      job.documentUrl = `${config.origin}/collaborative-sheet/${document.collaborationKey}`
      job.creationOutcome = 'created'; job.phase = 'authorizing'
      ids.add(document.id); keys.add(document.collaborationKey.toLowerCase())
      await saveReport(directory, report)
      if (imported.json?.import?.populatedCellCount !== 0 || imported.json?.import?.warningCount !== 0 || imported.json?.import?.sheetCount !== 1) {
        throw new Error(`文档 ${index} 未确认是无警告的单工作表空文档；保留文档，不启动写入。`)
      }
      stopped(signal)
      if (members.length) {
        const response = await requestJson(`${config.origin}/api/v1/documents/members/batch`, {
          method: 'POST', body: { documentId: document.id, members }, cookie: owner.cookie,
          timeoutMs: Math.max(config.load.requestTimeoutMs, 30000), signal,
        })
        const granted = response.json?.members, wanted = new Set(members.map(member => member.userId))
        if (!Array.isArray(granted) || granted.length !== members.length || new Set(granted.map(member => member.userId)).size !== wanted.size ||
            granted.some(member => !wanted.has(member.userId) || member.role !== 'editor')) {
          throw new Error(`文档 ${index} 授权响应不完整；停止，不启动压测。`)
        }
      }
      job.authorizedEditors = members.length; job.ownerIncludedInClients = users.includes(ownerId)
      job.phase = 'prepared'
      await writeFile(job.configFile, JSON.stringify(documentLoadConfig(config, job.documentUrl, jobDirectory), null, 2), { flag: 'wx', mode: 0o600 })
      await saveReport(directory, report)
      log(`[文档 ${index}] 创建并授权完成：${job.documentUrl}`)
    }
    await closeGrants(config, grants, report, log)
    stopped(signal)
    report.status = 'running'
    await saveReport(directory, report)
    log(`并发启动 ${report.jobs.length} 个独立压测进程；准备过程不计入单文档编辑延迟。`)
    await runWorkers(report.jobs, signal, log)
    report.allDocumentsCompleted = report.jobs.every(job => job.phase === 'finished' && job.result?.stageStatus === 'completed')
    report.allFinalStatesConsistent = report.jobs.every(job => job.result?.finalStateConsistent === true)
    report.allSentUpdatesObservedWithinTimeout = report.jobs.every(job => job.result?.allSentUpdatesObservedWithinTimeout === true)
    report.allSaveCheckpointsOk = report.jobs.every(job => job.result?.saveCheckpointOk === true)
    report.clientCriteriaPassed = report.jobs.every(job => job.exitCode === 0 && job.result?.performancePassed === true)
    report.status = signal?.aborted ? 'stopped' : !report.allDocumentsCompleted ? 'failed' :
      report.clientCriteriaPassed && report.allFinalStatesConsistent && report.allSaveCheckpointsOk ? 'completed' : 'criteria-not-met'
  } catch (error) {
    report.status = signal?.aborted ? 'stopped' : 'failed'
    report.error = error.message
    log(`全流程停止：${error.message}`)
  } finally {
    await closeGrants(config, grants, report, log)
    report.finishedAt = new Date().toISOString()
    report.resultsDirectory = directory
    await saveReport(directory, report)
    log(`全流程报告：${path.join(directory, 'report.json')}`)
    log('本次创建的测试文档和权限保留，不自动删除；创建结果未知时请按报告中的唯一标题到列表核对，勿盲目重试。')
  }
  return report
}
