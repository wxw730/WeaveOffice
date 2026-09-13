export interface SpreadsheetReadOnlyPolicy {
  allowCopy: boolean
  disableSelection: boolean
}

export function resolveSpreadsheetReadOnlyPolicy(options: {
  allowCopyInReadOnly?: boolean
  readOnly?: boolean
}): SpreadsheetReadOnlyPolicy {
  const allowCopy =
    options.readOnly === true && options.allowCopyInReadOnly === true

  return {
    allowCopy,
    disableSelection: options.readOnly === true && !allowCopy,
  }
}
