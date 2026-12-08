export * from './collaborative-workbook-encoder.js'
export * from './xlsx-importer.js'
import type { ImportXlsxOptions, SpreadsheetImportResult } from './xlsx-importer.js'

/** Do not load the legacy parser for existing XLSX imports or API startup. */
export async function importXlsWorkbook(data: Uint8Array, options: ImportXlsxOptions): Promise<SpreadsheetImportResult> {
  return (await import('./xls-importer.js')).importXlsWorkbook(data, options)
}
