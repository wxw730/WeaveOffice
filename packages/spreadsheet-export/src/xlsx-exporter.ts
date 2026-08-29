import type {
  IBorderStyleData,
  ICellData,
  IColorStyle,
  IStyleData,
  IWorkbookData,
  IWorksheetData,
} from '@univerjs/core'
import ExcelJS, {
  type Alignment,
  type Border,
  type BorderStyle,
  type Cell,
  type Color,
  type FillPattern,
  type Font,
  type Worksheet,
  type WorksheetView,
} from 'exceljs'

import type { CollaborationPersistence } from '@weaveoffice/collaboration-core'
import { decodeCollaborativeWorkbookUpdate } from './collaborative-workbook-decoder.js'

const INVALID_SHEET_NAME_CHARACTERS = /[\\/*?:[\]]/gu
const MAX_SHEET_NAME_LENGTH = 31

export type SpreadsheetExportErrorCode =
  | 'XLSX_EXPORT_CONTENT_EMPTY'
  | 'XLSX_EXPORT_FAILED'

export class SpreadsheetExportError extends Error {
  readonly code: SpreadsheetExportErrorCode

  constructor(code: SpreadsheetExportErrorCode, message: string) {
    super(message)
    this.name = 'SpreadsheetExportError'
    this.code = code
  }
}

export interface SpreadsheetExporter {
  exportXlsx(collaborationKey: string): Promise<Uint8Array>
}

function toExcelColor(
  color: IColorStyle | null | undefined | void,
): Partial<Color> | undefined {
  const rgb = color?.rgb?.replace(/^#/u, '').trim()
  return rgb && /^[\da-f]{6}$/iu.test(rgb)
    ? { argb: `FF${rgb.toUpperCase()}` }
    : undefined
}

function toExcelBorderStyle(style: number): BorderStyle | undefined {
  const values: Partial<Record<number, BorderStyle>> = {
    1: 'thin',
    2: 'hair',
    3: 'dotted',
    4: 'dashed',
    5: 'dashDot',
    6: 'dashDotDot',
    7: 'double',
    8: 'medium',
    9: 'mediumDashed',
    10: 'mediumDashDot',
    11: 'mediumDashDotDot',
    12: 'slantDashDot',
    13: 'thick',
  }
  return values[style]
}

function toExcelBorder(
  border: IBorderStyleData | null | undefined | void,
): Partial<Border> | undefined {
  const style = border ? toExcelBorderStyle(border.s) : undefined
  return style
    ? { style, color: toExcelColor(border?.cl) ?? { argb: 'FF000000' } }
    : undefined
}

function applyCellStyle(cell: Cell, style: IStyleData): void {
  const font: Partial<Font> = {}
  if (style.ff) font.name = style.ff
  if (style.fs) font.size = style.fs
  if (style.bl) font.bold = true
  if (style.it) font.italic = true
  if (style.st?.s) font.strike = true
  if (style.ul?.s) font.underline = style.ul.t === 10 ? 'double' : true
  const fontColor = toExcelColor(style.cl)
  if (fontColor) font.color = fontColor
  if (Object.keys(font).length > 0) cell.font = font

  const background = toExcelColor(style.bg)
  if (background) {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: background,
    } satisfies FillPattern
  }

  const alignment: Partial<Alignment> = {}
  const horizontal: Partial<Record<number, Alignment['horizontal']>> = {
    1: 'left',
    2: 'center',
    3: 'right',
    4: 'justify',
    5: 'justify',
    6: 'distributed',
  }
  const vertical: Partial<Record<number, Alignment['vertical']>> = {
    1: 'top',
    2: 'middle',
    3: 'bottom',
  }
  if (style.ht) alignment.horizontal = horizontal[style.ht]
  if (style.vt) alignment.vertical = vertical[style.vt]
  if (style.tb === 3) alignment.wrapText = true
  if (style.tr?.v) alignment.textRotation = 'vertical'
  else if (typeof style.tr?.a === 'number') alignment.textRotation = style.tr.a
  if (Object.keys(alignment).length > 0) cell.alignment = alignment

  const top = toExcelBorder(style.bd?.t)
  const right = toExcelBorder(style.bd?.r)
  const bottom = toExcelBorder(style.bd?.b)
  const left = toExcelBorder(style.bd?.l)
  if (top || right || bottom || left) {
    cell.border = { top, right, bottom, left }
  }
  if (style.n?.pattern) cell.numFmt = style.n.pattern
}

function resolveCellStyle(
  cell: ICellData,
  workbook: IWorkbookData,
): IStyleData | undefined {
  if (typeof cell.s === 'string') {
    return workbook.styles[cell.s] ?? undefined
  }
  return cell.s ?? undefined
}

function applyCellData(
  target: Cell,
  cell: ICellData,
  workbook: IWorkbookData,
): void {
  if (typeof cell.f === 'string' && cell.f.length > 0) {
    target.value = {
      formula: cell.f.startsWith('=') ? cell.f.slice(1) : cell.f,
    }
  } else if (
    typeof cell.v === 'string' ||
    typeof cell.v === 'number' ||
    typeof cell.v === 'boolean'
  ) {
    target.value = cell.v
  }

  const style = resolveCellStyle(cell, workbook)
  if (style) applyCellStyle(target, style)
}

function pixelsToPoints(pixels: number): number {
  return Math.max(0.75, Math.round(((pixels * 72) / 96) * 100) / 100)
}

function pixelsToExcelColumnWidth(pixels: number): number {
  return Math.max(0.14, Math.round(((pixels - 5) / 7) * 100) / 100)
}

function uniqueWorksheetName(
  requestedName: string | undefined,
  fallbackIndex: number,
  usedNames: Set<string>,
): string {
  const base =
    requestedName
      ?.replace(INVALID_SHEET_NAME_CHARACTERS, ' ')
      .trim()
      .slice(0, MAX_SHEET_NAME_LENGTH) || `工作表${fallbackIndex}`
  let candidate = base
  let suffix = 2

  while (usedNames.has(candidate.toLocaleLowerCase())) {
    const addition = ` (${suffix})`
    candidate = `${base.slice(0, MAX_SHEET_NAME_LENGTH - addition.length)}${addition}`
    suffix += 1
  }

  usedNames.add(candidate.toLocaleLowerCase())
  return candidate
}

function createWorksheetViews(
  worksheet: Partial<IWorksheetData>,
): Array<Partial<WorksheetView>> {
  const common = {
    showGridLines: worksheet.showGridlines !== 0,
    rightToLeft: worksheet.rightToLeft === 1,
  }
  const freeze = worksheet.freeze

  return freeze && (freeze.xSplit > 0 || freeze.ySplit > 0)
    ? [
        {
          state: 'frozen',
          xSplit: freeze.xSplit,
          ySplit: freeze.ySplit,
          ...common,
        },
      ]
    : [{ state: 'normal', ...common }]
}

function populateWorksheet(
  target: Worksheet,
  source: Partial<IWorksheetData>,
  workbook: IWorkbookData,
): void {
  if (source.defaultRowHeight) {
    target.properties.defaultRowHeight = pixelsToPoints(
      source.defaultRowHeight,
    )
  }
  if (source.defaultColumnWidth) {
    target.properties.defaultColWidth = pixelsToExcelColumnWidth(
      source.defaultColumnWidth,
    )
  }
  if (source.tabColor) {
    const color = toExcelColor({ rgb: source.tabColor })
    if (color) target.properties.tabColor = color
  }
  target.views = createWorksheetViews(source)

  for (const [rowKey, cells] of Object.entries(source.cellData ?? {})) {
    const row = Number(rowKey)
    if (!Number.isSafeInteger(row) || row < 0 || !cells) continue

    for (const [columnKey, cell] of Object.entries(cells)) {
      const column = Number(columnKey)
      if (!Number.isSafeInteger(column) || column < 0 || !cell) continue
      applyCellData(target.getCell(row + 1, column + 1), cell, workbook)
    }
  }

  for (const [rowKey, data] of Object.entries(source.rowData ?? {})) {
    const row = Number(rowKey)
    if (!Number.isSafeInteger(row) || row < 0 || !data) continue
    const targetRow = target.getRow(row + 1)
    if (typeof data.h === 'number') targetRow.height = pixelsToPoints(data.h)
    if (data.hd === 1) targetRow.hidden = true
  }

  for (const [columnKey, data] of Object.entries(source.columnData ?? {})) {
    const column = Number(columnKey)
    if (!Number.isSafeInteger(column) || column < 0 || !data) continue
    const targetColumn = target.getColumn(column + 1)
    if (typeof data.w === 'number') {
      targetColumn.width = pixelsToExcelColumnWidth(data.w)
    }
    if (data.hd === 1) targetColumn.hidden = true
  }

  for (const range of source.mergeData ?? []) {
    target.mergeCells(
      range.startRow + 1,
      range.startColumn + 1,
      range.endRow + 1,
      range.endColumn + 1,
    )
  }
}

export async function exportWorkbookToXlsx(
  workbook: IWorkbookData,
): Promise<Uint8Array> {
  const target = new ExcelJS.Workbook()
  target.creator = 'WeaveOffice'
  target.created = new Date()
  target.calcProperties.fullCalcOnLoad = true
  const usedNames = new Set<string>()
  const visibleSheetIds = workbook.sheetOrder.filter(
    (sheetId) => workbook.sheets[sheetId]?.hidden !== 1,
  )

  for (let index = 0; index < workbook.sheetOrder.length; index += 1) {
    const sheetId = workbook.sheetOrder[index]
    if (!sheetId) continue
    const source = workbook.sheets[sheetId]
    if (!source) continue
    const name = uniqueWorksheetName(source.name, index + 1, usedNames)
    const worksheet = target.addWorksheet(name, {
      state:
        source.hidden === 1 && visibleSheetIds.length > 0
          ? 'hidden'
          : 'visible',
    })
    populateWorksheet(worksheet, source, workbook)
  }

  if (target.worksheets.length === 0) {
    throw new SpreadsheetExportError(
      'XLSX_EXPORT_CONTENT_EMPTY',
      '文档中没有可导出的工作表。',
    )
  }

  try {
    const data = await target.xlsx.writeBuffer()
    return new Uint8Array(data as unknown as ArrayBuffer)
  } catch {
    throw new SpreadsheetExportError(
      'XLSX_EXPORT_FAILED',
      '生成 XLSX 文件失败。',
    )
  }
}

export function createSpreadsheetExporter(
  persistence: Pick<CollaborationPersistence, 'load'>,
): SpreadsheetExporter {
  return {
    async exportXlsx(collaborationKey) {
      const update = await persistence.load(collaborationKey)
      if (!update) {
        throw new SpreadsheetExportError(
          'XLSX_EXPORT_CONTENT_EMPTY',
          '文档尚未初始化，暂时无法导出。',
        )
      }

      return exportWorkbookToXlsx(
        decodeCollaborativeWorkbookUpdate(update),
      )
    },
  }
}
