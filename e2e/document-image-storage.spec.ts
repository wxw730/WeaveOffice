import { expect, test, type Page } from '@playwright/test'

// Univer's image service rejects with its native numeric-string status codes.
const uploadErrors = { image: '4', size: '1', type: '2' } as const

declare global {
  interface Window {
    __DOCUMENT_IMAGE_REFRESH_TEST__?: {
      collaborativeDocument: { destroy(): void; toDocumentData(value: unknown): unknown }
      documentData: unknown
      drawingId: string
      host: HTMLElement
      session: {
        dispose(): void
        testDriver: {
          getDrawings(): Record<string, { imageSourceType: string; source: string }>
          isImageRendered(drawingId: string): boolean
        }
      }
    }
  }
}

test('editor image service stores a token-free reference and rejects missing upload routes', async ({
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
      getImageSourceCache(
        source: string,
        imageSourceType: string,
      ): HTMLImageElement | null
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
      materializeDocumentImageDrawing<T extends {
        imageSourceType?: string
        source?: string
      }>(
        drawing: T,
        context: { collaborationKey: string; shareToken?: string },
      ): T
      materializeDocumentImageCellData<T extends object>(
        cellData: T,
        context: { collaborationKey: string; shareToken?: string },
      ): T
      persistDocumentImageDrawing<T extends {
        imageSourceType?: string
        source?: string
      }>(
        drawing: T,
        persistedDrawing: { imageSourceType?: string; source?: string },
        context: { collaborationKey: string; shareToken?: string },
      ): T
      persistDocumentImageCellData<T extends object>(
        cellData: T,
        persistedCellData: object | undefined,
        context: { collaborationKey: string; shareToken?: string },
      ): T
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
    const canonicalUuidCache = uploaded
      ? service.getImageSourceCache(uploaded.source, 'UUID')
      : null
    const legacyBase64Cache = uploaded
      ? service.getImageSourceCache(uploaded.source, 'BASE64')
      : null
    const normalizedLegacyDrawing =
      imageModule.normalizeDocumentImageDrawing({
        imageSourceType: 'URL',
        source:
          'weaveoffice-file://12345678-1234-4123-8123-123456789abc/image.png',
      })
    const materializedDrawing = imageModule.materializeDocumentImageDrawing(
      normalizedLegacyDrawing,
      {
        collaborationKey: 'runtime-document',
        shareToken: 'local-share-token',
      },
    )
    const persistedDrawing = imageModule.persistDocumentImageDrawing(
      materializedDrawing,
      normalizedLegacyDrawing,
      {
        collaborationKey: 'runtime-document',
        shareToken: 'local-share-token',
      },
    )
    const persistedCell = {
      p: {
        drawings: {
          image: normalizedLegacyDrawing,
        },
      },
    }
    const materializedCell = imageModule.materializeDocumentImageCellData(
      persistedCell,
      {
        collaborationKey: 'runtime-document',
        shareToken: 'local-share-token',
      },
    )
    const restoredCell = imageModule.persistDocumentImageCellData(
      materializedCell,
      persistedCell,
      {
        collaborationKey: 'runtime-document',
        shareToken: 'local-share-token',
      },
    )
    service.dispose()

    const fallbackService = new imageModule.DocumentImageIoService({
      collaborationKey: 'fallback-document',
    })
    let fallbackError = ''
    try {
      await fallbackService.saveImage(image)
    } catch (error) {
      fallbackError = error instanceof Error ? error.message : String(error)
    } finally {
      fallbackService.dispose()
    }

    return {
      fallbackError,
      pastedSource: pasted?.source ?? '',
      pastedSourceType: pasted?.imageSourceType ?? '',
      pasteHookDisposed,
      previewSource: uploaded?.base64Cache ?? '',
      resolved,
      resolvedFromUuid,
      canonicalUuidCacheSource: canonicalUuidCache?.src ?? '',
      legacyBase64CacheSource: legacyBase64Cache?.src ?? '',
      source: uploaded?.source ?? '',
      sourceType: uploaded?.imageSourceType ?? '',
      normalizedLegacySourceType:
        normalizedLegacyDrawing.imageSourceType ?? '',
      materializedSource: materializedDrawing.source ?? '',
      materializedSourceType: materializedDrawing.imageSourceType ?? '',
      materializedCellSource:
        materializedCell.p.drawings.image.source ?? '',
      persistedSource: persistedDrawing.source ?? '',
      persistedSourceType: persistedDrawing.imageSourceType ?? '',
      restoredCellSource: restoredCell.p.drawings.image.source ?? '',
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
  expect(result.materializedSource).toBe(result.resolved)
  expect(result.materializedSourceType).toBe('URL')
  expect(result.materializedCellSource).toBe(result.resolved)
  expect(result.persistedSource).toBe(result.source)
  expect(result.persistedSourceType).toBe('UUID')
  expect(result.restoredCellSource).toBe(result.source)
  expect(result.previewSource).toMatch(/^blob:/u)
  expect(result.resolved).toBe(
    '/api/v1/documents/runtime-document/files/12345678-1234-4123-8123-123456789abc?shareToken=local-share-token',
  )
  expect(result.resolvedFromUuid).toBe(result.resolved)
  expect(new URL(result.canonicalUuidCacheSource).pathname).toBe(
    '/api/v1/documents/runtime-document/files/12345678-1234-4123-8123-123456789abc',
  )
  expect(result.canonicalUuidCacheSource).not.toContain('weaveoffice-file:')
  expect(new URL(result.legacyBase64CacheSource).pathname).toBe(
    '/api/v1/documents/runtime-document/files/12345678-1234-4123-8123-123456789abc',
  )
  expect(result.legacyBase64CacheSource).not.toContain('weaveoffice-file:')
  expect(result.fallbackError).toBe(uploadErrors.image)
})

test('AUD-12: upload failures never return Base64 success; normal retry and legacy reads still work', async ({ page }) => {
  const responses: Record<string, { status: number; code?: string; html?: boolean }> = {
    missing: { status: 404, code: 'NOT_FOUND' },
    document: { status: 404, code: 'DOCUMENT_NOT_FOUND' },
    proxy: { status: 404, html: true },
    denied: { status: 403, code: 'FORBIDDEN' },
    unavailable: { status: 500, code: 'INTERNAL_ERROR' },
    tooLarge: { status: 413, code: 'FILE_TOO_LARGE' },
    unsupported: { status: 415, code: 'FILE_CONTENT_TYPE_UNSUPPORTED' },
  }
  await page.route('**/api/v1/documents/**/files?*', async route => {
    const document = /\/documents\/([^/]+)\/files/u.exec(route.request().url())?.[1] ?? ''
    if (document === 'offline') return route.abort('failed')
    const response = responses[document]
    if (response) return route.fulfill({
      status: response.status,
      contentType: response.html ? 'text/html' : 'application/json',
      body: response.html ? '<h1>Not Found</h1>' : JSON.stringify({ error: { code: response.code } }),
    })
    return route.fulfill({ status: 201, json: { file: {
      id: '12345678-1234-4123-8123-123456789abc', originalName: 'retry.png', contentType: 'image/png',
    } } })
  })
  await page.goto('/login')
  const result = await page.evaluate(async () => {
    const path = '/src/features/documents/document-image-service.ts'
    const { DocumentImageIoService } = await import(path) as typeof import('../apps/web/src/features/documents/document-image-service.js')
    const image = new File([new Uint8Array([1])], 'retry.png', { type: 'image/png' })
    const failures: Record<string, { message: string; pending: number }> = {}
    for (const key of ['missing', 'document', 'proxy', 'denied', 'unavailable', 'offline', 'tooLarge', 'unsupported']) {
      const service = new DocumentImageIoService({ collaborationKey: key })
      let pending = -1
      const subscription = service.change$.subscribe(count => { pending = count })
      service.setWaitCount(1)
      try { await service.saveImage(image); failures[key] = { message: 'UNEXPECTED_SUCCESS', pending } }
      catch (error) { failures[key] = { message: error instanceof Error ? error.message : String(error), pending } }
      finally { subscription.unsubscribe(); service.dispose() }
    }
    const service = new DocumentImageIoService({ collaborationKey: 'retry' })
    const uploaded = await service.saveImage(image)
    const legacySource = 'data:image/png;base64,iVBORw0KGgo='
    const legacyCache = service.getImageSourceCache(legacySource, 'BASE64' as Parameters<typeof service.getImageSourceCache>[1])
    service.dispose()
    return { failures, source: uploaded?.source, type: uploaded?.imageSourceType, legacySource: legacyCache?.src }
  })
  for (const key of ['missing', 'document', 'proxy', 'denied', 'unavailable', 'offline']) {
    expect(result.failures[key]).toEqual({ message: uploadErrors.image, pending: 0 })
  }
  expect(result.failures.tooLarge).toEqual({ message: uploadErrors.size, pending: 0 })
  expect(result.failures.unsupported).toEqual({ message: uploadErrors.type, pending: 0 })
  expect(result.type).toBe('UUID')
  expect(result.source).toBe('weaveoffice-file://12345678-1234-4123-8123-123456789abc/image.png')
  expect(result.legacySource).toBe('data:image/png;base64,iVBORw0KGgo=')
})

async function verifyStoredWordImages({ page }: { page: Page }): Promise<void> {
  const documentId = 'stored-word-image-test'
  const fileId = '12345678-1234-4123-8123-123456789abc'
  const stableSource = `weaveoffice-file://${fileId}/image.png`
  const fileRequests: string[] = []
  const privateProtocolFailures: string[] = []
  const pageErrors: string[] = []
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+3MxZ5wAAAABJRU5ErkJggg==',
    'base64',
  )

  await page.route(
    `**/api/v1/documents/${documentId}/files/${fileId}*`,
    async (route) => {
      fileRequests.push(route.request().url())
      await route.fulfill({ body: png, contentType: 'image/png', status: 200 })
    },
  )
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('requestfailed', (request) => {
    if (request.url().startsWith('weaveoffice-file:')) {
      privateProtocolFailures.push(request.url())
    }
  })

  await page.goto('/login')
  const drawingId = await page.evaluate(
    async ({ documentId, stableSource }) => {
      interface CollaborativeDocumentModule {
        createLocalCollaborativeDocument(): {
          applyDocumentData(value: unknown, origin: unknown): void
          destroy(): void
          initialize(value: unknown): void
          toDocumentData(value: unknown): {
            drawings?: Record<string, { imageSourceType: string; source: string }>
          }
        }
      }
      interface BlankDocumentModule {
        createBlankDocument(id: string, title: string): unknown
      }
      interface StandaloneDocumentModule {
        createStandaloneDocument(
          host: HTMLElement,
          data: unknown,
          options: {
            collaborativeDocument: unknown
            imageStorage: { collaborationKey: string }
          },
        ): Promise<Window['__DOCUMENT_IMAGE_REFRESH_TEST__']['session']>
      }

      const collaborationPath =
        '/src/features/collaborative-document/collaboration/local-collaborative-document.ts'
      const blankDocumentPath =
        '/src/features/collaborative-document/data/blank-document.ts'
      const standaloneDocumentPath =
        '/src/features/collaborative-document/services/create-standalone-document.ts'
      const collaborationModule = (await import(
        collaborationPath
      )) as CollaborativeDocumentModule
      const blankDocumentModule = (await import(
        blankDocumentPath
      )) as BlankDocumentModule
      const standaloneDocumentModule = (await import(
        standaloneDocumentPath
      )) as StandaloneDocumentModule
      const documentData = {
        ...(blankDocumentModule.createBlankDocument(
          documentId,
          'Stored Word image',
        ) as Record<string, unknown>),
        drawings: {},
        drawingsOrder: [],
      }
      const collaborativeDocument =
        collaborationModule.createLocalCollaborativeDocument()
      collaborativeDocument.initialize(documentData)
      const host = document.createElement('div')
      host.style.width = 'min(900px, 100vw)'
      host.style.height = 'min(640px, 100dvh)'
      document.body.replaceChildren(host)
      const session = await standaloneDocumentModule.createStandaloneDocument(
        host,
        documentData,
        {
          collaborativeDocument,
          imageStorage: { collaborationKey: documentId },
        },
      )
      const drawingId = await session.testDriver.insertImage(
        0,
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+3MxZ5wAAAABJRU5ErkJggg==',
        120,
        80,
      )
      await new Promise<void>((resolve) => queueMicrotask(resolve))
      const persistedDocument = collaborativeDocument.toDocumentData(
        documentData,
      )
      const persistedDrawing = persistedDocument.drawings?.[drawingId]
      if (!persistedDrawing) throw new Error('Word drawing was not persisted.')
      collaborativeDocument.applyDocumentData(
        {
          ...persistedDocument,
          drawings: {
            ...persistedDocument.drawings,
            [drawingId]: {
              ...persistedDrawing,
              imageSourceType: 'UUID',
              source: stableSource,
            },
          },
        },
        'remote-stored-word-image',
      )
      window.__DOCUMENT_IMAGE_REFRESH_TEST__ = {
        collaborativeDocument,
        documentData,
        drawingId,
        host,
        session,
      }
      return drawingId
    },
    { documentId, stableSource },
  )

  await expect
    .poll(() =>
      page.evaluate((id) => {
        const state = window.__DOCUMENT_IMAGE_REFRESH_TEST__
        const drawing = state?.session.testDriver.getDrawings()[id]
        return {
          rendered: state?.session.testDriver.isImageRendered(id) ?? false,
          source: drawing?.source ?? '',
          sourceType: drawing?.imageSourceType ?? '',
        }
      }, drawingId),
    )
    .toEqual({
      rendered: true,
      source: `/api/v1/documents/${documentId}/files/${fileId}`,
      sourceType: 'URL',
    })

  const requestsBeforeRecreation = fileRequests.length
  await page.evaluate(async () => {
    const state = window.__DOCUMENT_IMAGE_REFRESH_TEST__
    if (!state) throw new Error('Word image refresh test is unavailable.')
    state.session.dispose()
    state.host.replaceChildren()
    const standaloneDocumentPath =
      '/src/features/collaborative-document/services/create-standalone-document.ts'
    const module = (await import(standaloneDocumentPath)) as {
      createStandaloneDocument(
        host: HTMLElement,
        data: unknown,
        options: {
          collaborativeDocument: unknown
          imageStorage: { collaborationKey: string }
        },
      ): Promise<typeof state.session>
    }
    const persistedDocument = state.collaborativeDocument.toDocumentData(
      state.documentData,
    )
    state.session = await module.createStandaloneDocument(
      state.host,
      persistedDocument,
      {
        collaborativeDocument: state.collaborativeDocument,
        imageStorage: { collaborationKey: 'stored-word-image-test' },
      },
    )
  })

  await expect
    .poll(() => fileRequests.length)
    .toBeGreaterThan(requestsBeforeRecreation)
  await expect
    .poll(() =>
      page.evaluate((id) => {
        const state = window.__DOCUMENT_IMAGE_REFRESH_TEST__
        return state?.session.testDriver.isImageRendered(id) ?? false
      }, drawingId),
    )
    .toBe(true)
  const persistedAfterRecreation = await page.evaluate((id) => {
    const state = window.__DOCUMENT_IMAGE_REFRESH_TEST__
    if (!state) throw new Error('Word image refresh test is unavailable.')
    const persisted = state.collaborativeDocument.toDocumentData(
      state.documentData,
    ) as {
      drawings?: Record<string, { imageSourceType: string; source: string }>
    }
    return persisted.drawings?.[id]
  }, drawingId)
  expect(persistedAfterRecreation).toMatchObject({
    imageSourceType: 'UUID',
    source: stableSource,
  })
  expect(privateProtocolFailures).toEqual([])
  expect(pageErrors).toEqual([])

  await page.evaluate(() => {
    const state = window.__DOCUMENT_IMAGE_REFRESH_TEST__
    state?.session.dispose()
    state?.collaborativeDocument.destroy()
    state?.host.remove()
    delete window.__DOCUMENT_IMAGE_REFRESH_TEST__
  })
}

for (const mobile of [false, true]) {
  test.describe(mobile ? 'mobile Word images' : 'desktop Word images', () => {
    if (mobile) test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    test('stored Word images use the HTTP file route after peer replay and editor recreation', verifyStoredWordImages)
  })
}
