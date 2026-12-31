import type {
  DocumentDataModel,
  IDisposable,
  IFreeze,
  IStyleData,
  IWorkbookData,
} from '@univerjs/core'
import {
  IAuthzIoService,
  ICommandService,
  IContextService,
  IPermissionService,
  DOCS_NORMAL_EDITOR_UNIT_ID_KEY,
  IUniverInstanceService,
  IUndoRedoService,
  UniverInstanceType,
  ImageSourceType,
  LocaleType,
  mergeLocales,
  Univer,
  UserManagerService,
} from '@univerjs/core'
import { FUniver } from '@univerjs/core/facade'
import { MessageType } from '@univerjs/design'
import { UniverDocsPlugin } from '@univerjs/docs'
import { ReplaceTextRunsCommand, UniverDocsMobileUIPlugin, UniverDocsUIPlugin } from '@univerjs/docs-ui'
import {
  getDrawingShapeKeyByDrawingSearch,
  IDrawingManagerService,
  UniverDrawingPlugin,
} from '@univerjs/drawing'
import { UniverDrawingMobileUIPlugin, UniverDrawingUIPlugin } from '@univerjs/drawing-ui'
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula'
import {
  DeviceInputEventType,
  IRenderManagerService,
  UniverRenderEnginePlugin,
} from '@univerjs/engine-render'
import { UniverFindReplaceMobileUIPlugin, UniverFindReplacePlugin } from '@univerjs/find-replace'
import {
  DeleteRangeProtectionCommand,
  RangeProtectionRuleModel,
  ReorderRangeMutation,
  MoveRowsMutation,
  MoveColsMutation,
  MoveRangeCommand,
  AUTO_FILL_APPLY_TYPE,
  SELECTIONS_ENABLED,
  SheetInterceptorService,
  SheetPermissionInitController,
  UniverSheetsPlugin,
  WorksheetProtectionRuleModel,
} from '@univerjs/sheets'
import {
  ISheetDrawingService,
  UniverSheetsDrawingPlugin,
} from '@univerjs/sheets-drawing'
import { UniverSheetsDrawingMobileUIPlugin, UniverSheetsDrawingUIPlugin } from '@univerjs/sheets-drawing-ui'
import {
  AddCfCommand,
  CFNumberOperator,
  CFRuleType,
  CFSubRuleType,
  ConditionalFormattingRuleModel,
  DeleteConditionalRuleMutation,
  MoveConditionalRuleMutation,
  UniverSheetsConditionalFormattingPlugin,
} from '@univerjs/sheets-conditional-formatting'
import {
  AddDataBarConditionalRuleCommand,
  AddIconSetConditionalRuleCommand,
  UniverSheetsConditionalFormattingUIPlugin,
  UniverSheetsConditionalFormattingMobileUIPlugin,
} from '@univerjs/sheets-conditional-formatting-ui'
import { UniverSheetsDataValidationPlugin } from '@univerjs/sheets-data-validation'
import { UniverSheetsDataValidationMobileUIPlugin, UniverSheetsDataValidationUIPlugin } from '@univerjs/sheets-data-validation-ui'
import {
  SheetsFilterSyncController,
  UniverSheetsFilterPlugin,
} from '@univerjs/sheets-filter'
import { UniverSheetsFilterMobileUIPlugin, UniverSheetsFilterUIPlugin } from '@univerjs/sheets-filter-ui'
import {
  SheetsFindReplaceController,
  UniverSheetsFindReplacePlugin,
  UniverSheetsFindReplaceMobileUIPlugin,
} from '@univerjs/sheets-find-replace'
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula'
import { UniverSheetsFormulaMobileUIPlugin, UniverSheetsFormulaUIPlugin } from '@univerjs/sheets-formula-ui'
import { UniverSheetsNotePlugin } from '@univerjs/sheets-note'
import { UniverSheetsNoteUIPlugin } from '@univerjs/sheets-note-ui'
import { UniverSheetsNumfmtPlugin } from '@univerjs/sheets-numfmt'
import { UniverSheetsNumfmtMobileUIPlugin, UniverSheetsNumfmtUIPlugin } from '@univerjs/sheets-numfmt-ui'
import {
  SortRangeCommand,
  SortType,
  UniverSheetsSortPlugin,
} from '@univerjs/sheets-sort'
import { UniverSheetsSortMobileUIPlugin, UniverSheetsSortUIPlugin } from '@univerjs/sheets-sort-ui'
import {
  AddRangeProtectionFromToolbarCommand,
  IEditorBridgeService,
  ISheetSelectionRenderService,
  ISheetClipboardService,
  COPY_TYPE,
  SheetPermissionOpenPanelOperation,
  SheetScrollManagerService,
  SheetSkeletonManagerService,
  type SheetSelectionRenderService,
  UniverSheetsUIPlugin,
  UniverSheetsMobileUIPlugin,
} from '@univerjs/sheets-ui'
import { IFontService, IMessageService, KeyCode, UniverMobileUIPlugin, UniverUIPlugin } from '@univerjs/ui'
import { UniverVue3AdapterPlugin } from '@univerjs/ui-adapter-vue3'
import * as Y from 'yjs'

import DesignZhCN from '@univerjs/design/locale/zh-CN'
import DocsUIZhCN from '@univerjs/docs-ui/locale/zh-CN'
import DrawingUIZhCN from '@univerjs/drawing-ui/locale/zh-CN'
import FindReplaceZhCN from '@univerjs/find-replace/locale/zh-CN'
import SheetsZhCN from '@univerjs/sheets/locale/zh-CN'
import DataValidationZhCN from '@univerjs/data-validation/locale/zh-CN'
import SheetsConditionalFormattingUIZhCN from '@univerjs/sheets-conditional-formatting-ui/locale/zh-CN'
import SheetsDataValidationZhCN from '@univerjs/sheets-data-validation/locale/zh-CN'
import SheetsDataValidationUIZhCN from '@univerjs/sheets-data-validation-ui/locale/zh-CN'
import SheetsDrawingUIZhCN from '@univerjs/sheets-drawing-ui/locale/zh-CN'
import SheetsFilterZhCN from '@univerjs/sheets-filter/locale/zh-CN'
import SheetsFilterUIZhCN from '@univerjs/sheets-filter-ui/locale/zh-CN'
import SheetsFormulaUIZhCN from '@univerjs/sheets-formula-ui/locale/zh-CN'
import SheetsNoteUIZhCN from '@univerjs/sheets-note-ui/locale/zh-CN'
import SheetsNumfmtUIZhCN from '@univerjs/sheets-numfmt-ui/locale/zh-CN'
import SheetsSortUIZhCN from '@univerjs/sheets-sort-ui/locale/zh-CN'
import SheetsUIZhCN from '@univerjs/sheets-ui/locale/zh-CN'
import UIZhCN from '@univerjs/ui/locale/zh-CN'

import '@univerjs/sheets/facade'
import '@univerjs/sheets-conditional-formatting/facade'
import '@univerjs/sheets-data-validation/facade'
import '@univerjs/sheets-drawing/facade'
import '@univerjs/sheets-drawing-ui/facade'
import '@univerjs/sheets-filter/facade'
import '@univerjs/sheets-formula/facade'
import '@univerjs/sheets-note/facade'
import '@univerjs/sheets-numfmt/facade'
import '@univerjs/sheets-sort/facade'
import '@univerjs/sheets-ui/facade'
import '@univerjs/ui/facade'

import {
  createUniverYjsAdapter,
  createUniverYjsConditionalFormattingAdapter,
  createUniverYjsDataValidationAdapter,
  createUniverYjsDimensionAdapter,
  createUniverYjsDrawingAdapter,
  createUniverYjsFilterAdapter,
  createUniverYjsFreezeAdapter,
  createUniverYjsMergeAdapter,
  createUniverYjsNoteAdapter,
  createUniverYjsPermissionAdapter,
  createUniverYjsRemoteApplyGuard,
  createUniverYjsSortAdapter,
  createUniverYjsStructureAdapter,
  createUniverYjsUndoRedoAdapter,
  createUniverYjsVisibilityAdapter,
  createUniverYjsWorksheetAdapter,
  type UniverYjsAdapter,
  type UniverYjsConditionalFormattingAdapter,
  type UniverYjsDataValidationAdapter,
  type UniverYjsDimensionAdapter,
  type UniverYjsDrawingAdapter,
  type UniverYjsFilterAdapter,
  type UniverYjsFreezeAdapter,
  type UniverYjsMergeAdapter,
  type UniverYjsNoteAdapter,
  type UniverYjsPermissionAdapter,
  WeaveOfficeSpreadsheetAuthzService,
  type UniverYjsSortAdapter,
  type UniverYjsStructureAdapter,
  type UniverYjsUndoRedoAdapter,
  type UniverYjsVisibilityAdapter,
  type UniverYjsWorksheetAdapter,
} from '../adapters'
import { UniverCellEditLockAdapter } from '../adapters/univer-cell-edit-lock-adapter'
import { UniverEditingPresenceAdapter } from '../adapters/univer-editing-presence-adapter'
import type {
  CollaborationAwareness,
  CollaborationUserIdentity,
  CollaborativeSpreadsheetNote,
  CollaborativeUndoManager,
  LocalCollaborativeWorkbook,
} from '../collaboration'
import { createCollaborativeUndoManager } from '../collaboration'
import { createUuidV4 } from '../collaboration/random-uuid'
import {
  createDocumentImageIoOverride,
  DOCUMENT_IMAGE_MAX_BYTES,
  listDocumentMembers,
  type DocumentImageStorageContext,
  type DocumentImageIoService,
} from '../../documents'
import { createSpreadsheetPermissionUserSelector } from '../components/spreadsheet-permission-user-selector'
import { resolveSpreadsheetReadOnlyPolicy } from './spreadsheet-read-only-policy'
import { detectEditorUiMode, type EditorUiMode } from '../../../lib/editor-ui-mode'
import { registerWindowsFonts } from '../../../lib/univer-windows-fonts'
import { trackUncommittedCellEdit } from './uncommitted-cell-edit'
import { EmployeeRowProtectionController } from './employee-row-protection-controller'
import { installMobileSheetImages } from './mobile-sheet-images'

export interface StandaloneSpreadsheetSession {
  startCellEditing(): void
  readonly testDriver: StandaloneSpreadsheetTestDriver
  readonly employeeProtection?: EmployeeRowProtectionController
  setEditingPaused(paused: boolean): void
  commitPendingEdits(): Promise<void>
  hasUncommittedEdits(): boolean
  discardPendingEdits(): Promise<boolean>
  setLeavePromptVisible(visible: boolean): void
  dispose(): void
}

export interface SpreadsheetNoteSnapshot {
  content: string
  height: number
  id: string
  width: number
}

export interface SpreadsheetDataValidationSnapshot {
  type: string
  operator?: string
  formula1?: string
  formula2?: string
}

export interface SpreadsheetConditionalFormattingSnapshot {
  cfId: string
  priority: number
  stopIfTrue: boolean
  ranges: SpreadsheetRangeSnapshot[]
  subType?: string
  type: string
}

export interface StandaloneSpreadsheetTestDriver {
  undoShared(): void
  redoShared(): void
  stopUndoCapturing(): void
  moveRows(sheetId: string, index: number, count: number, target: number): void
  moveColumns(sheetId: string, index: number, count: number, target: number): void
  hideSheet(sheetId: string): void
  showSheet(sheetId: string): void
  setTabColor(sheetId: string, color: string): void
  getSheetConfig(sheetId: string): { hidden: number; tabColor: string }
  autoFill(sheetId: string, source: SpreadsheetRangeSnapshot, target: SpreadsheetRangeSnapshot, type?: 'COPY' | 'SERIES' | 'ONLY_FORMAT' | 'NO_FORMAT'): Promise<boolean>
  moveRange(sourceSheetId: string, source: SpreadsheetRangeSnapshot, targetSheetId: string, target: SpreadsheetRangeSnapshot): Promise<boolean>
  copyRange(sourceSheetId: string, source: SpreadsheetRangeSnapshot, targetSheetId: string, target: SpreadsheetRangeSnapshot, pasteType?: string, cut?: boolean): Promise<boolean>
  duplicateSheet(sheetId: string): string
  applyRangeStyle(
    sheetId: string,
    row: number,
    column: number,
    rowCount: number,
    columnCount: number,
  ): void
  cancelFreeze(sheetId: string): void
  deleteColumns(sheetId: string, column: number, count: number): void
  deleteRows(sheetId: string, row: number, count: number): void
  deleteSheet(sheetId: string): boolean
  getActiveSheetId(): string
  getCellFormula(sheetId: string, row: number, column: number): string
  getCollaborativeCellFormula(
    sheetId: string,
    row: number,
    column: number,
  ): string
  getCollaborationStateVector(): string
  getCellDisplayValue(sheetId: string, row: number, column: number): string
  getCellWrap(sheetId: string, row: number, column: number): boolean
  getCellValue(
    sheetId: string,
    row: number,
    column: number,
  ): string | number | boolean | null
  getCellStyleData(
    sheetId: string,
    row: number,
    column: number,
  ): IStyleData | null
  getCollaborationStorageMetrics(
    sheetId: string,
  ): SpreadsheetCollaborationStorageMetrics
  getSheetIds(): string[]
  getSheetNames(): string[]
  getColumnCount(sheetId: string): number
  getColumnVisible(sheetId: string, column: number): boolean
  getColumnWidth(sheetId: string, column: number): number
  getFreeze(sheetId: string): IFreeze
  getFilteredOutRows(sheetId: string): number[]
  getSharedFilterMode(): boolean
  getSharedFilterModeSwitchVisible(): boolean
  getSharedFilterRange(sheetId: string): SpreadsheetRangeSnapshot | null
  getMergedRanges(sheetId: string): SpreadsheetRangeSnapshot[]
  getPermissionRules(): import('../adapters').SpreadsheetPermissionRuleSnapshot[]
  getCellRenderRect(sheetId: string, row: number, column: number): { x: number; y: number; width: number; height: number }
  getCellEditable(sheetId: string, row: number, column: number): boolean
  getCellViewable(sheetId: string, row: number, column: number): boolean
  getNote(
    sheetId: string,
    row: number,
    column: number,
  ): SpreadsheetNoteSnapshot | null
  getCollaborativeNote(
    sheetId: string,
    row: number,
    column: number,
  ): CollaborativeSpreadsheetNote | null
  getDataValidation(
    sheetId: string,
    row: number,
    column: number,
  ): SpreadsheetDataValidationSnapshot | null
  getConditionalFormattingRules(
    sheetId: string,
  ): SpreadsheetConditionalFormattingSnapshot[]
  getRowCount(sheetId: string): number
  getRowHeight(sheetId: string, row: number): number
  getRowVisible(sheetId: string, row: number): boolean
  getScrollPosition(sheetId: string): SpreadsheetScrollPosition
  getSelectionControlCount(): number
  isSelectionDisabled(): boolean
  hideColumns(sheetId: string, column: number, count: number): void
  hideRows(sheetId: string, row: number, count: number): void
  insertColumns(sheetId: string, column: number, count: number): void
  insertRows(sheetId: string, row: number, count: number): void
  createOrUpdateNote(
    sheetId: string,
    row: number,
    column: number,
    content: string,
    width?: number,
    height?: number,
  ): void
  deleteNote(sheetId: string, row: number, column: number): void
  insertFloatingImage(
    sheetId: string,
    row: number,
    column: number,
    width: number,
    height: number,
  ): Promise<string>
  insertSheet(name: string): string
  createSharedFilter(
    sheetId: string,
    row: number,
    column: number,
    rowCount: number,
    columnCount: number,
  ): void
  mergeCells(
    sheetId: string,
    row: number,
    column: number,
    rowCount: number,
    columnCount: number,
  ): void
  deletePermissionRule(permissionId: string): Promise<boolean>
  openPermissionPanel(): Promise<boolean>
  openPermissionRule(permissionId: string): Promise<boolean>
  moveSheet(sheetId: string, index: number): void
  renameSheet(sheetId: string, name: string): void
  removeSharedFilter(sheetId: string): void
  setActiveSheet(sheetId: string): void
  setColumnWidth(sheetId: string, column: number, width: number, count?: number): void
  setFreeze(sheetId: string, freeze: IFreeze): void
  setFloatingImageSize(
    sheetId: string,
    drawingId: string,
    width: number,
    height: number,
  ): Promise<boolean>
  moveFloatingImage(
    sheetId: string,
    drawingId: string,
    row: number,
    column: number,
  ): Promise<boolean>
  removeFloatingImage(sheetId: string, drawingId: string): boolean
  getFloatingImageLayout(sheetId: string, drawingId: string): {
    model: { left: number; top: number; width: number; height: number }
    rendered: { left: number; top: number; width: number; height: number } | null
    anchorType: string | undefined
  } | null
  setRowHeight(sheetId: string, row: number, height: number, count?: number): void
  setSharedFilterMode(enabled: boolean): void
  setSharedFilterValues(
    sheetId: string,
    column: number,
    values: string[],
    includeBlank?: boolean,
  ): void
  sortRange(
    sheetId: string,
    row: number,
    column: number,
    rowCount: number,
    columnCount: number,
    sortColumn: number,
    ascending: boolean,
    hasTitle?: boolean,
  ): void
  setCellValue(
    sheetId: string,
    row: number,
    column: number,
    value: string | number | boolean,
  ): void
  setCellValues(
    sheetId: string,
    row: number,
    column: number,
    values: Array<Array<string | number | boolean>>,
  ): void
  setCheckboxDataValidation(
    sheetId: string,
    row: number,
    column: number,
    checkedValue?: string,
    uncheckedValue?: string,
  ): void
  setListDataValidation(
    sheetId: string,
    row: number,
    column: number,
    values: string[],
    multiple?: boolean,
  ): void
  clearDataValidation(sheetId: string, row: number, column: number): void
  setNumberConditionalFormatting(
    sheetId: string,
    row: number,
    column: number,
    rowCount: number,
    columnCount: number,
    threshold: number,
  ): string
  deleteConditionalFormatting(sheetId: string, cfId: string): void
  moveConditionalFormattingToTop(sheetId: string, cfId: string): void
  setCellWrap(
    sheetId: string,
    row: number,
    column: number,
    enabled: boolean,
  ): void
  showColumns(sheetId: string, column: number, count: number): void
  showRows(sheetId: string, row: number, count: number): void
  getFloatingImages(sheetId: string): SpreadsheetFloatingImageSnapshot[]
  unmergeCells(
    sheetId: string,
    row: number,
    column: number,
    rowCount: number,
    columnCount: number,
  ): void
}

export interface SpreadsheetFloatingImageSnapshot {
  drawingId: string
  height: number
  width: number
}

export interface SpreadsheetRangeSnapshot {
  startRow: number
  endRow: number
  startColumn: number
  endColumn: number
}

export interface SpreadsheetScrollPosition {
  offsetX: number
  offsetY: number
  sheetViewStartColumn: number
  sheetViewStartRow: number
}

export interface SpreadsheetCollaborationStorageMetrics {
  cellRecords: number
  styleCatalogEntries: number
  styleReferenceCells: number
}

export interface StandaloneSpreadsheetOptions {
  onCellEditingChange?(editing: boolean): void
  onUncommittedEditChange?(dirty: boolean): void
  uiMode?: EditorUiMode
  allowCopyInReadOnly?: boolean
  canManagePermissions?: boolean
  collaborativeWorkbook?: LocalCollaborativeWorkbook
  collaborationAwareness?: CollaborationAwareness
  documentId?: string
  imageStorage?: DocumentImageStorageContext
  readOnly?: boolean
  suppressReadOnlyPermissionDialogs?: boolean
  signal?: AbortSignal
  user?: CollaborationUserIdentity
  viewAllProtectedRanges?: boolean
}

export async function createStandaloneSpreadsheet(
  container: HTMLElement,
  workbookData: IWorkbookData,
  options: StandaloneSpreadsheetOptions,
): Promise<StandaloneSpreadsheetSession> {
  options.signal?.throwIfAborted()
  const mobile = (options.uiMode ?? detectEditorUiMode()) === 'mobile'
  container.dataset.editorUiMode = mobile ? 'mobile' : 'desktop'

  const zhCNLocale = mergeLocales(
    DesignZhCN,
    UIZhCN,
    DocsUIZhCN,
    DrawingUIZhCN,
    FindReplaceZhCN,
    SheetsZhCN,
    SheetsDrawingUIZhCN,
    DataValidationZhCN,
    SheetsDataValidationZhCN,
    SheetsDataValidationUIZhCN,
    SheetsConditionalFormattingUIZhCN,
    SheetsFilterZhCN,
    SheetsFilterUIZhCN,
    SheetsUIZhCN,
    SheetsFormulaUIZhCN,
    SheetsNoteUIZhCN,
    SheetsNumfmtUIZhCN,
    SheetsSortUIZhCN,
  )

  const documentRole = options.canManagePermissions
    ? 'owner'
    : options.readOnly
      ? 'viewer'
      : 'editor'
  const readOnlyPolicy = resolveSpreadsheetReadOnlyPolicy(options)
  const authzService = new WeaveOfficeSpreadsheetAuthzService({
    allowCopy: readOnlyPolicy.allowCopy,
    canManage: options.canManagePermissions === true,
    currentUserId: options.user?.id,
    documentRole,
    unitId: workbookData.id,
    viewAllProtectedRanges: options.viewAllProtectedRanges,
  })
  if (options.user) {
    authzService.setKnownMembers([
      {
        userName: options.user.name,
        id: options.user.id,
        role: documentRole,
      },
    ])
  }

  const univer = new Univer({
    locale: LocaleType.ZH_CN,
    locales: {
      [LocaleType.ZH_CN]: zhCNLocale,
    },
    override: [[IAuthzIoService, { useValue: authzService }]],
  })

  let univerAPI: FUniver | null = null
  let pendingEdit: ReturnType<typeof trackUncommittedCellEdit> | undefined
  let editingPaused = false
  let editorVisibility: { unsubscribe(): void } | undefined
  let employeeProtection: EmployeeRowProtectionController | null = null
  let adapter: UniverYjsAdapter | null = null
  let conditionalFormattingAdapter: UniverYjsConditionalFormattingAdapter | null =
    null
  let dataValidationAdapter: UniverYjsDataValidationAdapter | null = null
  let dimensionAdapter: UniverYjsDimensionAdapter | null = null
  let drawingAdapter: UniverYjsDrawingAdapter | null = null
  let filterAdapter: UniverYjsFilterAdapter | null = null
  let freezeAdapter: UniverYjsFreezeAdapter | null = null
  let mergeAdapter: UniverYjsMergeAdapter | null = null
  let noteAdapter: UniverYjsNoteAdapter | null = null
  let permissionAdapter: UniverYjsPermissionAdapter | null = null
  let permissionPanelOpenSubscription: IDisposable | null = null
  let permissionMembersRequest: ReturnType<typeof listDocumentMembers> | null =
    null
  let sortAdapter: UniverYjsSortAdapter | null = null
  let structureAdapter: UniverYjsStructureAdapter | null = null
  let visibilityAdapter: UniverYjsVisibilityAdapter | null = null
  let worksheetAdapter: UniverYjsWorksheetAdapter | null = null
  let editingPresenceAdapter: UniverEditingPresenceAdapter | null = null
  let cellEditLockAdapter: UniverCellEditLockAdapter | null = null
  let collaborativeUndoManager: CollaborativeUndoManager | null = null
  let undoRedoAdapter: UniverYjsUndoRedoAdapter | null = null
  let readonlySelectionSubscription: { unsubscribe(): void } | null = null
  let sheetDrawingService: ISheetDrawingService | null = null
  let mobileImages: IDisposable | undefined
  let documentImageIoService: DocumentImageIoService | null = null

  const clearReadonlySelectionSubscription = (): void => {
    const subscription = readonlySelectionSubscription
    subscription?.unsubscribe()
    readonlySelectionSubscription = null
  }

  type SelectionRenderService = ISheetSelectionRenderService &
    Pick<
      SheetSelectionRenderService,
      'isSelectionDisabled'
    >

  const getSelectionRenderService = (): SelectionRenderService | undefined => {
    const renderManager = univer.__getInjector().get(IRenderManagerService)
    const render = renderManager.getRenderUnitById(workbookData.id)

    if (!render) {
      return undefined
    }

    try {
      return render.with(ISheetSelectionRenderService) as SelectionRenderService
    } catch {
      return undefined
    }
  }

  const disableReadOnlySelection = async (): Promise<void> => {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      options.signal?.throwIfAborted()
      const selectionRenderService = getSelectionRenderService()

      if (selectionRenderService) {
        // The mobile renderer has no desktop-only disableSelection() method.
        // Keep the public selection state without calling a desktop-only API.
        // Mobile readonly also retains the detail component's interaction guards.
        univer.__getInjector().get(IContextService).setContextValue(SELECTIONS_ENABLED, false)
        selectionRenderService.resetSelectionsByModelData([])

        const skeletonManager = univer
          .__getInjector()
          .get(IRenderManagerService)
          .getRenderUnitById(workbookData.id)
          ?.with(SheetSkeletonManagerService)

        clearReadonlySelectionSubscription()
        readonlySelectionSubscription =
          skeletonManager?.currentSkeleton$.subscribe(() => {
            selectionRenderService.resetSelectionsByModelData([])
          }) ?? null
        return
      }

      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    }

    throw new Error('只读表格的选区渲染服务初始化超时。')
  }

  try {
    univer.registerPlugin(UniverRenderEnginePlugin)
    univer.registerPlugin(UniverFormulaEnginePlugin)
    if (mobile) univer.registerPlugin(UniverMobileUIPlugin, { container, toolbar: false })
    else univer.registerPlugin(UniverUIPlugin, { container })
    univer.registerPlugin(UniverVue3AdapterPlugin)
    univer.registerPlugin(mobile ? UniverFindReplaceMobileUIPlugin : UniverFindReplacePlugin)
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
    // Sheets 1.3.0 uses the matching Docs UI for its embedded cell and formula editors.
    // Both variants share a plugin name, so the first registration selects the input host.
    univer.registerPlugin(mobile ? UniverDocsMobileUIPlugin : UniverDocsUIPlugin)
    univer.registerPlugin(UniverSheetsPlugin)
    const permissionUserSelector = createSpreadsheetPermissionUserSelector({
      authzService,
      canManage: options.canManagePermissions === true,
      async loadDirectory() {
        if (import.meta.env.VITE_DISABLE_AUTH === 'true') {
          return options.user
            ? [
                {
                  id: 'document-members',
                  label: '文档成员',
                  type: 'group' as const,
                  children: [
                    {
                      id: options.user.id,
                      label: options.user.name,
                      member: {
                        userName: options.user.name,
                        id: options.user.id,
                        role: documentRole,
                      },
                      type: 'user' as const,
                    },
                  ],
                },
              ]
            : []
        }
        const pendingRequest =
          permissionMembersRequest ??
          listDocumentMembers(options.documentId ?? workbookData.id)
        permissionMembersRequest = pendingRequest
        let members: Awaited<ReturnType<typeof listDocumentMembers>>
        try {
          members = await pendingRequest
        } catch (error) {
          if (permissionMembersRequest === pendingRequest) {
            permissionMembersRequest = null
          }
          throw error
        }
        return [
          {
            id: 'document-members',
            label: '文档成员',
            type: 'group' as const,
            children: members
              .filter((member) => member.role !== 'owner')
              .map((member) => ({
                id: member.userId,
                label: `${member.userName}（工号：${member.userId}）`,
                member: {
                  userName: member.userName,
                  id: member.userId,
                  role: member.role,
                },
                type: 'user' as const,
              })),
          },
        ]
      },
      univer,
    })
    univer.registerPlugin(mobile ? UniverSheetsMobileUIPlugin : UniverSheetsUIPlugin, {
      // Editable protected cells retain their original appearance; unreadable ranges stay masked.
      protectedRangeShadow: 'non-editable',
      protectedRangeUserSelector: {
        component: permissionUserSelector.component,
        framework: 'vue3',
      },
    })
    permissionPanelOpenSubscription = univer
      .__getInjector()
      .get(ICommandService)
      .beforeCommandExecuted((command) => {
        if (command.id !== SheetPermissionOpenPanelOperation.id) return
        const params = command.params as
          | { rule?: { permissionId?: string } }
          | undefined
        permissionUserSelector.beginSession(params?.rule?.permissionId ?? '')
      })
    univer.registerPlugin(UniverSheetsFilterPlugin, {
      enableSyncSwitch: {
        defaultValue: true,
      },
    })
    univer.registerPlugin(mobile ? UniverSheetsFilterMobileUIPlugin : UniverSheetsFilterUIPlugin)
    univer.registerPlugin(mobile ? UniverSheetsFindReplaceMobileUIPlugin : UniverSheetsFindReplacePlugin)
    univer.registerPlugin(UniverSheetsFormulaPlugin)
    univer.registerPlugin(mobile ? UniverSheetsFormulaMobileUIPlugin : UniverSheetsFormulaUIPlugin, {
      // Keep 1.1.0 iterative calculation at its native disabled default. This
      // workbook setting has no product collaboration/interchange contract yet.
      menu: {
        'sheets-formula-ui.operation.calculation-options': { hidden: true },
      },
    })
    univer.registerPlugin(UniverSheetsDataValidationPlugin)
    univer.registerPlugin(mobile ? UniverSheetsDataValidationMobileUIPlugin : UniverSheetsDataValidationUIPlugin)
    univer.registerPlugin(UniverSheetsConditionalFormattingPlugin)
    univer.registerPlugin(mobile ? UniverSheetsConditionalFormattingMobileUIPlugin : UniverSheetsConditionalFormattingUIPlugin, {
      menu: {
        [AddDataBarConditionalRuleCommand.id]: { hidden: true },
        [AddIconSetConditionalRuleCommand.id]: { hidden: true },
      },
    })
    univer.registerPlugin(UniverSheetsNotePlugin)
    // OSS 1.0.3 note UI only has a desktop variant. Keep the shared note model,
    // without pulling desktop Sheets UI into the native mobile workbench.
    if (!mobile) univer.registerPlugin(UniverSheetsNoteUIPlugin)
    univer.registerPlugin(UniverSheetsNumfmtPlugin)
    univer.registerPlugin(mobile ? UniverSheetsNumfmtMobileUIPlugin : UniverSheetsNumfmtUIPlugin)
    univer.registerPlugin(UniverSheetsSortPlugin)
    univer.registerPlugin(mobile ? UniverSheetsSortMobileUIPlugin : UniverSheetsSortUIPlugin)
    univer.registerPlugin(UniverSheetsDrawingPlugin)
    univer.registerPlugin(mobile ? UniverSheetsDrawingMobileUIPlugin : UniverSheetsDrawingUIPlugin, {
      menu: {
        'sheet.menu.worksheet-background-image': { hidden: true },
      },
    })

    if (options.user) {
      univer.__getInjector().get(UserManagerService).setCurrentUser({
        avatar: '',
        name: options.user.name,
        userID: options.user.id,
      })
    }

    univerAPI = FUniver.newAPI(univer)
    registerWindowsFonts(univer.__getInjector().get(IFontService))
    // Version previews quietly reject edits. This native switch only hides
    // unauthorized dialogs in this instance; all permission checks stay active.
    if (options.readOnly && options.suppressReadOnlyPermissionDialogs) {
      univerAPI.setPermissionDialogVisible(false)
    }
    const workbook = univerAPI.createWorkbook(workbookData)
    // Native mobile menus must obey the same document-level read-only boundary
    // as the desktop event guards, including copyable version previews.
    if (options.readOnly) workbook.setEditable(false)
    if (mobile && !options.readOnly && options.onCellEditingChange) {
      editorVisibility = univer.__getInjector().get(IEditorBridgeService).visible$
        .subscribe(({ visible }) => options.onCellEditingChange?.(visible))
    }
    if (!options.readOnly) {
      const instances = univer.__getInjector().get(IUniverInstanceService)
      pendingEdit = trackUncommittedCellEdit({
        api: univerAPI,
        readBody: () => instances.getUnit<DocumentDataModel>(DOCS_NORMAL_EDITOR_UNIT_ID_KEY, UniverInstanceType.UNIVER_DOC)?.getBody(),
        isReplacingEditStart: ({ eventType, keycode }) => eventType === DeviceInputEventType.Keyboard && keycode !== KeyCode.F2,
        formulaHighlight: { commandId: ReplaceTextRunsCommand.id, unitId: DOCS_NORMAL_EDITOR_UNIT_ID_KEY },
        onChange: options.onUncommittedEditChange,
      })
    }
    // The worksheet provider is normally created in the plugin's steady phase.
    // Resolve it eagerly so find/replace is ready as soon as the editor is shown.
    univer.__getInjector().get(SheetsFindReplaceController)

    const drawingManagerService = univer
      .__getInjector()
      .get(IDrawingManagerService)
    sheetDrawingService = univer.__getInjector().get(ISheetDrawingService)

    if (options.readOnly) {
      drawingManagerService.setDrawingEditable(false)
      sheetDrawingService.setDrawingEditable(false)
    }
    if (mobile) {
      mobileImages = installMobileSheetImages(container, univer, workbookData.id)
    }

    const remoteApplyGuard = createUniverYjsRemoteApplyGuard()
    if (options.collaborativeWorkbook) {
      worksheetAdapter = createUniverYjsWorksheetAdapter({
        collaborativeWorkbook: options.collaborativeWorkbook,
        univerAPI,
        workbookId: workbookData.id,
      })
      adapter = createUniverYjsAdapter({
        // Formula changes in an untouched sheet can arrive before the moved
        // sheet's cells. Reconcile all pending structure before any cell replay.
        beforeApplyYjsChanges: () => structureAdapter?.reconcileWorkbookStructure(),
        collaborativeWorkbook: options.collaborativeWorkbook,
        imageStorage: options.imageStorage,
        ignoredValueChangeCommandIds: new Set([ReorderRangeMutation.id, MoveRowsMutation.id, MoveColsMutation.id]),
        remoteApplyGuard,
        univerAPI,
        workbookId: workbookData.id,
      })
      sortAdapter = createUniverYjsSortAdapter({
        cellTransactionOrigin: adapter.getTransactionOrigin(),
        collaborativeWorkbook: options.collaborativeWorkbook,
        remoteApplyGuard,
        univerAPI,
        workbookId: workbookData.id,
      })
      dimensionAdapter = createUniverYjsDimensionAdapter({
        collaborativeWorkbook: options.collaborativeWorkbook,
        univerAPI,
        workbookId: workbookData.id,
      })
      dataValidationAdapter = createUniverYjsDataValidationAdapter({
        collaborativeWorkbook: options.collaborativeWorkbook,
        remoteApplyGuard,
        univerAPI,
        workbookId: workbookData.id,
      })
      conditionalFormattingAdapter =
        createUniverYjsConditionalFormattingAdapter({
          collaborativeWorkbook: options.collaborativeWorkbook,
          remoteApplyGuard,
          univerAPI,
          workbookId: workbookData.id,
        })
      drawingAdapter = createUniverYjsDrawingAdapter({
        collaborativeWorkbook: options.collaborativeWorkbook,
        drawingService: sheetDrawingService,
        imageStorage: options.imageStorage,
        readOnly: options.readOnly,
        univerAPI,
        workbookId: workbookData.id,
      })
      visibilityAdapter = createUniverYjsVisibilityAdapter({
        collaborativeWorkbook: options.collaborativeWorkbook,
        univerAPI,
        workbookId: workbookData.id,
      })
      structureAdapter = createUniverYjsStructureAdapter({
        cellTransactionOrigin: adapter.getTransactionOrigin(),
        collaborativeWorkbook: options.collaborativeWorkbook,
        remoteApplyGuard,
        univerAPI,
        workbookId: workbookData.id,
      })
      freezeAdapter = createUniverYjsFreezeAdapter({
        collaborativeWorkbook: options.collaborativeWorkbook,
        univerAPI,
        workbookId: workbookData.id,
      })
      mergeAdapter = createUniverYjsMergeAdapter({
        remoteApplyGuard,
        collaborativeWorkbook: options.collaborativeWorkbook,
        univerAPI,
        workbookId: workbookData.id,
      })
      filterAdapter = createUniverYjsFilterAdapter({
        collaborativeWorkbook: options.collaborativeWorkbook,
        remoteApplyGuard,
        univerAPI,
        workbookId: workbookData.id,
      })
      noteAdapter = createUniverYjsNoteAdapter({
        collaborativeWorkbook: options.collaborativeWorkbook,
        remoteApplyGuard,
        univerAPI,
        user: options.user,
        workbookId: workbookData.id,
      })
      permissionAdapter = createUniverYjsPermissionAdapter({
        authzService,
        collaborativeWorkbook: options.collaborativeWorkbook,
        permissionInitController: univer
          .__getInjector()
          .get(SheetPermissionInitController),
        rangeRuleModel: univer.__getInjector().get(RangeProtectionRuleModel),
        userId: options.user?.id,
        workbookId: workbookData.id,
        worksheetRuleModel: univer
          .__getInjector()
          .get(WorksheetProtectionRuleModel),
      })
      collaborativeUndoManager = createCollaborativeUndoManager(
        options.collaborativeWorkbook.document,
        {
          trackedOrigins: [
            worksheetAdapter.getTransactionOrigin(),
            adapter.getTransactionOrigin(),
            dimensionAdapter.getTransactionOrigin(),
            dataValidationAdapter.getTransactionOrigin(),
            conditionalFormattingAdapter.getTransactionOrigin(),
            drawingAdapter.getTransactionOrigin(),
            visibilityAdapter.getTransactionOrigin(),
            structureAdapter.getTransactionOrigin(),
            freezeAdapter.getTransactionOrigin(),
            mergeAdapter.getTransactionOrigin(),
            filterAdapter.getTransactionOrigin(),
            noteAdapter.getTransactionOrigin(),
          ],
        },
      )
      undoRedoAdapter = createUniverYjsUndoRedoAdapter({
        collaborativeUndoManager,
        canUndoRedo: () => !options.readOnly && !editingPaused,
        canApplySharedHistory: () => cellEditLockAdapter?.canApplySharedHistory() !== false,
        shouldUseNativeUndoRedo: () =>
          filterAdapter?.isSharedModeEnabled() === false,
        univerAPI,
        workbookId: workbookData.id,
      })
      employeeProtection = new EmployeeRowProtectionController({
        api: univerAPI, workbook: options.collaborativeWorkbook, workbookId: workbookData.id,
        ownerId: options.user?.id ?? 'local-owner', canManage: options.canManagePermissions === true,
        isPaused: () => editingPaused, awareness: options.collaborationAwareness, remoteApplyGuard,
        clipboard: univer.__getInjector().get(ISheetClipboardService),
        sheetInterceptor: univer.__getInjector().get(SheetInterceptorService),
        notify: content => {
          if (!options.suppressReadOnlyPermissionDialogs) univer.__getInjector().get(IMessageService).show({ type: MessageType.Warning, content })
        },
        onPolicyChange() {
          collaborativeUndoManager?.clear()
          univer.__getInjector().get(IUndoRedoService).clearUndoRedo(workbookData.id)
        },
      })
    }

    if (options.collaborationAwareness) {
      cellEditLockAdapter = new UniverCellEditLockAdapter({
        awareness: options.collaborationAwareness,
        univerAPI, workbookId: workbookData.id, readOnly: options.readOnly,
        remoteApplyGuard,
        clipboard: univer.__getInjector().get(ISheetClipboardService),
        sheetInterceptor: univer.__getInjector().get(SheetInterceptorService),
        notify: content => { univer.__getInjector().get(IMessageService).show({ type: MessageType.Warning, content }) },
      })
      editingPresenceAdapter = new UniverEditingPresenceAdapter({
        awareness: options.collaborationAwareness,
        univerAPI, workbookId: workbookData.id,
        renderManager: univer.__getInjector().get(IRenderManagerService),
        permissionService: univer.__getInjector().get(IPermissionService),
      })
    }

    if (readOnlyPolicy.disableSelection) {
      await disableReadOnlySelection()
    }
    options.signal?.throwIfAborted()
  } catch (error) {
    mobileImages?.dispose()
    editorVisibility?.unsubscribe()
    employeeProtection?.dispose()
    pendingEdit?.dispose()
    clearReadonlySelectionSubscription()
    cellEditLockAdapter?.dispose()
    editingPresenceAdapter?.dispose()
    undoRedoAdapter?.dispose()
    collaborativeUndoManager?.dispose()
    filterAdapter?.dispose()
    permissionAdapter?.dispose()
    permissionPanelOpenSubscription?.dispose()
    noteAdapter?.dispose()
    mergeAdapter?.dispose()
    sortAdapter?.dispose()
    freezeAdapter?.dispose()
    structureAdapter?.dispose()
    visibilityAdapter?.dispose()
    dimensionAdapter?.dispose()
    dataValidationAdapter?.dispose()
    conditionalFormattingAdapter?.dispose()
    drawingAdapter?.dispose()
    adapter?.dispose()
    worksheetAdapter?.dispose()
    documentImageIoService?.dispose()
    documentImageIoService = null
    univer.dispose()
    univerAPI?.dispose()
    throw error
  }

  let disposed = false

  const getWorkbook = () => {
    const workbook = univerAPI?.getWorkbook(workbookData.id)

    if (!workbook) {
      throw new Error('Spreadsheet test driver cannot find the workbook.')
    }

    return workbook
  }

  const getSheet = (sheetId: string) => {
    const sheet = getWorkbook().getSheetBySheetId(sheetId)

    if (!sheet) {
      throw new Error(`Spreadsheet test driver cannot find sheet: ${sheetId}`)
    }

    return sheet
  }

  const testDriver: StandaloneSpreadsheetTestDriver = {
    undoShared() { if (!options.readOnly && !editingPaused && cellEditLockAdapter?.canApplySharedHistory() !== false) collaborativeUndoManager?.undo() },
    redoShared() { if (!options.readOnly && !editingPaused && cellEditLockAdapter?.canApplySharedHistory() !== false) collaborativeUndoManager?.redo() },
    stopUndoCapturing() { collaborativeUndoManager?.stopCapturing() },
    moveRows(sheetId, index, count, target) {
      const sheet = getSheet(sheetId)
      getWorkbook().setActiveSheet(sheet)
      sheet.moveRows(sheet.getRange(index, 0, count, sheet.getMaxColumns()), target)
    },
    moveColumns(sheetId, index, count, target) {
      const sheet = getSheet(sheetId)
      getWorkbook().setActiveSheet(sheet)
      sheet.moveColumns(sheet.getRange(0, index, sheet.getMaxRows(), count), target)
    },
    hideSheet(sheetId) { getSheet(sheetId).hideSheet() },
    showSheet(sheetId) { getSheet(sheetId).showSheet() },
    setTabColor(sheetId, color) { getSheet(sheetId).setTabColor(color) },
    getSheetConfig(sheetId) {
      const config = getSheet(sheetId).getSheet().getConfig()
      return { hidden: Number(config.hidden ?? 0), tabColor: config.tabColor ?? '' }
    },
    autoFill(sheetId, source, target, type = 'COPY') {
      const sheet = getSheet(sheetId)
      const range = (value: SpreadsheetRangeSnapshot) => sheet.getRange(value.startRow, value.startColumn,
        value.endRow - value.startRow + 1, value.endColumn - value.startColumn + 1)
      return range(source).autoFill(range(target), AUTO_FILL_APPLY_TYPE[type])
    },
    moveRange(sourceSheetId, source, targetSheetId, target) {
      return univerAPI!.executeCommand(MoveRangeCommand.id, {
        fromUnitId: workbookData.id, fromSubUnitId: sourceSheetId, fromRange: source,
        toUnitId: workbookData.id, toSubUnitId: targetSheetId, toRange: target,
      })
    },
    duplicateSheet(sheetId) { return getWorkbook().duplicateSheet(getSheet(sheetId)).getSheetId() },
    async copyRange(sourceSheetId, source, targetSheetId, target, pasteType = 'default-paste', cut = false) {
      const service = univer.__getInjector().get(ISheetClipboardService)
      const copyType = cut ? COPY_TYPE.CUT : COPY_TYPE.COPY
      const content = service.generateCopyContent(workbookData.id, sourceSheetId, source, { copyType })
      if (!content) return false
      service.copyContentCache().set(content.copyId, {
        unitId: workbookData.id, subUnitId: sourceSheetId, range: content.discreteRange,
        matrix: content.matrixFragment, copyType,
      })
      getWorkbook().setActiveSheet(getSheet(targetSheetId))
      return service.pasteByCopyId(content.copyId, pasteType,
        { unitId: workbookData.id, subUnitId: targetSheetId, range: target })
    },
    applyRangeStyle(sheetId, row, column, rowCount, columnCount) {
      if (!univerAPI) {
        throw new Error('Spreadsheet API is unavailable.')
      }

      getSheet(sheetId)
        .getRange(row, column, rowCount, columnCount)
        .setBackgroundColor('#E8F3FF')
        .setFontColor('#1D4ED8')
        .setFontFamily('Arial')
        .setFontSize(12)
        .setFontWeight('bold')
        .setWrap(true)
        .setNumberFormat('¥#,##0.00')
        .setBorder(
          univerAPI.Enum.BorderType.ALL,
          univerAPI.Enum.BorderStyleTypes.THIN,
          '#409EFF',
        )
    },
    cancelFreeze(sheetId) {
      getSheet(sheetId).cancelFreeze()
    },
    deleteColumns(sheetId, column, count) {
      getSheet(sheetId).deleteColumns(column, count)
    },
    deleteRows(sheetId, row, count) {
      getSheet(sheetId).deleteRows(row, count)
    },
    deleteSheet(sheetId) {
      return getWorkbook().deleteSheet(sheetId)
    },
    getActiveSheetId() {
      return getWorkbook().getActiveSheet().getSheetId()
    },
    getCellFormula(sheetId, row, column) {
      return getSheet(sheetId).getRange(row, column).getFormula()
    },
    getCollaborativeCellFormula(sheetId, row, column) {
      const formula = options.collaborativeWorkbook
        ?.getSheet(sheetId)
        ?.getCell(row, column)?.f
      return typeof formula === 'string' ? formula : ''
    },
    getDataValidation(sheetId, row, column) {
      const validation = getSheet(sheetId)
        .getRange(row, column)
        .getDataValidation()
      if (!validation) return null
      const [operator, formula1, formula2] = validation.getCriteriaValues()
      return {
        type: validation.getCriteriaType(),
        ...(operator ? { operator } : {}),
        ...(formula1 ? { formula1 } : {}),
        ...(formula2 ? { formula2 } : {}),
      }
    },
    getConditionalFormattingRules(sheetId) {
      const rules = getSheet(sheetId)
        .getInject()
        .get(ConditionalFormattingRuleModel)
        .getSubunitRules(workbookData.id, sheetId) ?? []
      return rules.map((rule, priority) => ({
        cfId: rule.cfId,
        priority,
        stopIfTrue: rule.stopIfTrue === true,
        ranges: structuredClone(rule.ranges),
        type: rule.rule.type,
        ...('subType' in rule.rule && typeof rule.rule.subType === 'string'
          ? { subType: rule.rule.subType }
          : {}),
      }))
    },
    getCollaborationStateVector() {
      const document = options.collaborativeWorkbook?.document

      if (!document) {
        return ''
      }

      return Array.from(Y.encodeStateVector(document), (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('')
    },
    getCellDisplayValue(sheetId, row, column) {
      return getSheet(sheetId).getRange(row, column).getDisplayValue()
    },
    getCellWrap(sheetId, row, column) {
      return getSheet(sheetId).getRange(row, column).getWrap()
    },
    getCellValue(sheetId, row, column) {
      const value = getSheet(sheetId).getRange(row, column).getValue()
      return typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
        ? value
        : null
    },
    getCellStyleData(sheetId, row, column) {
      const style = getSheet(sheetId)
        .getRange(row, column)
        .getCellStyleData('cell')
      return style ? structuredClone(style) : null
    },
    getCollaborationStorageMetrics(sheetId) {
      const workbook = options.collaborativeWorkbook
      const sheet = workbook?.getSheet(sheetId)
      let styleReferenceCells = 0

      for (const cell of sheet?.cells.values() ?? []) {
        if (typeof cell.s === 'string') {
          styleReferenceCells += 1
        }
      }

      return {
        cellRecords: sheet?.cells.size ?? 0,
        styleCatalogEntries: workbook?.styleCatalog.size ?? 0,
        styleReferenceCells,
      }
    },
    getSheetIds() {
      return getWorkbook()
        .getSheets()
        .map((sheet) => sheet.getSheetId())
    },
    getSheetNames() {
      return getWorkbook()
        .getSheets()
        .map((sheet) => sheet.getSheetName())
    },
    getColumnCount(sheetId) {
      return getSheet(sheetId).getMaxColumns()
    },
    getColumnVisible(sheetId, column) {
      return getSheet(sheetId).getSheet().getColVisible(column)
    },
    getColumnWidth(sheetId, column) {
      return getSheet(sheetId).getColumnWidth(column)
    },
    getFreeze(sheetId) {
      return { ...getSheet(sheetId).getFreeze() }
    },
    getFilteredOutRows(sheetId) {
      return getSheet(sheetId).getFilter()?.getFilteredOutRows() ?? []
    },
    getSharedFilterMode() {
      return univer
        .__getInjector()
        .get(SheetsFilterSyncController).enabled
    },
    getSharedFilterModeSwitchVisible() {
      return univer
        .__getInjector()
        .get(SheetsFilterSyncController).visible
    },
    getSharedFilterRange(sheetId) {
      const range = getSheet(sheetId).getFilter()?.getRange().getRange()
      return range ? { ...range } : null
    },
    getMergedRanges(sheetId) {
      return getSheet(sheetId)
        .getMergedRanges()
        .map((range) => {
          const { startRow, endRow, startColumn, endColumn } = range.getRange()
          return { startRow, endRow, startColumn, endColumn }
        })
    },
    getPermissionRules() {
      return permissionAdapter?.getRules() ?? []
    },
    getCellRenderRect(sheetId, row, column) {
      const { x, y, width, height } = getSheet(sheetId).getRange(row, column).getCellRect()
      return { x, y, width, height }
    },
    getCellEditable(sheetId, row, column) {
      return getSheet(sheetId)
        .getWorksheetPermission()
        .canEditCell(row, column)
    },
    getCellViewable(sheetId, row, column) {
      return getSheet(sheetId)
        .getWorksheetPermission()
        .canViewCell(row, column)
    },
    getNote(sheetId, row, column) {
      const note = getSheet(sheetId).getRange(row, column).getNote()

      return note
        ? {
            id: note.id,
            content: note.note,
            width: note.width,
            height: note.height,
          }
        : null
    },
    getCollaborativeNote(sheetId, row, column) {
      return (
        options.collaborativeWorkbook
          ?.getSheet(sheetId)
          ?.getNote(row, column) ?? null
      )
    },
    getRowCount(sheetId) {
      return getSheet(sheetId).getMaxRows()
    },
    getRowHeight(sheetId, row) {
      return getSheet(sheetId).getRowHeight(row)
    },
    getRowVisible(sheetId, row) {
      return getSheet(sheetId).getSheet().getRowVisible(row)
    },
    getScrollPosition(sheetId) {
      const scrollState = univer
        .__getInjector()
        .get(IRenderManagerService)
        .getRenderUnitById(workbookData.id)
        ?.with(SheetScrollManagerService)
        .getScrollStateByParam({
          sheetId,
          unitId: workbookData.id,
        })

      return {
        offsetX: scrollState?.offsetX ?? 0,
        offsetY: scrollState?.offsetY ?? 0,
        sheetViewStartColumn: scrollState?.sheetViewStartColumn ?? 0,
        sheetViewStartRow: scrollState?.sheetViewStartRow ?? 0,
      }
    },
    getSelectionControlCount() {
      return getSelectionRenderService()?.getSelectionControls().length ?? 0
    },
    isSelectionDisabled() {
      return getSelectionRenderService()?.isSelectionDisabled() ?? false
    },
    hideColumns(sheetId, column, count) {
      getSheet(sheetId).hideColumns(column, count)
    },
    hideRows(sheetId, row, count) {
      getSheet(sheetId).hideRows(row, count)
    },
    insertColumns(sheetId, column, count) {
      getSheet(sheetId).insertColumns(column, count)
    },
    insertRows(sheetId, row, count) {
      getSheet(sheetId).insertRows(row, count)
    },
    createOrUpdateNote(
      sheetId,
      row,
      column,
      content,
      width = 160,
      height = 72,
    ) {
      const range = getSheet(sheetId).getRange(row, column)
      const current = range.getNote()
      range.createOrUpdateNote({
        id: current?.id ?? `note-${createUuidV4()}`,
        note: content,
        width,
        height,
        ...(current?.show === true ? { show: true } : {}),
      })
    },
    deleteNote(sheetId, row, column) {
      getSheet(sheetId).getRange(row, column).deleteNote()
    },
    async insertFloatingImage(sheetId, row, column, width, height) {
      const image = await getSheet(sheetId)
        .newOverGridImage()
        .setSource(
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+3MxZ5wAAAABJRU5ErkJggg==',
          ImageSourceType.BASE64,
        )
        .setRow(row)
        .setColumn(column)
        .setWidth(width)
        .setHeight(height)
        .buildAsync()
      getSheet(sheetId).insertImages([image])
      return image.drawingId
    },
    insertSheet(name) {
      return getWorkbook().insertSheet(name).getSheetId()
    },
    createSharedFilter(
      sheetId,
      row,
      column,
      rowCount,
      columnCount,
    ) {
      const filter = getSheet(sheetId)
        .getRange(row, column, rowCount, columnCount)
        .createFilter()

      if (!filter) {
        throw new Error('Spreadsheet shared filter already exists.')
      }
    },
    mergeCells(sheetId, row, column, rowCount, columnCount) {
      getSheet(sheetId)
        .getRange(row, column, rowCount, columnCount)
        .merge()
    },
    async deletePermissionRule(permissionId) {
      const collaborativeRule = permissionAdapter
        ?.getRules()
        .find((rule) => rule.permissionId === permissionId)
      if (!collaborativeRule || collaborativeRule.unitType !== 'range') {
        return false
      }
      const rule = univer
        .__getInjector()
        .get(RangeProtectionRuleModel)
        .getRule(
          workbookData.id,
          collaborativeRule.sheetId,
          collaborativeRule.nativeRuleId,
        )
      if (!rule) return false
      return univer
        .__getInjector()
        .get(ICommandService)
        .executeCommand(DeleteRangeProtectionCommand.id, {
          rule,
          subUnitId: collaborativeRule.sheetId,
          unitId: workbookData.id,
        })
    },
    openPermissionPanel() {
      return univer
        .__getInjector()
        .get(ICommandService)
        .executeCommand(AddRangeProtectionFromToolbarCommand.id)
    },
    openPermissionRule(permissionId) {
      const collaborativeRule = permissionAdapter
        ?.getRules()
        .find((rule) => rule.permissionId === permissionId)
      if (!collaborativeRule || collaborativeRule.unitType !== 'range') {
        return Promise.resolve(false)
      }
      const rule = univer
        .__getInjector()
        .get(RangeProtectionRuleModel)
        .getRule(
          workbookData.id,
          collaborativeRule.sheetId,
          collaborativeRule.nativeRuleId,
        )
      if (!rule) return Promise.resolve(false)
      return univer
        .__getInjector()
        .get(ICommandService)
        .executeCommand(SheetPermissionOpenPanelOperation.id, {
          oldRule: structuredClone(rule),
          rule: structuredClone(rule),
          showDetail: true,
        })
    },
    moveSheet(sheetId, index) {
      getWorkbook().moveSheet(getSheet(sheetId), index)
    },
    renameSheet(sheetId, name) {
      getSheet(sheetId).setName(name)
    },
    removeSharedFilter(sheetId) {
      const filter = getSheet(sheetId).getFilter()

      if (filter && !filter.remove()) {
        throw new Error('Spreadsheet shared filter removal failed.')
      }
    },
    setActiveSheet(sheetId) {
      getWorkbook().setActiveSheet(sheetId)
    },
    setColumnWidth(sheetId, column, width, count = 1) {
      getSheet(sheetId).setColumnWidths(column, count, width)
    },
    setFreeze(sheetId, freeze) {
      getSheet(sheetId).setFreeze(freeze)
    },
    setFloatingImageSize(sheetId, drawingId, width, height) {
      const image = getSheet(sheetId).getImageById(drawingId)
      return image ? image.setSizeAsync(width, height) : Promise.resolve(false)
    },
    moveFloatingImage(sheetId, drawingId, row, column) {
      const image = getSheet(sheetId).getImageById(drawingId)
      return image ? image.setPositionAsync(row, column) : Promise.resolve(false)
    },
    removeFloatingImage(sheetId, drawingId) {
      return getSheet(sheetId).getImageById(drawingId)?.remove() ?? false
    },
    getFloatingImageLayout(sheetId, drawingId) {
      const search = { unitId: workbookData.id, subUnitId: sheetId, drawingId }
      const drawing = sheetDrawingService?.getDrawingByParam(search)
      if (!drawing?.transform) return null
      const object = univer
        .__getInjector()
        .get(IRenderManagerService)
        .getRenderUnitById(workbookData.id)
        ?.scene.getObject(getDrawingShapeKeyByDrawingSearch(search))
      return {
        model: {
          left: drawing.transform.left ?? 0,
          top: drawing.transform.top ?? 0,
          width: drawing.transform.width ?? 0,
          height: drawing.transform.height ?? 0,
        },
        rendered: object
          ? { left: object.left, top: object.top, width: object.width, height: object.height }
          : null,
        anchorType: drawing.anchorType,
      }
    },
    setRowHeight(sheetId, row, height, count = 1) {
      getSheet(sheetId).setRowHeights(row, count, height)
    },
    setSharedFilterMode(enabled) {
      univer
        .__getInjector()
        .get(SheetsFilterSyncController)
        .setEnabled(enabled)
    },
    setSharedFilterValues(
      sheetId,
      column,
      values,
      includeBlank = false,
    ) {
      const filter = getSheet(sheetId).getFilter()

      if (!filter) {
        throw new Error('Spreadsheet shared filter does not exist.')
      }

      filter.setColumnFilterCriteria(column, {
        colId: column,
        filters: {
          ...(includeBlank ? { blank: true } : {}),
          filters: [...values],
        },
      })
    },
    sortRange(
      sheetId,
      row,
      column,
      rowCount,
      columnCount,
      sortColumn,
      ascending,
      hasTitle = false,
    ) {
      const worksheet = getSheet(sheetId)
      const result = worksheet.getInject().get(ICommandService).syncExecuteCommand(
        SortRangeCommand.id,
        {
          unitId: workbookData.id,
          subUnitId: sheetId,
          range: {
            startRow: row,
            endRow: row + rowCount - 1,
            startColumn: column,
            endColumn: column + columnCount - 1,
          },
          orderRules: [
            {
              colIndex: sortColumn,
              type: ascending ? SortType.ASC : SortType.DESC,
            },
          ],
          hasTitle,
        },
      )

      if (!result) {
        throw new Error('Spreadsheet range sort failed.')
      }
    },
    setCellValue(sheetId, row, column, value) {
      getSheet(sheetId).getRange(row, column).setValue(value)
    },
    setCellValues(sheetId, row, column, values) {
      const columnCount = values[0]?.length ?? 0

      if (
        values.length === 0 ||
        columnCount === 0 ||
        values.some((rowValues) => rowValues.length !== columnCount)
      ) {
        throw new Error('Spreadsheet batch values must be a non-empty rectangle.')
      }

      getSheet(sheetId)
        .getRange(row, column, values.length, columnCount)
        .setValues(values)
    },
    setCheckboxDataValidation(
      sheetId,
      row,
      column,
      checkedValue,
      uncheckedValue,
    ) {
      if (!univerAPI) throw new Error('Spreadsheet API is unavailable.')
      getSheet(sheetId)
        .getRange(row, column)
        .setDataValidation(
          univerAPI
            .newDataValidation()
            .requireCheckbox(checkedValue, uncheckedValue)
            .build(),
        )
    },
    setListDataValidation(sheetId, row, column, values, multiple = false) {
      if (!univerAPI) throw new Error('Spreadsheet API is unavailable.')
      getSheet(sheetId)
        .getRange(row, column)
        .setDataValidation(
          univerAPI
            .newDataValidation()
            .requireValueInList(values, multiple, true)
            .build(),
        )
    },
    clearDataValidation(sheetId, row, column) {
      getSheet(sheetId).getRange(row, column).setDataValidation(null)
    },
    setNumberConditionalFormatting(
      sheetId,
      row,
      column,
      rowCount,
      columnCount,
      threshold,
    ) {
      const cfId = `test-cf-${createUuidV4()}`
      const sheet = getSheet(sheetId)
      getWorkbook().setActiveSheet(sheet)
      const result = sheet
        .getInject()
        .get(ICommandService)
        .syncExecuteCommand(AddCfCommand.id, {
          unitId: workbookData.id,
          subUnitId: sheetId,
          rule: {
            cfId,
            ranges: [
              {
                startRow: row,
                endRow: row + rowCount - 1,
                startColumn: column,
                endColumn: column + columnCount - 1,
              },
            ],
            stopIfTrue: false,
            rule: {
              type: CFRuleType.highlightCell,
              subType: CFSubRuleType.number,
              operator: CFNumberOperator.greaterThan,
              value: threshold,
              style: {
                bg: { rgb: '#FDE2E2' },
                cl: { rgb: '#C45656' },
              },
            },
          },
        })
      if (!result) throw new Error('Creating conditional formatting failed.')
      return cfId
    },
    deleteConditionalFormatting(sheetId, cfId) {
      const result = getSheet(sheetId)
        .getInject()
        .get(ICommandService)
        .syncExecuteCommand(DeleteConditionalRuleMutation.id, {
          unitId: workbookData.id,
          subUnitId: sheetId,
          cfId,
        })
      if (!result) throw new Error('Deleting conditional formatting failed.')
    },
    moveConditionalFormattingToTop(sheetId, cfId) {
      const worksheet = getSheet(sheetId)
      const rules = worksheet
        .getInject()
        .get(ConditionalFormattingRuleModel)
        .getSubunitRules(workbookData.id, sheetId) ?? []
      const firstRule = rules[0]
      if (!firstRule || firstRule.cfId === cfId) return
      const result = worksheet
        .getInject()
        .get(ICommandService)
        .syncExecuteCommand(MoveConditionalRuleMutation.id, {
          unitId: workbookData.id,
          subUnitId: sheetId,
          start: { id: cfId, type: 'self' },
          end: { id: firstRule.cfId, type: 'before' },
        })
      if (!result) throw new Error('Reordering conditional formatting failed.')
    },
    setCellWrap(sheetId, row, column, enabled) {
      getSheet(sheetId).getRange(row, column).setWrap(enabled)
    },
    showColumns(sheetId, column, count) {
      getSheet(sheetId).showColumns(column, count)
    },
    showRows(sheetId, row, count) {
      getSheet(sheetId).showRows(row, count)
    },
    getFloatingImages(sheetId) {
      if (!sheetDrawingService) return []

      return getSheet(sheetId)
        .getImages()
        .map((image) =>
          sheetDrawingService?.getDrawingByParam({
            unitId: workbookData.id,
            subUnitId: sheetId,
            drawingId: image.getId(),
          }),
        )
        .filter((drawing) => drawing?.transform)
        .map((drawing) => ({
          drawingId: drawing?.drawingId ?? '',
          height: drawing?.transform?.height ?? 0,
          width: drawing?.transform?.width ?? 0,
        }))
    },
    unmergeCells(sheetId, row, column, rowCount, columnCount) {
      getSheet(sheetId)
        .getRange(row, column, rowCount, columnCount)
        .breakApart()
    },
  }

  return {
    testDriver,
    get employeeProtection() { return employeeProtection ?? undefined },
    startCellEditing() {
      if (disposed || options.readOnly || editingPaused) return
      const workbook = getWorkbook()
      const sheet = workbook.getActiveSheet()
      const cell = sheet.getActiveCell()
      if (!cell || workbook.isCellEditing()) return
      const permissions = sheet.getWorksheetPermission()
      if (!permissions.canViewCell(cell.getRow(), cell.getColumn()) ||
          !permissions.canEditCell(cell.getRow(), cell.getColumn())) return
      workbook.startEditing()
    },
    setEditingPaused(paused) {
      editingPaused = paused
      if (paused) pendingEdit?.setPromptVisible(false)
      const editable = !options.readOnly && !paused
      cellEditLockAdapter?.setEditable(editable)
      getWorkbook().setEditable(editable)
      univer.__getInjector().get(IDrawingManagerService).setDrawingEditable(editable)
      sheetDrawingService?.setDrawingEditable(editable)
    },
    async commitPendingEdits() {
      const workbook = getWorkbook()
      if (workbook.isCellEditing()) {
        await workbook.endEditingAsync(true)
      }
    },
    hasUncommittedEdits() { return pendingEdit?.hasChanges() ?? false },
    setLeavePromptVisible(visible) { pendingEdit?.setPromptVisible(visible) },
    async discardPendingEdits() {
      if (disposed) return true
      const workbook = getWorkbook()
      const promptVisible = pendingEdit?.promptVisible ?? false
      pendingEdit?.setPromptVisible(false)
      if (workbook.isCellEditing()) {
        try { await workbook.endEditingAsync(false) }
        catch {
          pendingEdit?.setPromptVisible(promptVisible)
          return false
        }
      }
      const discarded = !workbook.isCellEditing()
      if (!discarded) pendingEdit?.setPromptVisible(promptVisible)
      return discarded
    },
    dispose() {
      if (disposed) {
        return
      }

      disposed = true

      try {
        mobileImages?.dispose()
        editorVisibility?.unsubscribe()
        employeeProtection?.dispose()
        employeeProtection = null
        pendingEdit?.dispose()
        pendingEdit = undefined
        clearReadonlySelectionSubscription()
        cellEditLockAdapter?.dispose()
        cellEditLockAdapter = null
        editingPresenceAdapter?.dispose()
        editingPresenceAdapter = null
        undoRedoAdapter?.dispose()
        undoRedoAdapter = null
        collaborativeUndoManager?.dispose()
        collaborativeUndoManager = null
        filterAdapter?.dispose()
        filterAdapter = null
        permissionAdapter?.dispose()
        permissionAdapter = null
        permissionPanelOpenSubscription?.dispose()
        permissionPanelOpenSubscription = null
        noteAdapter?.dispose()
        noteAdapter = null
        mergeAdapter?.dispose()
        mergeAdapter = null
        sortAdapter?.dispose()
        sortAdapter = null
        freezeAdapter?.dispose()
        freezeAdapter = null
        structureAdapter?.dispose()
        structureAdapter = null
        visibilityAdapter?.dispose()
        visibilityAdapter = null
        drawingAdapter?.dispose()
        drawingAdapter = null
        dimensionAdapter?.dispose()
        dataValidationAdapter?.dispose()
        conditionalFormattingAdapter?.dispose()
        dimensionAdapter = null
        dataValidationAdapter = null
        conditionalFormattingAdapter = null
        adapter?.dispose()
        worksheetAdapter?.dispose()
        worksheetAdapter = null
      } finally {
        adapter = null

        try {
          documentImageIoService?.dispose()
          documentImageIoService = null
          univer.dispose()
        } finally {
          univerAPI?.dispose()
          univerAPI = null
          sheetDrawingService = null
        }
      }
    },
  }
}
