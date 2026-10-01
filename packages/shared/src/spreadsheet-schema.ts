/** Yjs structure version shared by spreadsheet clients and import workers. */
export const CURRENT_COLLABORATION_SCHEMA_VERSION = 13

/**
 * A persisted cell needs content beyond a standalone value-type marker.
 *
 * This rule is deliberately conservative: empty strings, style objects,
 * rich-text documents, formula metadata, custom data, and unknown future
 * properties are all retained. Only nullish fields and a standalone `t`
 * marker are considered incapable of representing visible or user data.
 */
export function isCollaborativeCellDataLogicallyEmpty(data: object): boolean {
  return !Object.entries(data).some(
    ([key, value]) => key !== 't' && value !== undefined && value !== null,
  )
}
