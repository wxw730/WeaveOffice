export interface CollaborativeSpreadsheetNoteAuthor {
  userId: string
  displayName: string
}

/**
 * Persisted note content. Its containing Y.Map key is the stable
 * `rowId:columnId` cell identity, so coordinates never become the source of
 * truth.
 */
export interface CollaborativeSpreadsheetNote {
  id: string
  content: string
  width: number
  height: number
  createdAt: number
  createdBy: CollaborativeSpreadsheetNoteAuthor
  updatedAt: number
  updatedBy: CollaborativeSpreadsheetNoteAuthor
}
