import {
  IImageIoService,
  IURLImageService,
  ImageSourceType,
  ImageUploadStatusType,
  type DependencyOverride,
  type IDisposable,
  type IImageIoService as IImageIoServiceContract,
  type IImageIoServiceParam,
  type IURLImageService as IURLImageServiceContract,
} from '@univerjs/core'
import {
  createDocumentFileSource,
  parseDocumentFileSource,
} from '@weaveoffice/shared'
import { Subject, type Observable } from 'rxjs'

import { ApiError, readApiError, requestApi } from '../../lib/api-client'
import { createUuidV4 } from '../../lib/random-uuid.js'

export const DOCUMENT_IMAGE_MAX_BYTES = 10 * 1024 * 1024

const DOCUMENT_IMAGE_CONTENT_TYPES = new Set([
  'image/bmp',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
])

export interface DocumentImageStorageContext {
  collaborationKey: string
  shareToken?: string
}

interface UploadedDocumentImage {
  id: string
  originalName: string
  contentType: string
}

interface UploadedDocumentImageResponse {
  file: UploadedDocumentImage
}

function fileExtension(file: UploadedDocumentImage): string {
  const fromName = file.originalName.match(/\.([a-z0-9]+)$/iu)?.[1]
  if (fromName) return fromName

  const extensions: Readonly<Record<string, string>> = {
    'image/bmp': 'bmp',
    'image/gif': 'gif',
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
  }
  return extensions[file.contentType] ?? 'png'
}

function documentFilePath(
  context: DocumentImageStorageContext,
  fileId: string,
): string {
  const query = new URLSearchParams()
  if (context.shareToken) query.set('shareToken', context.shareToken)
  const suffix = query.size > 0 ? `?${query.toString()}` : ''
  return `/api/v1/documents/${encodeURIComponent(context.collaborationKey)}/files/${encodeURIComponent(fileId)}${suffix}`
}

async function uploadDocumentImage(
  context: DocumentImageStorageContext,
  file: File,
): Promise<UploadedDocumentImage> {
  const query = new URLSearchParams({
    fileName: file.name,
    purpose: 'image',
  })
  if (context.shareToken) query.set('shareToken', context.shareToken)

  const response = await requestApi(
    `/api/v1/documents/${encodeURIComponent(context.collaborationKey)}/files?${query.toString()}`,
    {
      method: 'POST',
      body: file,
      headers: { 'content-type': file.type },
    },
  )
  if (!response.ok) throw await readApiError(response)
  return ((await response.json()) as UploadedDocumentImageResponse).file
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Unable to read image file.'))
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('Unable to read image file.'))
    }
    reader.readAsDataURL(file)
  })
}

function uploadStatusFromError(error: unknown): ImageUploadStatusType {
  if (error instanceof ApiError) {
    if (error.code === 'FILE_TOO_LARGE') {
      return ImageUploadStatusType.ERROR_EXCEED_SIZE
    }
    if (error.code === 'FILE_CONTENT_TYPE_UNSUPPORTED') {
      return ImageUploadStatusType.ERROR_IMAGE_TYPE
    }
  }
  return ImageUploadStatusType.ERROR_IMAGE
}

/** Uploads editor images before Univer creates the drawing model. */
export class DocumentImageIoService implements IImageIoServiceContract {
  private readonly changes = new Subject<number>()
  private readonly imageSources = new Map<string, HTMLImageElement>()
  private readonly objectUrls = new Set<string>()
  private waitCount = 0

  readonly change$: Observable<number> = this.changes.asObservable()

  constructor(private readonly context: DocumentImageStorageContext) {}

  setWaitCount(count: number): void {
    this.waitCount = count
    this.changes.next(count)
  }

  getImage(imageId: string): Promise<string> {
    const reference = parseDocumentFileSource(imageId)
    return Promise.resolve(
      reference ? documentFilePath(this.context, reference.fileId) : imageId,
    )
  }

  async saveImage(imageFile: File): Promise<IImageIoServiceParam | null> {
    if (!DOCUMENT_IMAGE_CONTENT_TYPES.has(imageFile.type)) {
      this.finishWaiting()
      throw new Error(ImageUploadStatusType.ERROR_IMAGE_TYPE)
    }
    if (imageFile.size > DOCUMENT_IMAGE_MAX_BYTES) {
      this.finishWaiting()
      throw new Error(ImageUploadStatusType.ERROR_EXCEED_SIZE)
    }

    try {
      let uploaded: UploadedDocumentImage
      try {
        uploaded = await uploadDocumentImage(this.context, imageFile)
      } catch (error) {
        // Object storage is optional in lightweight deployments. If the file
        // route is not installed, retain Univer's former Base64 behavior.
        if (error instanceof ApiError && error.status === 404) {
          const source = await readFileAsDataUrl(imageFile)
          return {
            imageId: createUuidV4(),
            imageSourceType: ImageSourceType.BASE64,
            source,
            base64Cache: source,
            status: ImageUploadStatusType.SUCCUSS,
          }
        }
        throw error
      }
      const source = createDocumentFileSource(
        uploaded.id,
        fileExtension(uploaded),
      )
      const objectUrl = URL.createObjectURL(imageFile)
      this.objectUrls.add(objectUrl)
      return {
        imageId: uploaded.id,
        // Univer's drawing update controller sends URL sources straight to
        // HTMLImageElement.changeSource() after a move or resize, bypassing
        // IURLImageService. UUID sources consistently go through
        // IImageIoService instead, where the stable file marker is resolved
        // to the authenticated HTTP endpoint.
        imageSourceType: ImageSourceType.UUID,
        source,
        base64Cache: objectUrl,
        status: ImageUploadStatusType.SUCCUSS,
      }
    } catch (error) {
      throw new Error(uploadStatusFromError(error))
    } finally {
      this.finishWaiting()
    }
  }

  getImageSourceCache(
    source: string,
    imageSourceType: ImageSourceType,
  ): HTMLImageElement | null {
    // Persisted and imported drawings can keep their original BASE64 type
    // after the binary source has been replaced by our stable file marker.
    // Always resolve that marker before branching on Univer's source type;
    // otherwise the BASE64 branch assigns `weaveoffice-file://...` directly
    // to HTMLImageElement.src and the browser rejects the private protocol.
    const reference = parseDocumentFileSource(source)
    if (reference) {
      const cached = this.imageSources.get(source)
      if (cached) return cached

      const image = new Image()
      image.src = documentFilePath(this.context, reference.fileId)
      this.imageSources.set(source, image)
      return image
    }

    if (imageSourceType === ImageSourceType.BASE64) {
      const image = new Image()
      image.src = source
      return image
    }
    return this.imageSources.get(source) ?? null
  }

  addImageSourceCache(
    source: string,
    imageSourceType: ImageSourceType,
    imageSource: HTMLImageElement | null,
  ): void {
    if (imageSourceType === ImageSourceType.BASE64 || !imageSource) return
    this.imageSources.set(source, imageSource)
  }

  resolveUrl(source: string): Promise<string> {
    const reference = parseDocumentFileSource(source)
    return Promise.resolve(
      reference ? documentFilePath(this.context, reference.fileId) : source,
    )
  }

  dispose(): void {
    for (const url of this.objectUrls) URL.revokeObjectURL(url)
    this.objectUrls.clear()
    this.imageSources.clear()
    this.changes.complete()
  }

  private finishWaiting(): void {
    this.waitCount = Math.max(0, this.waitCount - 1)
    this.changes.next(this.waitCount)
  }
}

/**
 * Older object-storage builds persisted stable file markers as URL images.
 * Normalize them at the Univer boundary so moving an existing image cannot
 * hand the custom protocol directly to the browser. The stable source itself
 * is unchanged and remains safe to persist in Yjs.
 */
export function normalizeDocumentImageDrawing<
  T extends object,
>(drawing: T): T {
  const sourceData = drawing as Record<string, unknown>
  if (
    typeof sourceData.source !== 'string' ||
    !parseDocumentFileSource(sourceData.source) ||
    sourceData.imageSourceType === ImageSourceType.UUID
  ) {
    return drawing
  }

  return {
    ...drawing,
    imageSourceType: ImageSourceType.UUID,
  }
}

export function normalizeDocumentImageDrawings<
  T extends object,
>(drawings: Record<string, T> | undefined): Record<string, T> | undefined {
  if (!drawings) return undefined

  return Object.fromEntries(
    Object.entries(drawings).map(([drawingId, drawing]) => [
      drawingId,
      normalizeDocumentImageDrawing(drawing),
    ]),
  )
}

/**
 * Converts the stable source stored in Yjs into a same-origin HTTP source
 * before a drawing enters Univer. This deliberately avoids relying on
 * Univer's UUID image-service branch during persisted and remote replays:
 * some drawing update paths hand URL-like sources directly to
 * HTMLImageElement, where the private weaveoffice-file protocol cannot load.
 */
export function materializeDocumentImageDrawing<
  T extends object,
>(drawing: T, context: DocumentImageStorageContext): T {
  const sourceData = drawing as Record<string, unknown>
  if (typeof sourceData.source !== 'string') return drawing

  const reference = parseDocumentFileSource(sourceData.source)
  if (!reference) return drawing

  return {
    ...drawing,
    imageSourceType: ImageSourceType.URL,
    source: documentFilePath(context, reference.fileId),
  }
}

export function materializeDocumentImageDrawings<
  T extends object,
>(
  drawings: Record<string, T> | undefined,
  context: DocumentImageStorageContext,
): Record<string, T> | undefined {
  if (!drawings) return undefined

  return Object.fromEntries(
    Object.entries(drawings).map(([drawingId, drawing]) => [
      drawingId,
      materializeDocumentImageDrawing(drawing, context),
    ]),
  )
}

function isMaterializedDocumentFilePath(
  source: string,
  context: DocumentImageStorageContext,
  fileId: string,
): boolean {
  const comparisonOrigin = 'http://weaveoffice.local'

  try {
    const actual = new URL(source, comparisonOrigin)
    const expected = new URL(
      documentFilePath(context, fileId),
      comparisonOrigin,
    )
    const runtimeOrigin =
      typeof location === 'undefined' ? undefined : location.origin
    return (
      actual.pathname === expected.pathname &&
      actual.search === expected.search &&
      (actual.origin === expected.origin || actual.origin === runtimeOrigin)
    )
  } catch {
    return false
  }
}

/**
 * Restores an HTTP source materialized for Univer back to the stable source
 * already stored for the drawing. Position and size updates must never leak
 * an API origin, document route, or share token into the collaborative model.
 */
export function persistDocumentImageDrawing<
  T extends object,
>(
  drawing: T,
  persistedDrawing: object | undefined,
  context: DocumentImageStorageContext,
): T {
  const sourceData = drawing as Record<string, unknown>
  const persistedSourceData = persistedDrawing as
    | Record<string, unknown>
    | undefined
  const persistedSource = persistedSourceData?.source

  if (
    typeof sourceData.source === 'string' &&
    typeof persistedSource === 'string'
  ) {
    const reference = parseDocumentFileSource(persistedSource)
    if (
      reference &&
      isMaterializedDocumentFilePath(
        sourceData.source,
        context,
        reference.fileId,
      )
    ) {
      return {
        ...drawing,
        imageSourceType: ImageSourceType.UUID,
        source: persistedSource,
      }
    }
  }

  return normalizeDocumentImageDrawing(drawing)
}

export function persistDocumentImageDrawings<
  T extends object,
>(
  drawings: Record<string, T> | undefined,
  persistedDrawings: Record<string, object> | undefined,
  context: DocumentImageStorageContext,
): Record<string, T> | undefined {
  if (!drawings) return undefined

  return Object.fromEntries(
    Object.entries(drawings).map(([drawingId, drawing]) => [
      drawingId,
      persistDocumentImageDrawing(
        drawing,
        persistedDrawings?.[drawingId],
        context,
      ),
    ]),
  )
}

interface CellDocumentWithDrawings {
  drawings?: Record<string, object>
}

interface CellDataWithDocument {
  p?: CellDocumentWithDrawings | null
}

/** Materializes images embedded in a spreadsheet cell's rich-text document. */
export function materializeDocumentImageCellData<T extends object>(
  cellData: T,
  context: DocumentImageStorageContext,
): T {
  const cell = cellData as CellDataWithDocument
  if (!cell.p?.drawings) return cellData

  return {
    ...cellData,
    p: {
      ...cell.p,
      drawings: materializeDocumentImageDrawings(cell.p.drawings, context),
    },
  }
}

/** Restores materialized spreadsheet cell images before writing them to Yjs. */
export function persistDocumentImageCellData<T extends object>(
  cellData: T,
  persistedCellData: object | undefined,
  context: DocumentImageStorageContext,
): T {
  const cell = cellData as CellDataWithDocument
  if (!cell.p?.drawings) return cellData

  const persistedCell = persistedCellData as CellDataWithDocument | undefined
  return {
    ...cellData,
    p: {
      ...cell.p,
      drawings: persistDocumentImageDrawings(
        cell.p.drawings,
        persistedCell?.p?.drawings,
        context,
      ),
    },
  }
}

class DocumentUrlImageService implements IURLImageServiceContract {
  private downloader: ((url: string) => Promise<string>) | null = null

  constructor(private readonly context: DocumentImageStorageContext) {}

  async getImage(url: string): Promise<string> {
    if (this.downloader) return this.downloader(url)
    const reference = parseDocumentFileSource(url)
    return reference ? documentFilePath(this.context, reference.fileId) : url
  }

  async downloadImage(url: string): Promise<Blob> {
    const resolved = await this.getImage(url)
    const response = await fetch(resolved, { credentials: 'include' })
    if (!response.ok) throw await readApiError(response)
    return response.blob()
  }

  registerURLImageDownloader(
    downloader: (url: string) => Promise<string>,
  ): IDisposable {
    this.downloader = downloader
    return {
      dispose: () => {
        if (this.downloader === downloader) this.downloader = null
      },
    }
  }
}

export function createDocumentImageIoOverride(
  context: DocumentImageStorageContext,
): {
  imageIoService: DocumentImageIoService
  override: DependencyOverride
} {
  const imageIoService = new DocumentImageIoService(context)
  const urlImageService = new DocumentUrlImageService(context)
  return {
    imageIoService,
    override: [
      [IImageIoService, { useValue: imageIoService }],
      [IURLImageService, { useValue: urlImageService }],
    ],
  }
}
