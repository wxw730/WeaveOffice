export const UPLOADED_FILE_PURPOSES = [
  'import',
  'image',
  'attachment',
  'export',
  'archive',
  'thumbnail',
] as const

export type UploadedFilePurpose = (typeof UPLOADED_FILE_PURPOSES)[number]
export type UploadedFileStatus = 'pending' | 'ready' | 'deleted'

export interface UploadedFile {
  bucket: string
  byteSize: number
  contentType: string
  createdAt: Date
  deletedAt: Date | null
  documentId: string | null
  etag: string | null
  id: string
  objectKey: string
  originalName: string
  ownerId: string
  purpose: UploadedFilePurpose
  sha256: string
  status: UploadedFileStatus
  updatedAt: Date
}

export interface ReserveUploadedFileInput {
  bucket: string
  byteSize: number
  contentType: string
  documentId?: string | null
  id?: string
  objectKey: string
  originalName: string
  ownerId: string
  purpose: UploadedFilePurpose
  sha256: string
}

export interface UploadedFileMetadataService {
  findById(id: string): Promise<UploadedFile | null>
  /** Ready, nondeleted file belonging to an active document, resolved in one query. */
  findByDocumentKey(id: string, collaborationKey: string): Promise<UploadedFile | null>
  listCleanupCandidates(before: Date, limit: number): Promise<UploadedFile[]>
  markDeleted(id: string): Promise<void>
  markReady(
    id: string,
    etag?: string | null,
    expectedDocumentId?: string,
  ): Promise<UploadedFile>
  reserve(input: ReserveUploadedFileInput): Promise<UploadedFile>
}
