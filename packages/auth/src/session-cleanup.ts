import type { DatabaseExecutor } from '@weaveoffice/database'

/** One indexed, bounded batch. Never scan/delete all sessions in one request. */
export async function deleteExpiredSessions(database: DatabaseExecutor, batchSize = 500): Promise<number> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 5000) {
    throw new TypeError('Session cleanup batchSize must be between 1 and 5000.')
  }
  const result = await database.execute(
    `delete from sessions where expires_at <= utc_timestamp(3) order by expires_at limit ${batchSize}`,
  )
  return result.affectedRows
}

export function startSessionCleanup(options: {
  intervalMs: number
  runBatch: () => Promise<number>
  onError: (error: unknown) => void
}): { stop(): Promise<void> } {
  if (!Number.isSafeInteger(options.intervalMs) || options.intervalMs < 1 || options.intervalMs > 2_147_483_647) {
    throw new TypeError('Session cleanup intervalMs is out of range.')
  }
  let pending: Promise<void> | undefined
  const timer = setInterval(() => {
    if (pending) return
    pending = Promise.resolve().then(options.runBatch).then(() => undefined, options.onError).finally(() => { pending = undefined })
  }, options.intervalMs)
  timer.unref()
  return { async stop() { clearInterval(timer); await pending } }
}
