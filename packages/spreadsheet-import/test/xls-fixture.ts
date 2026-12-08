import XLSX from '@e965/xlsx'

interface Compound {
  FileIndex: Array<{ name: string; type: number; content: Uint8Array; size: number }>
  FullPaths: string[]
}
const CFB = XLSX.CFB as unknown as {
  read(data: Buffer, options: { type: 'buffer' }): Compound
  write(compound: Compound, options: { type: 'buffer' }): Buffer
}

export function rewriteXlsStream(data: Buffer, transform: (stream: Buffer) => Buffer): Buffer {
  const compound = CFB.read(data, { type: 'buffer' })
  const entry = compound.FileIndex.find(item => item.type === 2 && /^(Workbook|Book)$/u.test(item.name))!
  const bytes = transform(Buffer.from(entry.content).subarray(0, entry.size))
  entry.content = bytes
  entry.size = bytes.byteLength
  return CFB.write(compound, { type: 'buffer' })
}

/** A genuine BIFF8 Formula record, since SheetJS's XLS writer emits cached values. */
function withFormula(data: Buffer): Buffer {
  return rewriteXlsStream(data, stream => {
    const records: Buffer[] = []
    const offsets = new Map<number, number>()
    let size = 0, foundFormula = false, rowsAdded = false
    for (let offset = 0; offset < stream.length;) {
      offsets.set(offset, size)
      const id = stream.readUInt16LE(offset), length = stream.readUInt16LE(offset + 2)
      const record = Buffer.from(stream.subarray(offset, offset + 4 + length))
      if (id === 0x0203 && record.readUInt16LE(4) === 1 && record.readUInt16LE(6) === 3) {
        const tokens = Buffer.from([0x44, 1, 0, 1, 0, 0x44, 1, 0, 2, 0, 0x05]) // $B$2*$C$2
        const formula = Buffer.alloc(4 + 22 + tokens.length)
        formula.writeUInt16LE(0x0006, 0)
        formula.writeUInt16LE(formula.length - 4, 2)
        record.copy(formula, 4, 4, 10) // row, column and XF
        formula.writeDoubleLE(27, 10)
        formula.writeUInt16LE(tokens.length, 24)
        tokens.copy(formula, 26)
        records.push(formula)
        size += formula.length
        foundFormula = true
      } else { records.push(record); size += record.length }
      if (!rowsAdded && id === 0x0809 && record.readUInt16LE(6) === 0x0010) {
        // The community writer does not emit ROW records for XLS. Add valid
        // native BIFF records to exercise actual row height/hidden-row import.
        for (const [row, flags] of [[0, 0x40], [2, 0x20]] as const) {
          const rowRecord = Buffer.alloc(20)
          rowRecord.writeUInt16LE(0x0208, 0)
          rowRecord.writeUInt16LE(16, 2)
          rowRecord.writeUInt16LE(row, 4)
          rowRecord.writeUInt16LE(8, 8)
          rowRecord.writeUInt16LE(480, 10)
          rowRecord.writeUInt32LE(flags, 16)
          records.push(rowRecord)
          size += rowRecord.length
        }
        rowsAdded = true
      }
      offset += 4 + length
    }
    if (!foundFormula) throw new Error('XLS formula fixture: expected NUMBER record')
    for (const record of records) if (record.readUInt16LE(0) === 0x0085) {
      const position = offsets.get(record.readUInt32LE(4))
      if (position === undefined) throw new Error('Invalid XLS worksheet offset')
      record.writeUInt32LE(position, 4)
    }
    return Buffer.concat(records)
  })
}

export function createXlsFixture(date1904 = false, bookType: 'biff8' | 'biff5' = 'biff8'): Buffer {
  const workbook = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet([
    ['工号', '单价', '数量', '金额', '日期', '备注', '是否有效'],
    ['00123', 9, 3, 27, 10, '第一行\n第二行', true],
    ['=1+1', 0, -2, '中文与 Emoji 😀', 0, '', false],
  ])
  sheet.E2!.z = 'yyyy-mm-dd'
  sheet.D2!.z = '#,##0.00'
  sheet.H2 = { t: 'e', v: 7 } // #DIV/0!
  sheet['!ref'] = 'A1:H5'
  sheet.A5 = { t: 's', v: '合并标题' }
  sheet['!merges'] = [{ s: { r: 4, c: 0 }, e: { r: 4, c: 2 } }]
  sheet['!rows'] = [{ hpt: 24 }, {}, { hidden: true }]
  sheet['!cols'] = [{ wch: 16 }, { wch: 12 }, { hidden: true }]
  const firstName = bookType === 'biff5' ? 'Sales' : '销售表'
  const secondName = bookType === 'biff5' ? 'Hidden' : '隐藏表'
  XLSX.utils.book_append_sheet(workbook, sheet, firstName)
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['隐藏表数据']]), secondName)
  workbook.Workbook = { WBProps: { date1904 }, Sheets: [{ name: firstName, Hidden: 0 }, { name: secondName, Hidden: 1 }] }
  const bytes = XLSX.write(workbook, { type: 'buffer', bookType }) as Buffer
  return bookType === 'biff8' ? withFormula(bytes) : bytes
}
