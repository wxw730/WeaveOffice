export interface DocumentImageCacheLimits {
  maxImageEntries: number
  maxDecodedBytes: number
  maxPreviewEntries: number
  maxPreviewBytes: number
}

export const DOCUMENT_IMAGE_CACHE_LIMITS: Readonly<DocumentImageCacheLimits> = {
  maxImageEntries: 128,
  maxDecodedBytes: 64 * 1024 * 1024,
  maxPreviewEntries: 128,
  maxPreviewBytes: 64 * 1024 * 1024,
}

interface ImageEntry {
  image: HTMLImageElement
  bytes: number
  detach(): void
}

interface PreviewReservation {
  bytes: number
  url?: string
  detach?(): void
}

/** Owns cache references, not native drawings or persisted business files. */
export class DocumentImageCache {
  private readonly images = new Map<string, ImageEntry>()
  private readonly previews = new Map<symbol, PreviewReservation>()
  private readonly previewUrls = new Map<string, symbol>()
  private decodedBytes = 0
  private previewBytes = 0
  private disposed = false

  constructor(private readonly limits: Readonly<DocumentImageCacheLimits> = DOCUMENT_IMAGE_CACHE_LIMITS) {}

  get(source: string): HTMLImageElement | null {
    const entry = this.images.get(source)
    if (!entry) return null
    if (this.isFailed(entry.image)) {
      this.remove(source)
      return null
    }
    // Map insertion order is LRU. Retaining a native image does not require it
    // to remain in this cache, so eviction must not clear its src/abort its load.
    this.images.delete(source)
    this.images.set(source, entry)
    return entry.image
  }

  set(source: string, image: HTMLImageElement): void {
    this.remove(source)
    this.watchPreview(image)
    if (this.disposed) {
      this.releasePreview(image.currentSrc || image.src)
      return
    }
    if (image.complete) {
      this.releasePreview(image.currentSrc || image.src)
      if (this.isFailed(image)) return
    }
    if (this.imageBytes(image) > this.limits.maxDecodedBytes) return
    const onLoad = () => {
      this.releasePreview(image.currentSrc || image.src)
      if (this.images.get(source) !== entry) return
      this.decodedBytes -= entry.bytes
      entry.bytes = this.imageBytes(image)
      this.decodedBytes += entry.bytes
      entry.detach()
      if (entry.bytes > this.limits.maxDecodedBytes) {
        this.remove(source)
        return
      }
      this.trim()
    }
    const onError = () => {
      this.releasePreview(image.currentSrc || image.src)
      if (this.images.get(source) === entry) this.remove(source)
    }
    const entry: ImageEntry = {
      image,
      bytes: this.imageBytes(image),
      detach: () => {
        image.removeEventListener('load', onLoad)
        image.removeEventListener('error', onError)
      },
    }
    if (!image.complete) {
      image.addEventListener('load', onLoad)
      image.addEventListener('error', onError)
    }
    this.images.set(source, entry)
    this.decodedBytes += entry.bytes
    this.trim()
  }

  // Reserve before uploading. Never revoke another upload's pending preview:
  // Univer may not have called getImageSize() for it yet (batch Word insertion).
  reservePreview(bytes: number): symbol | undefined {
    if (this.disposed || this.previews.size >= this.limits.maxPreviewEntries ||
      this.previewBytes + bytes > this.limits.maxPreviewBytes) return undefined
    const reservation = Symbol('image-preview')
    this.previews.set(reservation, { bytes })
    this.previewBytes += bytes
    return reservation
  }

  createPreview(reservation: symbol, image: Blob): string | undefined {
    const preview = this.previews.get(reservation)
    if (this.disposed || !preview) return undefined
    if (preview.url) return preview.url
    preview.url = URL.createObjectURL(image)
    this.previewUrls.set(preview.url, reservation)
    return preview.url
  }

  releasePreview(url: string): void {
    const reservation = this.previewUrls.get(url)
    if (reservation) this.releaseReservation(reservation)
  }

  releaseReservation(reservation: symbol): void {
    const preview = this.previews.get(reservation)
    if (!preview) return
    this.previews.delete(reservation)
    this.previewBytes -= preview.bytes
    preview.detach?.()
    if (preview.url) {
      this.previewUrls.delete(preview.url)
      URL.revokeObjectURL(preview.url)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const source of this.images.keys()) this.remove(source)
    for (const reservation of this.previews.keys()) this.releaseReservation(reservation)
  }

  private isFailed(image: HTMLImageElement): boolean {
    return image.complete && (image.naturalWidth <= 0 || image.naturalHeight <= 0)
  }

  private watchPreview(image: HTMLImageElement): void {
    const url = image.currentSrc || image.src
    const reservation = this.previewUrls.get(url)
    const preview = reservation ? this.previews.get(reservation) : undefined
    if (!preview || image.complete) return
    // The pending preview owns this listener independently of LRU membership.
    // Evicting a still-loading image must not prevent later preview cleanup.
    preview.detach?.()
    const finish = () => this.releasePreview(url)
    image.addEventListener('load', finish)
    image.addEventListener('error', finish)
    preview.detach = () => {
      image.removeEventListener('load', finish)
      image.removeEventListener('error', finish)
    }
  }

  private imageBytes(image: HTMLImageElement): number {
    return image.complete ? image.naturalWidth * image.naturalHeight * 4 : 0
  }

  private remove(source: string): void {
    const entry = this.images.get(source)
    if (!entry) return
    entry.detach()
    this.decodedBytes -= entry.bytes
    this.images.delete(source)
  }

  private trim(): void {
    while (this.images.size > this.limits.maxImageEntries || this.decodedBytes > this.limits.maxDecodedBytes) {
      const source = this.images.keys().next().value
      if (source === undefined) break
      this.remove(source)
    }
  }
}
