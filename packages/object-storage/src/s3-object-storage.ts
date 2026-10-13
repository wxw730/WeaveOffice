import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { Readable } from 'node:stream'

import {
  DEFAULT_OBJECT_STORAGE_CONNECTION_TIMEOUT_MS,
  DEFAULT_OBJECT_STORAGE_REQUEST_TIMEOUT_MS,
  type ObjectStorageConfig,
} from './config.js'
import {
  assertSafeObjectKey,
  type ObjectStorage,
  type StoredObjectMetadata,
} from './object-storage.js'

interface AwsErrorMetadata {
  httpStatusCode?: number
}

interface AwsErrorLike {
  $metadata?: AwsErrorMetadata
  name?: string
}

function isNotFoundError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as AwsErrorLike
  return (
    candidate.$metadata?.httpStatusCode === 404 ||
    candidate.name === 'NotFound' ||
    candidate.name === 'NoSuchKey'
  )
}

function normalizeEtag(etag: string | undefined): string | null {
  if (!etag) return null
  return etag.replace(/^"|"$/gu, '')
}

function toMetadata(input: {
  ContentLength?: number
  ContentType?: string
  ETag?: string
  LastModified?: Date
  Metadata?: Record<string, string>
}): StoredObjectMetadata {
  return {
    contentLength: input.ContentLength ?? 0,
    contentType: input.ContentType ?? null,
    etag: normalizeEtag(input.ETag),
    lastModified: input.LastModified ?? null,
    metadata: input.Metadata ?? {},
  }
}

export function createS3ObjectStorage(
  config: ObjectStorageConfig,
): ObjectStorage {
  const client = new S3Client({
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    endpoint: config.endpoint,
    forcePathStyle: config.forcePathStyle,
    region: config.region,
    // SDK transport limits are per attempt, not a FileService total deadline.
    // Explicitly reject on request timeout; this SDK otherwise only logs a warning.
    requestHandler: {
      connectionTimeout: config.connectionTimeoutMs ?? DEFAULT_OBJECT_STORAGE_CONNECTION_TIMEOUT_MS,
      requestTimeout: config.requestTimeoutMs ?? DEFAULT_OBJECT_STORAGE_REQUEST_TIMEOUT_MS,
      throwOnRequestTimeout: true,
    },
  })

  return {
    async check() {
      await client.send(new HeadBucketCommand({ Bucket: config.bucket }))
    },

    async close() {
      client.destroy()
    },

    async deleteObject(key, options) {
      assertSafeObjectKey(key)
      await client.send(
        new DeleteObjectCommand({ Bucket: config.bucket, Key: key }),
        { abortSignal: options?.signal },
      )
    },

    async getObject(key, options) {
      assertSafeObjectKey(key)
      const response = await client.send(
        new GetObjectCommand({ Bucket: config.bucket, Key: key }),
        { abortSignal: options?.signal },
      )

      if (!response.Body) {
        throw new Error(`Object ${key} has no response body.`)
      }

      const body = response.Body
      // SDK send may finish at response headers. Keep cancellation active
      // through the entire body read, not only the initial HTTP request.
      if (options?.signal?.aborted) {
        if (body instanceof Readable) body.destroy()
        options.signal.throwIfAborted()
      }
      const abortBody = (): void => {
        if (body instanceof Readable) body.destroy(options?.signal?.reason instanceof Error ? options.signal.reason : new Error('Object storage body read aborted.'))
      }
      options?.signal?.addEventListener('abort', abortBody, { once: true })
      try {
        const bytes = new Uint8Array(await body.transformToByteArray())
        options?.signal?.throwIfAborted()
        return { ...toMetadata(response), body: bytes }
      } finally {
        options?.signal?.removeEventListener('abort', abortBody)
      }
    },

    async headObject(key) {
      assertSafeObjectKey(key)

      try {
        const response = await client.send(
          new HeadObjectCommand({ Bucket: config.bucket, Key: key }),
        )
        return toMetadata(response)
      } catch (error) {
        if (isNotFoundError(error)) return null
        throw error
      }
    },

    async putObject(input, options) {
      assertSafeObjectKey(input.key)
      const response = await client.send(
        new PutObjectCommand({
          Body: input.body,
          Bucket: config.bucket,
          ContentLength: input.body.byteLength,
          ContentType: input.contentType,
          Key: input.key,
          Metadata: input.metadata ? { ...input.metadata } : undefined,
        }),
        { abortSignal: options?.signal },
      )

      return { etag: normalizeEtag(response.ETag) }
    },
  }
}
