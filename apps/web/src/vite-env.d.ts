/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DISABLE_AUTH?: string
}

interface ImportMetaEnv {
  readonly VITE_COLLABORATION_WS_URL?: string
  readonly VITE_ENABLE_E2E_DRIVER?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

interface Window {
  __COLLABORATIVE_SHEET_E2E__?: import('./features/collaborative-sheet/services/create-collaborative-spreadsheet-lifecycle').CollaborativeSpreadsheetTestDriver
  __SPREADSHEET_VERSION_PREVIEW_E2E__?: import('./features/collaborative-sheet/services/create-standalone-spreadsheet').StandaloneSpreadsheetTestDriver
  __DOCUMENT_VERSION_PREVIEW_E2E__?: import('./features/collaborative-document/services/create-standalone-document').StandaloneDocumentTestDriver
  __COLLABORATIVE_DOCUMENT_E2E__?: import('./features/collaborative-document/services/create-standalone-document').StandaloneDocumentTestDriver
  __WEAVEOFFICE_DIAGNOSTICS__?: {
    spreadsheetInitializations: import('./features/collaborative-sheet/services/spreadsheet-initialization-performance').SpreadsheetInitializationPerformanceSnapshot[]
  }
}
