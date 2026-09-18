const DOCUMENT_FILE_SOURCE_PROTOCOL = 'weaveoffice-file:'
const FILE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
const DOCUMENT_FILE_SOURCE_PATTERN =
  /^weaveoffice-file:\/\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/image\.([a-z0-9]+)$/iu

export interface DocumentFileSource {
  fileId: string
  extension: string
}

function normalizeExtension(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9]/gu, '')
  return normalized || 'png'
}

/**
 * Creates the stable image reference stored in collaborative document data.
 * It deliberately contains neither an API origin nor a share token.
 */
export function createDocumentFileSource(
  fileId: string,
  extension: string,
): string {
  if (!FILE_ID_PATTERN.test(fileId)) {
    throw new Error('Document file source requires a UUID file id.')
  }

  return `${DOCUMENT_FILE_SOURCE_PROTOCOL}//${fileId}/image.${normalizeExtension(extension)}`
}

export function parseDocumentFileSource(
  source: string,
): DocumentFileSource | undefined {
  const match = DOCUMENT_FILE_SOURCE_PATTERN.exec(source)
  if (!match?.[1] || !match[2]) return undefined

  return {
    fileId: match[1].toLowerCase(),
    extension: match[2].toLowerCase(),
  }
}
