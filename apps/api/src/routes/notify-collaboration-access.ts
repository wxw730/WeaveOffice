import type { CollaborationAccessRefresh } from '@weaveoffice/shared'
import type { CollaborationAccessRefresher } from '../collaboration-admin-client.js'
import type { ApiReply, ApiServer } from './api-server.js'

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
