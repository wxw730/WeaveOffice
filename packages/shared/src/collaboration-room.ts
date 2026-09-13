export const COLLABORATION_WEBSOCKET_PATH = '/collaboration'
export const DOCUMENT_VERSION_RESTORED_CLOSE_CODE = 4409
export const DOCUMENT_VERSION_RESTORED_CLOSE_REASON =
  'document-version-restored'

const DOCUMENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const ROOM_PREFIX = 'sheet:'

export function assertDocumentId(documentId: string): string {
  const normalizedDocumentId = documentId.trim()

  if (!DOCUMENT_ID_PATTERN.test(normalizedDocumentId)) {
    throw new TypeError(
      'documentId 只能包含字母、数字、下划线或连字符，且长度必须为 1 到 128。',
    )
  }

  return normalizedDocumentId
}

export function createCollaborationRoomName(documentId: string): string {
  return `${ROOM_PREFIX}${assertDocumentId(documentId)}`
}

export function parseCollaborationRoomName(roomName: string): string | null {
  if (!roomName.startsWith(ROOM_PREFIX)) {
    return null
  }

  try {
    return assertDocumentId(roomName.slice(ROOM_PREFIX.length))
  } catch {
    return null
  }
}
