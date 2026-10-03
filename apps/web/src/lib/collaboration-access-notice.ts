import { ElMessage } from 'element-plus'
import 'element-plus/es/components/message/style/css'

const NOTICE_KEY = 'ceboffice-collaboration-access-changed'

export function reloadForCollaborationAccessChange(): void {
  try { sessionStorage.setItem(NOTICE_KEY, '1') } catch { /* Storage may be disabled. */ }
  // Use a fresh model; never replay optimistic edits made under the old grant.
  window.location.reload()
}

export function showCollaborationAccessChangeNotice(): void {
  try {
    if (sessionStorage.getItem(NOTICE_KEY) !== '1') return
    sessionStorage.removeItem(NOTICE_KEY)
  } catch { return }
  ElMessage.warning({
    message: '文档权限或登录状态已变化，已重新校验访问权限。',
    duration: 6_000, showClose: true,
  })
}
