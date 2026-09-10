import { expect, test } from '@playwright/test'

test('editor image service stores a token-free reference and preserves optional-storage fallback', async ({
  page,
}) => {
  let uploadedByteLength = 0
  await page.route('**/api/v1/documents/**/files?*', async (route) => {
    if (route.request().url().includes('fallback-document')) {
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'NOT_FOUND', message: 'Not configured.' },
        }),
      })
      return
    }

    uploadedByteLength = route.request().postDataBuffer()?.byteLength ?? 0
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({
        file: {
          id: '12345678-1234-4123-8123-123456789abc',
          originalName: 'runtime.png',
          contentType: 'image/png',
        },
      }),
    })
  })

  await page.goto('/collaborative-sheet/demo')
  const result = await page.evaluate(async () => {
    interface ImageResult {
      base64Cache: string
      imageSourceType: string
      source: string
    }
    interface ImageService {
      dispose(): void
      getImage(imageId: string): Promise<string>
      resolveUrl(source: string): Promise<string>
      saveImage(file: File): Promise<ImageResult | null>
    }
    interface ImageServiceModule {
      DocumentImageIoService: new (context: {
        collaborationKey: string
        shareToken?: string
      }) => ImageService
      normalizeDocumentImageDrawing<T extends {
        imageSourceType?: string
        source?: string
      }>(drawing: T): T
    }
    interface DocumentPasteImage {
      imageSourceType: string
      source: string
    }
    interface DocumentPasteHook {
      onBeforePasteImage?(file: File): Promise<DocumentPasteImage | null>
    }
    interface DocumentPasteModule {
      registerDocumentImagePasteUpload(
        clipboardService: {
          addClipboardHook(hook: DocumentPasteHook): { dispose(): void }
        },
        imageIoService: ImageService,
      ): { dispose(): void }
    }

    const modulePath =
      '/src/features/documents/document-image-service.ts'
    const imageModule = (await import(modulePath)) as ImageServiceModule
    const pasteModulePath =
      '/src/features/collaborative-document/services/register-document-image-paste.ts'
    const pasteModule = (await import(
      pasteModulePath
    )) as DocumentPasteModule
    const bytes = Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+3MxZ5wAAAABJRU5ErkJggg==',
      ),
      (character) => character.charCodeAt(0),
    )
    const image = new File([bytes], 'runtime.png', { type: 'image/png' })
    const service = new imageModule.DocumentImageIoService({
      collaborationKey: 'runtime-document',
      shareToken: 'local-share-token',
    })
    const uploaded = await service.saveImage(image)
    let pasteHook: DocumentPasteHook | undefined
    let pasteHookDisposed = false
    const pasteRegistration = pasteModule.registerDocumentImagePasteUpload(
      {
        addClipboardHook(hook) {
          pasteHook = hook
          return {
            dispose() {
              pasteHookDisposed = true
            },
          }
        },
      },
      service,
    )
    const pasted = await pasteHook?.onBeforePasteImage?.(image)
    pasteRegistration.dispose()
    const resolved = uploaded ? await service.resolveUrl(uploaded.source) : ''
    const resolvedFromUuid = uploaded
      ? await service.getImage(uploaded.source)
      : ''
    const normalizedLegacyDrawing =
      imageModule.normalizeDocumentImageDrawing({
        imageSourceType: 'URL',
        source:
          'weaveoffice-file://12345678-1234-4123-8123-123456789abc/image.png',
      })
    service.dispose()

    const fallbackService = new imageModule.DocumentImageIoService({
      collaborationKey: 'fallback-document',
    })
    const fallback = await fallbackService.saveImage(image)
    fallbackService.dispose()

    return {
      fallbackSource: fallback?.source ?? '',
      pastedSource: pasted?.source ?? '',
      pastedSourceType: pasted?.imageSourceType ?? '',
      pasteHookDisposed,
      previewSource: uploaded?.base64Cache ?? '',
      resolved,
      resolvedFromUuid,
      source: uploaded?.source ?? '',
      sourceType: uploaded?.imageSourceType ?? '',
      normalizedLegacySourceType:
        normalizedLegacyDrawing.imageSourceType ?? '',
    }
  })

  expect(uploadedByteLength).toBeGreaterThan(0)
  expect(result.source).toBe(
    'weaveoffice-file://12345678-1234-4123-8123-123456789abc/image.png',
  )
  expect(result.source).not.toContain('local-share-token')
  expect(result.sourceType).toBe('UUID')
  expect(result.pastedSource).toBe(result.source)
  expect(result.pastedSourceType).toBe('UUID')
  expect(result.pasteHookDisposed).toBe(true)
  expect(result.normalizedLegacySourceType).toBe('UUID')
  expect(result.previewSource).toMatch(/^blob:/u)
  expect(result.resolved).toBe(
    '/api/v1/documents/runtime-document/files/12345678-1234-4123-8123-123456789abc?shareToken=local-share-token',
  )
  expect(result.resolvedFromUuid).toBe(result.resolved)
  expect(result.fallbackSource).toMatch(/^data:image\/png;base64,/u)
})
