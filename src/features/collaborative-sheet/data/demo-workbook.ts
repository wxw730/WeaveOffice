import type { IWorkbookData } from '@univerjs/core'
import {
  BooleanNumber,
  HorizontalAlign,
  LocaleType,
  VerticalAlign,
} from '@univerjs/core'

export function createDemoWorkbook(): IWorkbookData {
  return {
    id: 'standalone-demo-workbook',
    locale: LocaleType.ZH_CN,
    name: '本地预算表',
    appVersion: '0.1.0',
    styles: {
      header: {
        bg: { rgb: '#E8F0FE' },
        bl: 1,
        ht: HorizontalAlign.CENTER,
        vt: VerticalAlign.MIDDLE,
      },
      money: {
        n: { pattern: '¥#,##0.00' },
      },
      total: {
        bg: { rgb: '#E6F4EA' },
        bl: 1,
        n: { pattern: '¥#,##0.00' },
      },
    },
    sheetOrder: ['budget-sheet'],
    sheets: {
      'budget-sheet': {
        id: 'budget-sheet',
        name: '预算',
        rowCount: 100,
        columnCount: 26,
        freeze: {
          startRow: 1,
          startColumn: 0,
          xSplit: 0,
          ySplit: 1,
        },
        rowData: {
          0: { h: 34, ia: BooleanNumber.FALSE },
          1: { h: 30, ia: BooleanNumber.FALSE },
          2: { h: 30, ia: BooleanNumber.FALSE },
          3: { h: 30, ia: BooleanNumber.FALSE },
          4: { h: 32, ia: BooleanNumber.FALSE },
        },
        columnData: {
          0: { w: 180 },
          1: { w: 110 },
          2: { w: 110 },
          3: { w: 150 },
        },
        cellData: {
          0: {
            0: { v: '项目', s: 'header' },
            1: { v: '单价', s: 'header' },
            2: { v: '数量', s: 'header' },
            3: { v: '金额', s: 'header' },
          },
          1: {
            0: { v: '设计', t: 1 },
            1: { v: 1200, t: 2, s: 'money' },
            2: { v: 3, t: 2 },
            3: { f: '=B2*C2', t: 2, s: 'money' },
          },
          2: {
            0: { v: '开发', t: 1 },
            1: { v: 2200, t: 2, s: 'money' },
            2: { v: 3, t: 2 },
            3: { f: '=B3*C3', t: 2, s: 'money' },
          },
          3: {
            0: { v: '测试', t: 1 },
            1: { v: 800, t: 2, s: 'money' },
            2: { v: 26, t: 2 },
            3: { f: '=B4*C4', t: 2, s: 'money' },
          },
          4: {
            0: { v: '合计', s: 'total' },
            1: { s: 'total' },
            2: { s: 'total' },
            3: { f: '=SUM(D2:D4)', t: 2, s: 'total' },
          },
        },
        showGridlines: BooleanNumber.TRUE,
      },
    },
  }
}
