export interface StoredObjectMetadata {
  contentLength: number
  contentType: string | null
  etag: string | null
  lastModified: Date | null
  metadata: Readonly<Record<string, string>>
}

export interface StoredObject extends StoredObjectMetadata {
  body: Uint8Array
}

export interface PutObjectInput {
  body: Uint8Array
  contentType: string
  key: string
  metadata?: Readonly<Record<string, string>>
}

export interface PutObjectResult {
  etag: string | null
}

export interface ObjectStorageRequestOptions {
  /** Implementations must abort network I/O and body consumption on cancellation. */
  signal?: AbortSignal
}

export interface ObjectStorage {
  check(): Promise<void>
  close(): Promise<void>
  deleteObject(key: string, options?: ObjectStorageRequestOptions): Promise<void>
  getObject(key: string, options?: ObjectStorageRequestOptions): Promise<StoredObject>
  headObject(key: string): Promise<StoredObjectMetadata | null>
  putObject(input: PutObjectInput, options?: ObjectStorageRequestOptions): Promise<PutObjectResult>
}

export function assertSafeObjectKey(key: string): void {
  if (
    key.length < 1 ||
    new TextEncoder().encode(key).byteLength > 1_024 ||
    key.startsWith('/') ||
    key.endsWith('/') ||
    key.includes('\\') ||
    key.split('/').some((segment) => segment === '' || segment === '..')
  ) {
    throw new TypeError(
      'Object key must be a relative, non-empty path of at most 1024 UTF-8 bytes.',
    )
  }
}
