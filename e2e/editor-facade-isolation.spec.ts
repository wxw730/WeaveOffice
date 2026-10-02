import { expect, test, type Page } from '@playwright/test'

async function verifyEditorIsolation({ page }: { page: Page }): Promise<void> {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))

  await page.goto('/login')

  const dataStream = await page.evaluate(async () => {
    interface CollaborativeModel {
      destroy(): void
      initialize(data: object): void
    }

    interface SpreadsheetSession {
      dispose(): void
    }

    interface DocumentSession {
      dispose(): void
      testDriver: {
        getDataStream(): string
      }
    }

    interface SpreadsheetDataModule {
      createBlankWorkbook(documentId: string): object
    }

    interface SpreadsheetCollaborationModule {
      createLocalCollaborativeWorkbook(
        initialData?: object,
      ): CollaborativeModel
    }

    interface StandaloneSpreadsheetModule {
      createStandaloneSpreadsheet(
        host: HTMLElement,
        data: object,
        options: {
          collaborativeWorkbook: CollaborativeModel
          documentId: string
        },
      ): Promise<SpreadsheetSession>
    }

    interface DocumentDataModule {
      createBlankDocument(documentId: string, title: string): object
    }

    interface DocumentCollaborationModule {
      createLocalCollaborativeDocument(): CollaborativeModel
    }

    interface StandaloneDocumentModule {
      createStandaloneDocument(
        host: HTMLElement,
        data: object,
        options: { collaborativeDocument: CollaborativeModel },
      ): Promise<DocumentSession>
    }

    const spreadsheetDataPath =
      '/src/features/collaborative-sheet/data/blank-workbook.ts'
    const spreadsheetCollaborationPath =
      '/src/features/collaborative-sheet/collaboration/local-collaborative-workbook.ts'
    const standaloneSpreadsheetPath =
      '/src/features/collaborative-sheet/services/create-standalone-spreadsheet.ts'
    const documentDataPath =
      '/src/features/collaborative-document/data/blank-document.ts'
    const documentCollaborationPath =
      '/src/features/collaborative-document/collaboration/local-collaborative-document.ts'
    const standaloneDocumentPath =
      '/src/features/collaborative-document/services/create-standalone-document.ts'

    const spreadsheetDataModule = (await import(
      spreadsheetDataPath
    )) as SpreadsheetDataModule
    const spreadsheetCollaborationModule = (await import(
      spreadsheetCollaborationPath
    )) as SpreadsheetCollaborationModule
    const standaloneSpreadsheetModule = (await import(
      standaloneSpreadsheetPath
    )) as StandaloneSpreadsheetModule

    const spreadsheetData = spreadsheetDataModule.createBlankWorkbook(
      'facade-isolation-spreadsheet',
    )
    const collaborativeWorkbook =
      spreadsheetCollaborationModule.createLocalCollaborativeWorkbook(
        spreadsheetData,
      )
    const spreadsheetHost = document.createElement('div')
    spreadsheetHost.style.width = 'min(1000px, 100vw)'
    spreadsheetHost.style.height = 'min(700px, 100dvh)'
    document.body.replaceChildren(spreadsheetHost)

    const spreadsheetSession =
      await standaloneSpreadsheetModule.createStandaloneSpreadsheet(
        spreadsheetHost,
        spreadsheetData,
        {
          collaborativeWorkbook,
          documentId: 'facade-isolation-spreadsheet',
        },
      )

    spreadsheetSession.dispose()
    collaborativeWorkbook.destroy()
    spreadsheetHost.remove()

    const documentDataModule = (await import(
      documentDataPath
    )) as DocumentDataModule
    const documentCollaborationModule = (await import(
      documentCollaborationPath
    )) as DocumentCollaborationModule
    const standaloneDocumentModule = (await import(
      standaloneDocumentPath
    )) as StandaloneDocumentModule

    const documentData = documentDataModule.createBlankDocument(
      'facade-isolation-document',
      'Facade isolation document',
    )
    const collaborativeDocument =
      documentCollaborationModule.createLocalCollaborativeDocument()
    collaborativeDocument.initialize(documentData)
    const documentHost = document.createElement('div')
    documentHost.style.width = 'min(1000px, 100vw)'
    documentHost.style.height = 'min(700px, 100dvh)'
    document.body.replaceChildren(documentHost)

    const documentSession =
      await standaloneDocumentModule.createStandaloneDocument(
        documentHost,
        documentData,
        { collaborativeDocument },
      )
    const currentDataStream = documentSession.testDriver.getDataStream()

    documentSession.dispose()
    collaborativeDocument.destroy()
    documentHost.remove()

    return currentDataStream
  })

  // RxJS reports unhandled observer errors asynchronously.
  await page.waitForTimeout(250)

  expect(dataStream).toBe('\r\n')
  expect(pageErrors).toEqual([])
}

for (const mobile of [false, true]) {
  test.describe(mobile ? 'mobile editor isolation' : 'desktop editor isolation', () => {
    if (mobile) test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    test('opening Word after disposing Excel does not initialize sheet-only facade services', verifyEditorIsolation)
  })
}
