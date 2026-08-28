/**
 * Univer activates every sheet inserted through InsertSheetMutation unless
 * the mutation is identified as a collaboration replay.
 */
export const REMOTE_WORKSHEET_INSERT_EXECUTION_OPTIONS = {
  fromCollab: true,
  onlyLocal: true,
} as const
