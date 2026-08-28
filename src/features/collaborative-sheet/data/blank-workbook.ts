import type { IWorkbookData } from '@univerjs/core'
import { BooleanNumber, LocaleType } from '@univerjs/core'

export function createBlankWorkbook(documentId: string): IWorkbookData {
  return {
    id: `spreadsheet-${documentId}`,
    locale: LocaleType.ZH_CN,
    name: '协作表格',
    appVersion: '0.1.0',
    styles: {},
    sheetOrder: ['sheet-1'],
    sheets: {
      'sheet-1': {
        id: 'sheet-1',
        name: '工作表1',
        rowCount: 1000,
        columnCount: 26,
        cellData: {},
        showGridlines: BooleanNumber.TRUE,
      },
    },
  }
}
