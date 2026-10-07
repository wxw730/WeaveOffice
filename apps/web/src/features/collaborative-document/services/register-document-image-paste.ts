import type { IDisposable, IImageIoService } from '@univerjs/core'
import type { IDocClipboardService } from '@univerjs/docs-ui'

/** Connects Univer Docs' clipboard image hook to the shared image uploader. */
export function registerDocumentImagePasteUpload(
  clipboardService: Pick<IDocClipboardService, 'addClipboardHook'>,
  imageIoService: Pick<IImageIoService, 'saveImage'> & { releaseImagePreview?(url: string): void },
): IDisposable {
  return clipboardService.addClipboardHook({
    async onBeforePasteImage(file) {
      const uploaded = await imageIoService.saveImage(file)
      if (!uploaded) return null
      if (uploaded.base64Cache) imageIoService.releaseImagePreview?.(uploaded.base64Cache)

      return {
        imageSourceType: uploaded.imageSourceType,
        source: uploaded.source,
      }
    },
  })
}
