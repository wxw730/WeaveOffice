import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'

import type { ObjectStorageConfig } from './config.js'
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
  })

  return {
    async check() {
      await client.send(new HeadBucketCommand({ Bucket: config.bucket }))
    },

    async close() {
      client.destroy()
    },

    async deleteObject(key) {
      assertSafeObjectKey(key)
      await client.send(
        new DeleteObjectCommand({ Bucket: config.bucket, Key: key }),
      )
    },

    async getObject(key) {
      assertSafeObjectKey(key)
      const response = await client.send(
        new GetObjectCommand({ Bucket: config.bucket, Key: key }),
      )

      if (!response.Body) {
        throw new Error(`Object ${key} has no response body.`)
      }

      return {
        ...toMetadata(response),
        body: new Uint8Array(await response.Body.transformToByteArray()),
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

    async putObject(input) {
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
      )

      return { etag: normalizeEtag(response.ETag) }
    },
  }
}
