declare module 'y-leveldb' {
  import type * as Y from 'yjs'

  export class LeveldbPersistence {
    constructor(location: string)
    getAllDocNames(): Promise<string[] | null>
    getYDoc(documentId: string): Promise<Y.Doc | null>
    storeUpdate(documentId: string, update: Uint8Array): Promise<number | null>
    flushDocument(documentId: string): Promise<void | null>
    clearDocument(documentId: string): Promise<void | null>
    destroy(): Promise<void | null>
  }
}
