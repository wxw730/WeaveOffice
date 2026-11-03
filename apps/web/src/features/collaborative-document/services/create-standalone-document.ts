import type {
  DocumentFlavor,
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
import {
  DocSkeletonManagerService,
  DocSelectionManagerService,
  RichTextEditingMutation,
  UniverDocsPlugin,
} from '@univerjs/docs'
import {
  type IDocDrawing,
  IDocDrawingService,
  UniverDocsDrawingPlugin,
} from '@univerjs/docs-drawing'
import { UniverDocsDrawingMobileUIPlugin, UniverDocsDrawingUIPlugin } from '@univerjs/docs-drawing-ui'
import { UniverDocsFindReplacePlugin } from '@univerjs/docs-find-replace'
import {
  CreateDocTableCommand,
  DocsUIMenuSchema,
  IDocClipboardService,
  DocSelectionRenderService,
  DocTableInsertColumnRightCommand,
  DocTableInsertRowBellowCommand,
  ListOperationCommand,
  SetInlineFormatBoldCommand,
  AlignOperationCommand,
  SetParagraphNamedStyleCommand,
  UniverDocsUIPlugin,
  UniverDocsMobileUIPlugin,
} from '@univerjs/docs-ui'
import {
  getDrawingShapeKeyByDrawingSearch,
  type IDrawingSubunitMap,
  IDrawingManagerService,
  UniverDrawingPlugin,
} from '@univerjs/drawing'
import { UniverDrawingMobileUIPlugin, UniverDrawingUIPlugin } from '@univerjs/drawing-ui'
import {
  IRenderManagerService,
  UniverRenderEnginePlugin,
} from '@univerjs/engine-render'
import { UniverFindReplacePlugin } from '@univerjs/find-replace'
import {
  IFontService,
  IMenuManagerService,
  RibbonInsertGroup,
  RibbonStartGroup,
  type MenuSchemaType,
  UniverUIPlugin,
  UniverMobileUIPlugin,
} from '@univerjs/ui'
import * as Y from 'yjs'
import { type DocumentListsMetadataError, validateDocumentLists } from '@weaveoffice/shared'

import DesignZhCN from '@univerjs/design/locale/zh-CN'
import DocsUIZhCN from '@univerjs/docs-ui/locale/zh-CN'
import DocsDrawingUIZhCN from '@univerjs/docs-drawing-ui/locale/zh-CN'
import DrawingUIZhCN from '@univerjs/drawing-ui/locale/zh-CN'
import FindReplaceZhCN from '@univerjs/find-replace/locale/zh-CN'
import UIZhCN from '@univerjs/ui/locale/zh-CN'

import { createUuidV4 } from '../../../lib/random-uuid.js'
import { detectEditorUiMode, type EditorUiMode } from '../../../lib/editor-ui-mode'
import { registerWindowsFonts } from '../../../lib/univer-windows-fonts'
import { createUniverYjsDocumentAdapter } from '../adapters'
import { UniverDocumentAwarenessAdapter, type DocumentRemoteSelection } from '../adapters/univer-document-awareness-adapter'
import type { CollaborationAwareness } from '../../collaborative-sheet/collaboration/collaboration-awareness'
import type { LocalCollaborativeDocument } from '../collaboration'
import {
  createDocumentImageIoOverride,
  DOCUMENT_IMAGE_MAX_BYTES,
  materializeDocumentImageDocument,
  normalizeDocumentImageDocument,
  type DocumentImageIoService,
  type DocumentImageStorageContext,
} from '../../documents'
import { registerDocumentImagePasteUpload } from './register-document-image-paste'

import '@univerjs/docs-ui/facade'
import '@univerjs/ui/facade'

const DOCUMENT_FLAVOR_TRADITIONAL = 1 as DocumentFlavor
const OPEN_HEADER_FOOTER_PANEL_COMMAND_ID =
  'doc.command.open-header-footer-panel'

function registerHeaderFooterInsertMenu(univer: Univer): void {
  const startLayoutMenu = (
    DocsUIMenuSchema as Record<string, Record<string, MenuSchemaType>>
  )[RibbonStartGroup.LAYOUT]
  const headerFooterMenu =
    startLayoutMenu?.[OPEN_HEADER_FOOTER_PANEL_COMMAND_ID]
  if (!headerFooterMenu) return

  univer.__getInjector().get(IMenuManagerService).mergeMenu({
    [RibbonInsertGroup.MEDIA]: {
      [OPEN_HEADER_FOOTER_PANEL_COMMAND_ID]: {
        ...headerFooterMenu,
        order: 3,
        gridLayout: {
          row: 1,
          column: 4,
          rowSpan: 2,
          showLabel: true,
        },
      },
    },
  })
}

export interface StandaloneDocumentOptions {
  onMetadataError?(error: DocumentListsMetadataError): void
  uiMode?: EditorUiMode
  awareness?: CollaborationAwareness
  collaborativeDocument: LocalCollaborativeDocument
  imageStorage?: DocumentImageStorageContext
  readOnly?: boolean
  signal?: AbortSignal
}

export interface StandaloneDocumentTestDriver {
  setSelection(startOffset: number, endOffset: number, segmentId?: string, segmentPage?: number): void
  getLocalSelection(): Array<{ startOffset: number; endOffset: number }>
  getRemoteSelections(): DocumentRemoteSelection[]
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
  insertSegmentText(
    segmentId: string,
    offset: number,
    text: string,
  ): Promise<boolean>
  getDataStream(): string
  getLists(): IDocumentData['lists']
  getParagraphs(): IParagraph[]
  getTextRuns(): ITextRun[]
  getTableAnchors(): ICustomTable[]
  getTableSource(): NonNullable<IDocumentData['tableSource']>
  getCustomBlocks(): NonNullable<IDocumentData['body']>['customBlocks']
  getDrawings(): NonNullable<IDocumentData['drawings']>
  ensureHeader(): string
  ensureFooter(): string
  getSegmentDataStream(segmentId: string): string
  getRenderedSegmentDataStream(segmentId: string): string
  getLaidOutSegmentText(segmentId: string): string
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
  handleKeyboardShortcut(event: KeyboardEvent): void
  setEditingPaused(paused: boolean): Promise<void>
  dispose(): void
}

export async function createStandaloneDocument(
  container: HTMLElement,
  documentData: IDocumentData,
  options: StandaloneDocumentOptions,
): Promise<StandaloneDocumentSession> {
  options.signal?.throwIfAborted()
  validateDocumentLists(documentData.lists)
  for (const segment of [
    ...Object.values(documentData.headers ?? {}),
    ...Object.values(documentData.footers ?? {}),
  ]) validateDocumentLists(segment.lists)
  const mobile = (options.uiMode ?? detectEditorUiMode()) === 'mobile'
  container.dataset.editorUiMode = mobile ? 'mobile' : 'desktop'

  const imageDocumentData: IDocumentData = options.imageStorage
    ? materializeDocumentImageDocument(documentData, options.imageStorage)
    : normalizeDocumentImageDocument(documentData)
  const editorDocumentData: IDocumentData = {
    ...imageDocumentData,
    documentStyle: {
      ...imageDocumentData.documentStyle,
      documentFlavor:
        imageDocumentData.documentStyle?.documentFlavor ??
        DOCUMENT_FLAVOR_TRADITIONAL,
    },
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
        FindReplaceZhCN,
      ),
    },
  })
  let univerAPI: FUniver | null = null
  let editingPaused = false
  let metadataFailed = false
  let adapter: ReturnType<typeof createUniverYjsDocumentAdapter> | null = null
  let awarenessAdapter: UniverDocumentAwarenessAdapter | null = null
  let undoManager: Y.UndoManager | null = null
  let drawingManagerService: IDrawingManagerService | null = null
  let drawingInitializationTimer: ReturnType<typeof setTimeout> | null = null
  let documentImageIoService: DocumentImageIoService | null = null
  let documentImagePasteHook: IDisposable | null = null
  let disposed = false

  try {
    univer.registerPlugin(UniverRenderEnginePlugin)
    univer.registerPlugin(mobile ? UniverMobileUIPlugin : UniverUIPlugin, {
      container,
      menu: {
        [UndoCommand.id]: { hidden: true },
        [RedoCommand.id]: { hidden: true },
        // Native menu configuration applies to desktop and mobile Docs UI.
        // Keep shared text/section processing intact; only hide these entries.
        'doc.menu.breaks': { hidden: true },
        'doc.menu.insert-emoji': { hidden: true },
        // 1.0.4 fields are outside the existing product/conversion scope.
        'doc.command.update-selected-fields': { hidden: true },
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
    univer.registerPlugin(mobile ? UniverDrawingMobileUIPlugin : UniverDrawingUIPlugin)
    univer.registerPlugin(UniverDocsPlugin)
    univer.registerPlugin(UniverDocsDrawingPlugin)
    univer.registerPlugin(mobile ? UniverDocsMobileUIPlugin : UniverDocsUIPlugin, {
      footer: true,
      toc: true,
    })
    univer.registerPlugin(mobile ? UniverDocsDrawingMobileUIPlugin : UniverDocsDrawingUIPlugin)
    // Docs find/replace depends on desktop Docs/UI. It has no mobile
    // counterpart; registering it here would pull desktop plugins into mobile.
    if (!mobile) {
      univer.registerPlugin(UniverFindReplacePlugin)
      univer.registerPlugin(UniverDocsFindReplacePlugin)
    }

    univerAPI = FUniver.newAPI(univer)
    registerWindowsFonts(univer.__getInjector().get(IFontService))
    const editorDocument = univerAPI.createDocument({
      ...editorDocumentData,
      // `disabled` blocks every rich-text mutation, including remote playback.
      // Native Edit permission blocks local input while allowing collaboration.
      disabled: false,
    })
    if (options.readOnly) await editorDocument.getPermission().setReadOnly()
    if (!mobile) registerHeaderFooterInsertMenu(univer)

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
      .getDocument(documentData.id)
      ?.save()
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
      onMetadataError(error) {
        metadataFailed = true
        editingPaused = true
        drawingManagerService?.setDrawingEditable(false)
        void univerAPI?.getDocument(documentData.id)?.getPermission().setEditable(false)
        options.onMetadataError?.(error)
      },
    })
    if (options.awareness) {
      awarenessAdapter = new UniverDocumentAwarenessAdapter({
        isApplyingRemoteState: () => adapter?.isApplyingRemoteState() ?? false,
        awareness: options.awareness,
        collaborativeDocument: options.collaborativeDocument,
        documentId: documentData.id,
        renderManager: univer.__getInjector().get(IRenderManagerService),
        selectionManager: univer.__getInjector().get(DocSelectionManagerService),
        univerAPI,
      })
    }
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
        options.collaborativeDocument.headers,
        options.collaborativeDocument.footers,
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
    awarenessAdapter?.dispose()
    adapter?.dispose()
    documentImageIoService?.dispose()
    documentImageIoService = null
    univer.dispose()
    univerAPI?.dispose()
    throw error
  }

  const getDocument = () => {
    const document = univerAPI?.getDocument(documentData.id)
    if (!document) throw new Error('无法读取当前在线文档。')
    return document
  }
  const canEdit = () => !options.readOnly && !editingPaused && !metadataFailed
  const testDriver: StandaloneDocumentTestDriver = {
    setSelection(startOffset, endOffset, segmentId = '', segmentPage = 0) {
      const manager = univer.__getInjector().get(DocSelectionManagerService)
      const render = univer.__getInjector().get(IRenderManagerService).getRenderUnitById(documentData.id)
      const selectionRender = render?.with(DocSelectionRenderService)
      selectionRender?.setSegment(segmentId)
      selectionRender?.setSegmentPage(segmentId ? segmentPage : -1)
      manager.replaceDocRanges([{ startOffset, endOffset, segmentId, segmentPage,
        collapsed: startOffset === endOffset }], { unitId: documentData.id, subUnitId: documentData.id }, false)
    },
    getRemoteSelections() {
      return awarenessAdapter?.getRenderedSelections() ?? []
    },
    getLocalSelection() {
      return (univer.__getInjector().get(DocSelectionManagerService).getTextRanges(
        { unitId: documentData.id, subUnitId: documentData.id },
      ) ?? []).map(({ startOffset, endOffset }) => ({ startOffset, endOffset }))
    },
    appendText(text) {
      if (!canEdit()) return Promise.resolve(false)
      const document = getDocument()
      const insertionOffset = Math.max(
        0,
        document.getBody().dataStream.length - 2,
      )
      return Promise.resolve(document.insertText(insertionOffset, text))
    },
    applyBold(startOffset, endOffset) {
      if (!canEdit() || !univerAPI) return Promise.resolve(false)
      getDocument().setSelection(startOffset, endOffset)
      return univerAPI.executeCommand(SetInlineFormatBoldCommand.id)
    },
    applyHeading(startOffset, endOffset, heading) {
      if (!canEdit() || !univerAPI) return Promise.resolve(false)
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
      if (!canEdit() || !univerAPI) return Promise.resolve(false)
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
      if (!canEdit() || !univerAPI) return Promise.resolve(false)
      getDocument().setSelection(startOffset, endOffset)
      return univerAPI.executeCommand(AlignOperationCommand.id, {
        alignType: HorizontalAlign.CENTER,
      })
    },
    createTable(offset, rowCount, colCount) {
      if (!canEdit() || !univerAPI) return Promise.resolve(false)
      getDocument().setSelection(offset, offset)
      return univerAPI.executeCommand(CreateDocTableCommand.id, {
        rowCount,
        colCount,
      })
    },
    insertTableColumnRight(offset) {
      if (!canEdit() || !univerAPI) return Promise.resolve(false)
      getDocument().setSelection(offset, offset)
      return univerAPI.executeCommand(DocTableInsertColumnRightCommand.id)
    },
    insertTableRowBelow(offset) {
      if (!canEdit() || !univerAPI) return Promise.resolve(false)
      getDocument().setSelection(offset, offset)
      return univerAPI.executeCommand(DocTableInsertRowBellowCommand.id)
    },
    insertText(offset, text) {
      if (!canEdit()) return Promise.resolve(false)
      return Promise.resolve(getDocument().insertText(offset, text))
    },
    insertSegmentText(segmentId, offset, text) {
      if (!canEdit()) return Promise.resolve(false)
      return Promise.resolve(
        getDocument().insertText(offset, text, segmentId),
      )
    },
    getDataStream() {
      return getDocument().save().body?.dataStream ?? ''
    },
    getLists() {
      return structuredClone(getDocument().save().lists ?? {})
    },
    getParagraphs() {
      return structuredClone(
        getDocument().save().body?.paragraphs ?? [],
      )
    },
    getTextRuns() {
      return structuredClone(getDocument().save().body?.textRuns ?? [])
    },
    getTableAnchors() {
      return structuredClone(getDocument().save().body?.tables ?? [])
    },
    getTableSource() {
      return structuredClone(getDocument().save().tableSource ?? {})
    },
    getCustomBlocks() {
      return structuredClone(
        getDocument().save().body?.customBlocks ?? [],
      )
    },
    getDrawings() {
      return structuredClone(getDocument().save().drawings ?? {})
    },
    ensureHeader() {
      if (!canEdit()) return ''
      return (
        getDocument().getSection(0)?.ensureHeader() ??
        getDocument().ensurePageHeader()
      )
    },
    ensureFooter() {
      if (!canEdit()) return ''
      return (
        getDocument().getSection(0)?.ensureFooter() ??
        getDocument().ensurePageFooter()
      )
    },
    getSegmentDataStream(segmentId) {
      const snapshot = getDocument().save()
      return (
        snapshot.headers?.[segmentId]?.body.dataStream ??
        snapshot.footers?.[segmentId]?.body.dataStream ??
        ''
      )
    },
    getRenderedSegmentDataStream(segmentId) {
      const render = univer
        .__getInjector()
        .get(IRenderManagerService)
        .getRenderUnitById(documentData.id)
      return (
        render
          ?.with(DocSkeletonManagerService)
          .getViewModel()
          .getSelfOrHeaderFooterViewModel(segmentId)
          ?.getBody()?.dataStream ?? ''
      )
    },
    getLaidOutSegmentText(segmentId) {
      const render = univer
        .__getInjector()
        .get(IRenderManagerService)
        .getRenderUnitById(documentData.id)
      const skeletonData = render
        ?.with(DocSkeletonManagerService)
        .getSkeleton()
        ?.getSkeletonData()
      const segmentPages =
        skeletonData?.skeHeaders.get(segmentId) ??
        skeletonData?.skeFooters.get(segmentId)
      const page = segmentPages?.values().next().value
      if (!page) return ''
      return page.sections
        .flatMap((section) => section.columns)
        .flatMap((column) => column.lines)
        .flatMap((line) => line.divides)
        .flatMap((divide) => divide.glyphGroup)
        .map((glyph) => glyph.content)
        .join('')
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
        .getRenderUnitById(documentData.id)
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
      if (!canEdit() || !univerAPI) return ''
      const drawingId = createUuidV4()
      const snapshot = getDocument().save()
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
      if (!canEdit() || !drawingManagerService) return false
      const drawing = getDocument().save().drawings?.[drawingId]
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
      if (canEdit()) undoManager?.redo()
    },
    undo() {
      if (canEdit()) undoManager?.undo()
    },
  }

  return {
    testDriver,
    handleKeyboardShortcut(event) {
      if (disposed || !canEdit() || event.defaultPrevented || event.isComposing ||
        event.keyCode === 229 || event.altKey || !(event.ctrlKey || event.metaKey)) return
      const key = event.key.toLowerCase()
      const undo = key === 'z' && !event.shiftKey
      const redo = key === 'y' || (key === 'z' && event.shiftKey)
      if (!undo && !redo) return

      // Use this render unit's native input, not a CSS selector or layout-wide
      // focus flag: those can also match a preview or a teleported dialog input.
      const render = univer.__getInjector().get(IRenderManagerService)
        .getRenderUnitById(documentData.id)
      const input = render?.with(DocSelectionRenderService).inputElement
      if (!input || input.ownerDocument.activeElement !== input ||
        !event.composedPath().includes(input)) return

      event.preventDefault()
      event.stopImmediatePropagation()
      if (undo) undoManager?.undo()
      else undoManager?.redo()
    },
    async setEditingPaused(paused) {
      if (disposed || !univerAPI) return
      editingPaused = paused
      const editable = !options.readOnly && !paused && !metadataFailed
      await univerAPI.getDocument(documentData.id)?.getPermission().setEditable(editable)
      drawingManagerService?.setDrawingEditable(editable)
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (drawingInitializationTimer !== null) {
        clearTimeout(drawingInitializationTimer)
        drawingInitializationTimer = null
      }
      undoManager?.destroy()
      undoManager = null
      awarenessAdapter?.dispose()
      awarenessAdapter = null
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
