import type { CollaborationAccessRefresh } from '@weaveoffice/shared'
import type { CollaborationAccessRefresher } from '../collaboration-admin-client.js'
import type { ApiReply, ApiServer } from './api-server.js'

// Keep the Collaboration control endpoint's existing 100-user limit unchanged.
export const MEMBER_ACCESS_REFRESH_CHUNK_SIZE = 100
export const MEMBER_ACCESS_REFRESH_TIMEOUT_MS = 20_000

/** One SQL commit, followed by ordered and bounded control requests. */
export async function notifyDocumentMemberBatchAccess(
  server: ApiServer,
  reply: ApiReply,
  refresher: CollaborationAccessRefresher | undefined,
  documentId: string,
  userIds: readonly string[],
  signal: AbortSignal = AbortSignal.timeout(MEMBER_ACCESS_REFRESH_TIMEOUT_MS),
): Promise<boolean> {
  if (!refresher) return true
  let failed = false
  for (let start = 0; start < userIds.length; start += MEMBER_ACCESS_REFRESH_CHUNK_SIZE) {
    if (signal.aborted) { failed = true; break }
    try {
      await refresher.refresh({
        documentId,
        userIds: userIds.slice(start, start + MEMBER_ACCESS_REFRESH_CHUNK_SIZE),
      }, signal)
    } catch {
      // Try remaining groups within the deadline, rather than leaving every
      // later group stale after one failed request. Retry sends all groups again.
      failed = true
    }
  }
  if (!failed) return true
  server.log.error(null, 'Batch permission change committed, but some collaboration access refreshes failed.')
  reply.code(503).send({ error: {
    code: 'COLLABORATION_ACCESS_REFRESH_FAILED',
    message: '本批成员权限操作已经保存，但部分协作连接权限更新未完成。可使用同一请求重试，请根据返回结果确认当前成员权限。',
  } })
  return false
}

/** Run only AFTER the domain transaction succeeds. Never imply it was rolled back. */
export async function notifyCollaborationAccess(
  server: ApiServer,
  reply: ApiReply,
  refresher: CollaborationAccessRefresher | undefined,
  event: CollaborationAccessRefresh,
): Promise<boolean> {
  // Optional only for standalone/in-memory tests; the production entry wires it.
  if (!refresher) return true
  try {
    await refresher.refresh(event)
    return true
  } catch {
    server.log.error(null, 'Permission change committed, but collaboration access refresh failed.')
    reply.code(503).send({ error: {
      code: 'COLLABORATION_ACCESS_REFRESH_FAILED',
      message: '权限或退出操作已经保存，但协作连接权限更新未完成。请刷新列表确认，勿重复操作，并联系管理员检查协作服务连接。',
    } })
    return false
  }
}
