import { readFile } from 'node:fs/promises'

import { expect, test, type Page } from '@playwright/test'
import { createDocxImporter } from '../packages/document-import/src/index.js'

declare global {
  interface Window {
    __DOCUMENT_HEADER_FOOTER_TEST__?: {
      collaborativeDocument: { destroy(): void }
      host: HTMLElement
      session: { dispose(): void }
    }
    __DOCUMENT_HEADER_FOOTER_COLLAB_TEST__?: {
      collaborationSessions: Array<{
        collaborativeDocument: object
        destroy(): void
      }>
      headerId?: string
      footerId?: string
      hosts: HTMLElement[]
      sessions: Array<{
        dispose(): void
        testDriver: {
          ensureFooter(): string
          ensureHeader(): string
          getSegmentDataStream(segmentId: string): string
          getRenderedSegmentDataStream(segmentId: string): string
          getLaidOutSegmentText(segmentId: string): string
          insertSegmentText(
            segmentId: string,
            offset: number,
            text: string,
          ): Promise<boolean>
        }
      }>
    }
  }
}

test('Word Insert keeps header/footer and standard entries, without breaks or emoji', async ({
  page,
}) => {
  await page.goto('/login')

  await page.evaluate(async () => {
    interface CollaborativeDocumentModule {
      createLocalCollaborativeDocument(): {
        destroy(): void
        initialize(data: object): void
      }
    }
    interface BlankDocumentModule {
      createBlankDocument(documentId: string, title: string): object
    }
    interface StandaloneDocumentModule {
      createStandaloneDocument(
        host: HTMLElement,
        data: object,
        options: { collaborativeDocument: object },
      ): Promise<Window['__DOCUMENT_HEADER_FOOTER_TEST__']['session']>
    }

    const collaborativeDocumentModule = (await import(
      '/src/features/collaborative-document/collaboration/local-collaborative-document.ts'
    )) as CollaborativeDocumentModule
    const blankDocumentModule = (await import(
      '/src/features/collaborative-document/data/blank-document.ts'
    )) as BlankDocumentModule
    const standaloneDocumentModule = (await import(
      '/src/features/collaborative-document/services/create-standalone-document.ts'
    )) as StandaloneDocumentModule
    await import(
      '/src/features/collaborative-document/styles/univer-document.css'
    )

    const documentData = blankDocumentModule.createBlankDocument(
      'header-footer-menu-test',
      'Header and footer menu test',
    )
    const collaborativeDocument =
      collaborativeDocumentModule.createLocalCollaborativeDocument()
    collaborativeDocument.initialize(documentData)

    const host = document.createElement('div')
    document.body.style.margin = '0'
    host.style.position = 'fixed'
    host.style.inset = '0'
    document.body.replaceChildren(host)
    const session = await standaloneDocumentModule.createStandaloneDocument(
      host,
      documentData,
      { collaborativeDocument },
    )

    window.__DOCUMENT_HEADER_FOOTER_TEST__ = {
      collaborativeDocument,
      host,
      session,
    }
  })

  await expect(
    page.getByRole('button', { name: '页眉页脚' }),
  ).toBeVisible()
  await page.getByText('插入', { exact: true }).click()
  await expect(
    page.getByRole('button', { name: '页眉页脚' }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: '分割线' })).toBeVisible()
  await expect(page.locator('[data-u-command="doc.menu.breaks"]')).toHaveCount(0)
  await expect(page.locator('[data-u-command="doc.menu.insert-emoji"]')).toHaveCount(0)
  const insertToolbar = page.getByRole('toolbar', { name: '插入', exact: true })
  await expect(insertToolbar.getByRole('button', { name: '图片', exact: true })).toBeVisible()
  await expect(insertToolbar.locator('[data-u-command="doc.menu.table"]')).toBeVisible()
  await expect(insertToolbar.locator('[data-u-command="doc.menu.insert-symbol"]')).toBeVisible()
  await page.getByRole('button', { name: '页眉页脚' }).click()
  await expect(page.getByText('页眉页脚设置', { exact: true })).toBeVisible()
  // Keep 1.0.3's panel and tabs; the 1.0.4 dynamic-field ribbon is not enabled.
  await expect(page.getByRole('tab', { name: '页眉页脚', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '页码', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '日期和时间', exact: true })).toHaveCount(0)

  await page.evaluate(() => {
    const state = window.__DOCUMENT_HEADER_FOOTER_TEST__
    state?.session.dispose()
    state?.collaborativeDocument.destroy()
    state?.host.remove()
    delete window.__DOCUMENT_HEADER_FOOTER_TEST__
  })
})

test('header and footer synchronize every character during rapid input', async ({
  browser,
  page,
}) => {
  const imported = await createDocxImporter().importDocx(
    new Uint8Array(await readFile('word-demo/测试页眉页脚 .docx')),
    {
      documentId: 'header-footer-collaboration-test',
      fileName: '测试页眉页脚 .docx',
    },
  )
  const importedHeaderId = imported.document.documentStyle.defaultHeaderId
  const importedFooterId = imported.document.documentStyle.defaultFooterId
  expect(importedHeaderId).toBeTruthy()
  expect(importedFooterId).toBeTruthy()
  const receiverContext = await browser.newContext()
  const receiverPage = await receiverContext.newPage()
  const mountPeer = async (peerPage: Page) => {
    await peerPage.goto('/login')
    await peerPage.evaluate(
      async ({ documentData, headerId, footerId }) => {
        interface WebsocketDocumentModule {
          createWebsocketDocumentSession(options: {
            documentId: string
            initialDocument: object
          }): Promise<{
            collaborativeDocument: object
            destroy(): void
          }>
        }
        interface StandaloneDocumentModule {
          createStandaloneDocument(
            host: HTMLElement,
            data: object,
            options: { collaborativeDocument: object },
          ): Promise<
            NonNullable<
              Window['__DOCUMENT_HEADER_FOOTER_COLLAB_TEST__']
            >['sessions'][number]
          >
        }

        const websocketDocumentModule = (await import(
          '/src/features/collaborative-document/collaboration/websocket-document-session.ts'
        )) as WebsocketDocumentModule
        const standaloneDocumentModule = (await import(
          '/src/features/collaborative-document/services/create-standalone-document.ts'
        )) as StandaloneDocumentModule
        await import(
          '/src/features/collaborative-document/styles/univer-document.css'
        )

        document.body.style.margin = '0'
        const host = document.createElement('div')
        host.style.position = 'fixed'
        host.style.inset = '0'
        document.body.replaceChildren(host)
        const collaborationSession =
          await websocketDocumentModule.createWebsocketDocumentSession({
            documentId: documentData.id as string,
            initialDocument: documentData,
          })
        const session =
          await standaloneDocumentModule.createStandaloneDocument(
            host,
            documentData,
            {
              collaborativeDocument:
                collaborationSession.collaborativeDocument,
            },
          )

        window.__DOCUMENT_HEADER_FOOTER_COLLAB_TEST__ = {
          collaborationSessions: [collaborationSession],
          headerId,
          footerId,
          hosts: [host],
          sessions: [session],
        }
      },
      {
        documentData: imported.document,
        headerId: importedHeaderId!,
        footerId: importedFooterId!,
      },
    )
  }
  await Promise.all([mountPeer(page), mountPeer(receiverPage)])

  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = window.__DOCUMENT_HEADER_FOOTER_COLLAB_TEST__!
        return state.sessions[0]!.testDriver.getSegmentDataStream(
          state.headerId!,
        )
      }),
    )
    .toBe('哈哈哈哈哈\r\n')

  for (const peerPage of [page, receiverPage]) {
    await peerPage.getByText('插入', { exact: true }).click()
    await peerPage
      .getByRole('button', { name: '页眉页脚', exact: true })
      .click()
    await expect(
      peerPage.getByText('页眉页脚设置', { exact: true }),
    ).toBeVisible()
  }

  await page.evaluate(async () => {
    const state = window.__DOCUMENT_HEADER_FOOTER_COLLAB_TEST__!
    for (let index = 0; index < 8; index += 1) {
      await state.sessions[0]!.testDriver.insertSegmentText(
        state.headerId!,
        index,
        '2',
      )
    }
  })
  await expect
    .poll(() =>
      receiverPage.evaluate(() => {
        const state = window.__DOCUMENT_HEADER_FOOTER_COLLAB_TEST__!
        return state.sessions[0]!.testDriver.getSegmentDataStream(
          state.headerId!,
        )
      }),
    )
    .toBe('22222222哈哈哈哈哈\r\n')
  await expect
    .poll(() =>
      receiverPage.evaluate(() => {
        const state = window.__DOCUMENT_HEADER_FOOTER_COLLAB_TEST__!
        return state.sessions[0]!.testDriver.getRenderedSegmentDataStream(
          state.headerId!,
        )
      }),
    )
    .toBe('22222222哈哈哈哈哈\r\n')
  await expect
    .poll(() =>
      receiverPage.evaluate(() => {
        const state = window.__DOCUMENT_HEADER_FOOTER_COLLAB_TEST__!
        return state.sessions[0]!.testDriver.getLaidOutSegmentText(
          state.headerId!,
        )
      }),
    )
    .toContain('22222222哈哈哈哈哈')

  await page.evaluate(async () => {
    const state = window.__DOCUMENT_HEADER_FOOTER_COLLAB_TEST__!
    for (let index = 0; index < 8; index += 1) {
      await state.sessions[0]!.testDriver.insertSegmentText(
        state.footerId!,
        index,
        '3',
      )
    }
  })
  await expect
    .poll(() =>
      receiverPage.evaluate(() => {
        const state = window.__DOCUMENT_HEADER_FOOTER_COLLAB_TEST__!
        return state.sessions[0]!.testDriver.getSegmentDataStream(
          state.footerId!,
        )
      }),
    )
    .toBe('33333333喝喝喝\r\n')
  await expect
    .poll(() =>
      receiverPage.evaluate(() => {
        const state = window.__DOCUMENT_HEADER_FOOTER_COLLAB_TEST__!
        return state.sessions[0]!.testDriver.getLaidOutSegmentText(
          state.footerId!,
        )
      }),
    )
    .toContain('33333333喝喝喝')
  await expect
    .poll(() =>
      receiverPage.evaluate(() => {
        const state = window.__DOCUMENT_HEADER_FOOTER_COLLAB_TEST__!
        return state.sessions[0]!.testDriver.getRenderedSegmentDataStream(
          state.footerId!,
        )
      }),
    )
    .toBe('33333333喝喝喝\r\n')

  for (const peerPage of [page, receiverPage]) {
    await peerPage.evaluate(() => {
      const state = window.__DOCUMENT_HEADER_FOOTER_COLLAB_TEST__
      state?.sessions.forEach((session) => session.dispose())
      state?.collaborationSessions.forEach((session) => session.destroy())
      state?.hosts.forEach((host) => host.remove())
      delete window.__DOCUMENT_HEADER_FOOTER_COLLAB_TEST__
    })
  }
  await receiverContext.close()
})
