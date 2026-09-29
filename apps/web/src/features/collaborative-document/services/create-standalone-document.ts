import type {
  ICustomTable,
  IDocumentData,
  IDisposable,
  IParagraph,
  ITextRun,
} from '@univerjs/core'
import {
  DrawingTypeEnum,
  HorizontalAlign,
  ImageSourceType,
  JSONX,
  LocaleType,
  mergeLocales,
  NamedStyleType,
  ObjectRelativeFromH,
  ObjectRelativeFromV,
  PositionedObjectLayoutType,
  PresetListType,
  RedoCommand,
  UndoCommand,
  Univer,
  TextX,
} from '@univerjs/core'
import { FUniver } from '@univerjs/core/facade'
import { RichTextEditingMutation, UniverDocsPlugin } from '@univerjs/docs'
import {
  type IDocDrawing,
  IDocDrawingService,
  UniverDocsDrawingPlugin,
} from '@univerjs/docs-drawing'
import { UniverDocsDrawingUIPlugin } from '@univerjs/docs-drawing-ui'
import {
  CreateDocTableCommand,
  IDocClipboardService,
  DocTableInsertColumnRightCommand,
  DocTableInsertRowBellowCommand,
  HorizontalLineCommand,
  ListOperationCommand,
  SetInlineFormatBoldCommand,
  AlignOperationCommand,
  SetParagraphNamedStyleCommand,
  UniverDocsUIPlugin,
} from '@univerjs/docs-ui'
import {
  getDrawingShapeKeyByDrawingSearch,
  type IDrawingSubunitMap,
  IDrawingManagerService,
  UniverDrawingPlugin,
} from '@univerjs/drawing'
import { UniverDrawingUIPlugin } from '@univerjs/drawing-ui'
import {
  IRenderManagerService,
  UniverRenderEnginePlugin,
} from '@univerjs/engine-render'
import { UniverUIPlugin } from '@univerjs/ui'
import * as Y from 'yjs'

import DesignZhCN from '@univerjs/design/locale/zh-CN'
import DocsUIZhCN from '@univerjs/docs-ui/locale/zh-CN'
import DocsDrawingUIZhCN from '@univerjs/docs-drawing-ui/locale/zh-CN'
import DrawingUIZhCN from '@univerjs/drawing-ui/locale/zh-CN'
import UIZhCN from '@univerjs/ui/locale/zh-CN'

import '@univerjs/docs-ui/facade'
import '@univerjs/ui/facade'

import { createUuidV4 } from '../../../lib/random-uuid.js'
import { createUniverYjsDocumentAdapter } from '../adapters'
import type { LocalCollaborativeDocument } from '../collaboration'
import {
  createDocumentImageIoOverride,
  DOCUMENT_IMAGE_MAX_BYTES,
  materializeDocumentImageDrawings,
  normalizeDocumentImageDrawings,
  type DocumentImageIoService,
  type DocumentImageStorageContext,
} from '../../documents'
import { registerDocumentImagePasteUpload } from './register-document-image-paste'

export interface StandaloneDocumentOptions {
  collaborativeDocument: LocalCollaborativeDocument
  imageStorage?: DocumentImageStorageContext
  readOnly?: boolean
  signal?: AbortSignal
}

export interface StandaloneDocumentTestDriver {
  appendText(text: string): Promise<boolean>
  applyBold(startOffset: number, endOffset: number): Promise<boolean>
  applyHeading(
    startOffset: number,
    endOffset: number,
    heading: 'normal' | 'heading1',
  ): Promise<boolean>
  applyList(
    startOffset: number,
    endOffset: number,
    list: 'bullet' | 'ordered',
  ): Promise<boolean>
  centerParagraph(startOffset: number, endOffset: number): Promise<boolean>
  createTable(offset: number, rowCount: number, colCount: number): Promise<boolean>
  insertTableColumnRight(offset: number): Promise<boolean>
  insertTableRowBelow(offset: number): Promise<boolean>
  insertText(offset: number, text: string): Promise<boolean>
  getDataStream(): string
  getLists(): IDocumentData['lists']
  getParagraphs(): IParagraph[]
  getTextRuns(): ITextRun[]
  getTableAnchors(): ICustomTable[]
  getTableSource(): NonNullable<IDocumentData['tableSource']>
  getCustomBlocks(): NonNullable<IDocumentData['body']>['customBlocks']
  getDrawings(): NonNullable<IDocumentData['drawings']>
  isImageRegistered(drawingId: string): boolean
  isImageRendered(drawingId: string): boolean
  insertImage(
    offset: number,
    source: string,
    width: number,
    height: number,
  ): Promise<string>
  resizeImage(drawingId: string, width: number, height: number): Promise<boolean>
  redo(): void
  undo(): void
}

export interface StandaloneDocumentSession {
  readonly testDriver: StandaloneDocumentTestDriver
  dispose(): void
}

const unsupportedRichTextMenu = {
  [HorizontalLineCommand.id]: { hidden: true },
}

export async function createStandaloneDocument(
  container: HTMLElement,
  documentData: IDocumentData,
  options: StandaloneDocumentOptions,
): Promise<StandaloneDocumentSession> {
  options.signal?.throwIfAborted()

  const editorDocumentData: IDocumentData = {
    ...documentData,
    drawings: options.imageStorage
      ? materializeDocumentImageDrawings(
          documentData.drawings,
          options.imageStorage,
        )
      : normalizeDocumentImageDrawings(documentData.drawings),
  }

  const univer = new Univer({
    locale: LocaleType.ZH_CN,
    locales: {
      [LocaleType.ZH_CN]: mergeLocales(
        DesignZhCN,
        UIZhCN,
        DocsUIZhCN,
        DocsDrawingUIZhCN,
        DrawingUIZhCN,
      ),
    },
  })
  let univerAPI: FUniver | null = null
  let adapter: ReturnType<typeof createUniverYjsDocumentAdapter> | null = null
  let undoManager: Y.UndoManager | null = null
  let drawingManagerService: IDrawingManagerService | null = null
  let drawingInitializationTimer: ReturnType<typeof setTimeout> | null = null
  let documentImageIoService: DocumentImageIoService | null = null
  let documentImagePasteHook: IDisposable | null = null
  let disposed = false

  try {
    univer.registerPlugin(UniverRenderEnginePlugin)
    univer.registerPlugin(UniverUIPlugin, {
      container,
      menu: {
        [UndoCommand.id]: { hidden: true },
        [RedoCommand.id]: { hidden: true },
      },
    })
    const imageIoOverride = options.imageStorage
      ? createDocumentImageIoOverride(options.imageStorage)
      : undefined
    documentImageIoService = imageIoOverride?.imageIoService ?? null
    univer.registerPlugin(UniverDrawingPlugin, {
      allowImageSize: DOCUMENT_IMAGE_MAX_BYTES,
      override: imageIoOverride?.override,
    })
    univer.registerPlugin(UniverDrawingUIPlugin)
    univer.registerPlugin(UniverDocsPlugin)
    univer.registerPlugin(UniverDocsDrawingPlugin)
    univer.registerPlugin(UniverDocsUIPlugin, {
      footer: true,
      menu: unsupportedRichTextMenu,
    })
    univer.registerPlugin(UniverDocsDrawingUIPlugin)

    univerAPI = FUniver.newAPI(univer)
    univerAPI.createUniverDoc({
      ...editorDocumentData,
      disabled: options.readOnly,
    })

    if (documentImageIoService) {
      documentImagePasteHook = registerDocumentImagePasteUpload(
        univer.__getInjector().get(IDocClipboardService),
        documentImageIoService,
      )
    }

    drawingManagerService = univer
      .__getInjector()
      .get(IDrawingManagerService)
    const docDrawingService = univer
      .__getInjector()
      .get(IDocDrawingService)
    const initialSnapshot = univerAPI
      .getUniverDoc(documentData.id)
      ?.getSnapshot()
    const initialDrawings = structuredClone(
      initialSnapshot?.drawings ?? {},
    ) as Record<string, IDocDrawing>
    const initialDrawingMap: IDrawingSubunitMap<IDocDrawing> = {
      [documentData.id]: {
        data: initialDrawings,
        order: [...(initialSnapshot?.drawingsOrder ?? [])],
      },
    }
    drawingManagerService.registerDrawingData(
      documentData.id,
      initialDrawingMap,
    )
    docDrawingService.registerDrawingData(documentData.id, initialDrawingMap)
    if (options.readOnly) drawingManagerService.setDrawingEditable(false)

    adapter = createUniverYjsDocumentAdapter({
      collaborativeDocument: options.collaborativeDocument,
      documentId: documentData.id,
      drawingManagerService,
      imageStorage: options.imageStorage,
      univerAPI,
    })
    // Docs Drawing UI wires its image renderer during the rendered lifecycle.
    // Re-announce initial drawings after those listeners are ready so images
    // restored from persistence are painted as well as newly inserted images.
    drawingInitializationTimer = setTimeout(() => {
      drawingInitializationTimer = null
      if (!disposed) {
        drawingManagerService?.initializeNotification(documentData.id)
      }
    }, 100)
    undoManager = new Y.UndoManager(
      [
        options.collaborativeDocument.content,
        options.collaborativeDocument.properties,
        options.collaborativeDocument.tables,
        options.collaborativeDocument.drawings,
        options.collaborativeDocument.drawingOrder,
      ],
      {
        trackedOrigins: new Set([adapter.getTransactionOrigin()]),
      },
    )
    options.signal?.throwIfAborted()
  } catch (error) {
    disposed = true
    if (drawingInitializationTimer !== null) {
      clearTimeout(drawingInitializationTimer)
      drawingInitializationTimer = null
    }
    undoManager?.destroy()
    adapter?.dispose()
    documentImageIoService?.dispose()
    documentImageIoService = null
    univer.dispose()
    univerAPI?.dispose()
    throw error
  }

  const getDocument = () => {
    const document = univerAPI?.getUniverDoc(documentData.id)
    if (!document) throw new Error('无法读取当前在线文档。')
    return document
  }
  const testDriver: StandaloneDocumentTestDriver = {
    appendText(text) {
      if (options.readOnly) return Promise.resolve(false)
      return getDocument().appendText(text)
    },
    applyBold(startOffset, endOffset) {
      if (options.readOnly || !univerAPI) return Promise.resolve(false)
      getDocument().setSelection(startOffset, endOffset)
      return univerAPI.executeCommand(SetInlineFormatBoldCommand.id)
    },
    applyHeading(startOffset, endOffset, heading) {
      if (options.readOnly || !univerAPI) return Promise.resolve(false)
      return univerAPI.executeCommand(SetParagraphNamedStyleCommand.id, {
        value:
          heading === 'heading1'
            ? NamedStyleType.HEADING_1
            : NamedStyleType.NORMAL_TEXT,
        textRanges: [
          {
            startOffset,
            endOffset,
            collapsed: startOffset === endOffset,
          },
        ],
      })
    },
    applyList(startOffset, endOffset, list) {
      if (options.readOnly || !univerAPI) return Promise.resolve(false)
      return univerAPI.executeCommand(ListOperationCommand.id, {
        listType:
          list === 'bullet'
            ? PresetListType.BULLET_LIST
            : PresetListType.ORDER_LIST,
        docRange: [
          {
            startOffset,
            endOffset,
            collapsed: startOffset === endOffset,
          },
        ],
      })
    },
    centerParagraph(startOffset, endOffset) {
      if (options.readOnly || !univerAPI) return Promise.resolve(false)
      getDocument().setSelection(startOffset, endOffset)
      return univerAPI.executeCommand(AlignOperationCommand.id, {
        alignType: HorizontalAlign.CENTER,
      })
    },
    createTable(offset, rowCount, colCount) {
      if (options.readOnly || !univerAPI) return Promise.resolve(false)
      getDocument().setSelection(offset, offset)
      return univerAPI.executeCommand(CreateDocTableCommand.id, {
        rowCount,
        colCount,
      })
    },
    insertTableColumnRight(offset) {
      if (options.readOnly || !univerAPI) return Promise.resolve(false)
      getDocument().setSelection(offset, offset)
      return univerAPI.executeCommand(DocTableInsertColumnRightCommand.id)
    },
    insertTableRowBelow(offset) {
      if (options.readOnly || !univerAPI) return Promise.resolve(false)
      getDocument().setSelection(offset, offset)
      return univerAPI.executeCommand(DocTableInsertRowBellowCommand.id)
    },
    insertText(offset, text) {
      if (options.readOnly) return Promise.resolve(false)
      return getDocument().insertText(text, {
        startOffset: offset,
        endOffset: offset,
      })
    },
    getDataStream() {
      return getDocument().getSnapshot().body?.dataStream ?? ''
    },
    getLists() {
      return structuredClone(getDocument().getSnapshot().lists ?? {})
    },
    getParagraphs() {
      return structuredClone(
        getDocument().getSnapshot().body?.paragraphs ?? [],
      )
    },
    getTextRuns() {
      return structuredClone(getDocument().getSnapshot().body?.textRuns ?? [])
    },
    getTableAnchors() {
      return structuredClone(getDocument().getSnapshot().body?.tables ?? [])
    },
    getTableSource() {
      return structuredClone(getDocument().getSnapshot().tableSource ?? {})
    },
    getCustomBlocks() {
      return structuredClone(
        getDocument().getSnapshot().body?.customBlocks ?? [],
      )
    },
    getDrawings() {
      return structuredClone(getDocument().getSnapshot().drawings ?? {})
    },
    isImageRegistered(drawingId) {
      return Boolean(
        drawingManagerService?.getDrawingData(
          documentData.id,
          documentData.id,
        )[drawingId],
      )
    },
    isImageRendered(drawingId) {
      const render = univer
        .__getInjector()
        .get(IRenderManagerService)
        .getRenderById(documentData.id)
      return Boolean(
        render?.scene.getObject(
          getDrawingShapeKeyByDrawingSearch({
            unitId: documentData.id,
            subUnitId: documentData.id,
            drawingId,
          }),
        ),
      )
    },
    async insertImage(offset, source, width, height) {
      if (options.readOnly || !univerAPI) return ''
      const drawingId = createUuidV4()
      const snapshot = getDocument().getSnapshot()
      const drawing = {
        drawingId,
        title: '',
        description: '',
        imageSourceType: ImageSourceType.BASE64,
        source,
        drawingType: DrawingTypeEnum.DRAWING_IMAGE,
        unitId: documentData.id,
        subUnitId: documentData.id,
        transform: { width, height, angle: 0 },
        docTransform: {
          size: { width, height },
          angle: 0,
          positionH: {
            relativeFrom: ObjectRelativeFromH.CHARACTER,
            posOffset: 0,
          },
          positionV: {
            relativeFrom: ObjectRelativeFromV.LINE,
            posOffset: 0,
          },
        },
        layoutType: PositionedObjectLayoutType.INLINE,
      }
      const textX = new TextX()
      if (offset > 0) textX.retain(offset)
      textX.insert(1, {
        dataStream: '\b',
        customBlocks: [{ startIndex: 0, blockId: drawingId, blockType: 0 }],
      })
      const jsonX = JSONX.getInstance()
      const textAction = jsonX.editOp(textX.serialize(), ['body'])
      const drawingAction = jsonX.insertOp(
        ['drawings', drawingId],
        drawing,
      )
      const orderAction = jsonX.insertOp(
        ['drawingsOrder', snapshot.drawingsOrder?.length ?? 0],
        drawingId,
      )
      const actions = JSONX.compose(
        JSONX.compose(textAction, drawingAction),
        orderAction,
      )
      const inserted = await univerAPI.executeCommand(
        RichTextEditingMutation.id,
        {
          unitId: documentData.id,
          actions,
          textRanges: [
            {
              startOffset: offset + 1,
              endOffset: offset + 1,
              collapsed: true,
            },
          ],
        },
      )
      return inserted ? drawingId : ''
    },
    async resizeImage(drawingId, width, height) {
      if (options.readOnly || !drawingManagerService) return false
      const drawing = getDocument().getSnapshot().drawings?.[drawingId]
      if (!drawing) return false
      const resizedDrawing = {
        ...structuredClone(drawing),
        transform: {
          ...structuredClone(drawing.transform),
          width,
          height,
        },
        docTransform: {
          ...structuredClone(drawing.docTransform),
          size: { width, height },
        },
      }
      drawingManagerService.featurePluginUpdateNotification([resizedDrawing])
      await Promise.resolve()
      return true
    },
    redo() {
      if (!options.readOnly) undoManager?.redo()
    },
    undo() {
      if (!options.readOnly) undoManager?.undo()
    },
  }

  return {
    testDriver,
    dispose() {
      if (disposed) return
      disposed = true
      if (drawingInitializationTimer !== null) {
        clearTimeout(drawingInitializationTimer)
        drawingInitializationTimer = null
      }
      undoManager?.destroy()
      undoManager = null
      adapter?.dispose()
      adapter = null
      documentImagePasteHook?.dispose()
      documentImagePasteHook = null
      documentImageIoService?.dispose()
      documentImageIoService = null
      try {
        univer.dispose()
      } finally {
        univerAPI?.dispose()
        univerAPI = null
      }
    },
  }
}
