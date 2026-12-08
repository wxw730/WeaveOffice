export const XLSX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

export const MAX_XLSX_FILE_SIZE_BYTES = 20 * 1024 * 1024

export const XLS_MIME_TYPE = 'application/vnd.ms-excel'
export const MAX_XLS_FILE_SIZE_BYTES = MAX_XLSX_FILE_SIZE_BYTES

/** Legacy BIFF5/8 workbooks use an OLE compound container, not ZIP or HTML. */
export function hasXlsContainerSignature(data: Uint8Array): boolean {
  return [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
    .every((byte, index) => data[index] === byte)
}
