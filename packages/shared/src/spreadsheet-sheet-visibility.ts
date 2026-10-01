import * as Y from 'yjs'

/** Simultaneous legal hides must leave a deterministic visible sheet on every runtime. */
export function readSpreadsheetSheetHidden(sheets: Y.Map<Y.Map<unknown>>, sheetId: string): 0 | 1 | 2 {
  const read = (id: string): 0 | 1 | 2 => {
    const config = sheets.get(id)?.get('config')
    const hidden = config instanceof Y.Map ? Number(config.get('hidden') ?? 0) : 0
    return hidden === 1 || hidden === 2 ? hidden : 0
  }
  const ids = [...sheets.keys()].sort()
  return ids[0] === sheetId && ids.every(id => read(id) !== 0) ? 0 : read(sheetId)
}
