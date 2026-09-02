export const DOCX_FILE_EXTENSION = '.docx'
export const DOCX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
export const MAX_DOCX_FILE_SIZE_BYTES = 20 * 1024 * 1024

export interface DocumentImportStats {
  paragraphCount: number
  tableCount: number
  imageCount: number
  characterCount: number
}
