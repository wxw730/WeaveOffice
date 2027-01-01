/** Stable, runtime-neutral Office conversion protocol and resource budgets. */
export const OFFICE_CONVERSION_PROTOCOL_VERSION = 1
export type OfficeConversionOperation = 'import-xls' | 'import-xlsx' | 'import-docx' | 'export-xlsx' | 'export-docx'
export interface OfficeConversionLimits {
  maxInputBytes: number
  maxArchiveEntries: number
  maxInflatedBytes: number
  maxEntryBytes: number
  maxXmlBytes: number
  maxSpreadsheetXmlBytes: number
  maxXmlTotalBytes: number
  maxXmlDepth: number
  maxXmlElements: number
  maxImages: number
  maxImageBytes: number
  maxImageTotalBytes: number
  maxStyledCells: number
  maxStyleDefinitions: number
  maxWorksheets: number
  maxRows: number
  maxColumns: number
  maxContentCells: number
  maxDocCharacters: number
  maxDocParagraphs: number
  maxDocTables: number
  maxDocTableRows: number
  maxDocTableColumns: number
  maxDocTableCells: number
}
const MiB = 1024 * 1024
export const DEFAULT_OFFICE_CONVERSION_LIMITS: Readonly<OfficeConversionLimits> = Object.freeze({
  maxInputBytes: 20 * MiB, maxArchiveEntries: 10_000, maxInflatedBytes: 256 * MiB,
  maxEntryBytes: 32 * MiB, maxXmlBytes: 12 * MiB, maxSpreadsheetXmlBytes: 64 * MiB, maxXmlTotalBytes: 128 * MiB,
  maxXmlDepth: 128, maxXmlElements: 4_000_000,
  maxImages: 1_000, maxImageBytes: 10 * MiB, maxImageTotalBytes: 64 * MiB,
  maxStyledCells: 2_000_000, maxStyleDefinitions: 100_000,
  maxWorksheets: 100, maxRows: 100_000, maxColumns: 16_384, maxContentCells: 500_000,
  maxDocCharacters: 2_000_000, maxDocParagraphs: 100_000, maxDocTables: 1_000,
  maxDocTableRows: 10_000, maxDocTableColumns: 512, maxDocTableCells: 500_000,
})
export class OfficeConversionError extends Error {
  constructor(readonly code: string, message: string, readonly statusCode = 503) {
    super(message)
    this.name = 'OfficeConversionError'
  }
}
