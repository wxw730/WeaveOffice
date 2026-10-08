import type { IDocumentData, ImageSourceType } from '@univerjs/core'
import { parseDocumentFileSource } from '@weaveoffice/shared'

const IMAGE_SOURCE_URL = 'URL' as ImageSourceType
const IMAGE_SOURCE_UUID = 'UUID' as ImageSourceType

export interface DocumentImageStorageContext {
  collaborationKey: string
  shareToken?: string
}

/** Only the persisted drawing sources are needed to restore runtime URLs. */
export interface DocumentImageReferences {
  drawings?: Record<string, object>
  headers?: Record<string, { drawings?: Record<string, object> }>
  footers?: Record<string, { drawings?: Record<string, object> }>
}

export function documentFilePath(
  context: DocumentImageStorageContext,
  fileId: string,
): string {
  const query = new URLSearchParams()
  if (context.shareToken) query.set('shareToken', context.shareToken)
  const suffix = query.size > 0 ? `?${query.toString()}` : ''
  return `/api/v1/documents/${encodeURIComponent(context.collaborationKey)}/files/${encodeURIComponent(fileId)}${suffix}`
}

/** Keeps persisted object-storage references on Univer's UUID loading path. */
export function normalizeDocumentImageDrawing<T extends object>(
  drawing: T,
): T {
  const sourceData = drawing as Record<string, unknown>
  if (
    typeof sourceData.source !== 'string' ||
    !parseDocumentFileSource(sourceData.source) ||
    sourceData.imageSourceType === IMAGE_SOURCE_UUID
  ) {
    return drawing
  }

  return {
    ...drawing,
    imageSourceType: IMAGE_SOURCE_UUID,
  }
}

export function normalizeDocumentImageDrawings<T extends object>(
  drawings: Record<string, T> | undefined,
): Record<string, T> | undefined {
  if (!drawings) return undefined

  return Object.fromEntries(
    Object.entries(drawings).map(([drawingId, drawing]) => [
      drawingId,
      normalizeDocumentImageDrawing(drawing),
    ]),
  )
}

/** Materializes a stable file marker as an authenticated same-origin URL. */
export function materializeDocumentImageDrawing<T extends object>(
  drawing: T,
  context: DocumentImageStorageContext,
): T {
  const sourceData = drawing as Record<string, unknown>
  if (typeof sourceData.source !== 'string') return drawing

  const reference = parseDocumentFileSource(sourceData.source)
  if (!reference) return drawing

  return {
    ...drawing,
    imageSourceType: IMAGE_SOURCE_URL,
    source: documentFilePath(context, reference.fileId),
  }
}

export function materializeDocumentImageDrawings<T extends object>(
  drawings: Record<string, T> | undefined,
  context: DocumentImageStorageContext,
): Record<string, T> | undefined {
  if (!drawings) return undefined

  return Object.fromEntries(
    Object.entries(drawings).map(([drawingId, drawing]) => [
      drawingId,
      materializeDocumentImageDrawing(drawing, context),
    ]),
  )
}

function isMaterializedDocumentFilePath(
  source: string,
  context: DocumentImageStorageContext,
  fileId: string,
): boolean {
  const comparisonOrigin = 'http://weaveoffice.local'

  try {
    const actual = new URL(source, comparisonOrigin)
    const expected = new URL(
      documentFilePath(context, fileId),
      comparisonOrigin,
    )
    const runtimeOrigin =
      typeof location === 'undefined' ? undefined : location.origin
    return (
      actual.pathname === expected.pathname &&
      actual.search === expected.search &&
      (actual.origin === expected.origin || actual.origin === runtimeOrigin)
    )
  } catch {
    return false
  }
}

/** Restores a materialized URL to the stable marker already stored in Yjs. */
export function persistDocumentImageDrawing<T extends object>(
  drawing: T,
  persistedDrawing: object | undefined,
  context: DocumentImageStorageContext,
): T {
  const sourceData = drawing as Record<string, unknown>
  const persistedSourceData = persistedDrawing as
    | Record<string, unknown>
    | undefined
  const persistedSource = persistedSourceData?.source

  if (
    typeof sourceData.source === 'string' &&
    typeof persistedSource === 'string'
  ) {
    const reference = parseDocumentFileSource(persistedSource)
    if (
      reference &&
      isMaterializedDocumentFilePath(
        sourceData.source,
        context,
        reference.fileId,
      )
    ) {
      return {
        ...drawing,
        imageSourceType: IMAGE_SOURCE_UUID,
        source: persistedSource,
      }
    }
  }

  return normalizeDocumentImageDrawing(drawing)
}

export function persistDocumentImageDrawings<T extends object>(
  drawings: Record<string, T> | undefined,
  persistedDrawings: Record<string, object> | undefined,
  context: DocumentImageStorageContext,
): Record<string, T> | undefined {
  if (!drawings) return undefined

  return Object.fromEntries(
    Object.entries(drawings).map(([drawingId, drawing]) => [
      drawingId,
      persistDocumentImageDrawing(
        drawing,
        persistedDrawings?.[drawingId],
        context,
      ),
    ]),
  )
}

type DocumentReferenceSources = NonNullable<IDocumentData['headers']> | NonNullable<IDocumentData['footers']>

function mapReferenceSourceDrawings(
  sources: DocumentReferenceSources | undefined,
  mapper: (
    drawings: IDocumentData['drawings'],
    sourceId: string,
  ) => IDocumentData['drawings'],
): typeof sources {
  if (!sources) return undefined

  return Object.fromEntries(
    Object.entries(sources).map(([sourceId, source]) => [
      sourceId,
      {
        ...source,
        drawings: mapper(source.drawings, sourceId),
      },
    ]),
  ) as typeof sources
}

export function normalizeDocumentImageDocument(
  documentData: IDocumentData,
): IDocumentData {
  return {
    ...documentData,
    drawings: normalizeDocumentImageDrawings(documentData.drawings),
    headers: mapReferenceSourceDrawings(
      documentData.headers,
      (drawings) => normalizeDocumentImageDrawings(drawings),
    ) as IDocumentData['headers'],
    footers: mapReferenceSourceDrawings(
      documentData.footers,
      (drawings) => normalizeDocumentImageDrawings(drawings),
    ) as IDocumentData['footers'],
  }
}

export function materializeDocumentImageDocument(
  documentData: IDocumentData,
  context: DocumentImageStorageContext,
): IDocumentData {
  return {
    ...documentData,
    drawings: materializeDocumentImageDrawings(documentData.drawings, context),
    headers: mapReferenceSourceDrawings(
      documentData.headers,
      (drawings) => materializeDocumentImageDrawings(drawings, context),
    ) as IDocumentData['headers'],
    footers: mapReferenceSourceDrawings(
      documentData.footers,
      (drawings) => materializeDocumentImageDrawings(drawings, context),
    ) as IDocumentData['footers'],
  }
}

export function persistDocumentImageDocument(
  documentData: IDocumentData,
  persistedDocument: DocumentImageReferences,
  context: DocumentImageStorageContext,
): IDocumentData {
  return {
    ...documentData,
    drawings: persistDocumentImageDrawings(
      documentData.drawings,
      persistedDocument.drawings,
      context,
    ),
    headers: mapReferenceSourceDrawings(
      documentData.headers,
      (drawings, sourceId) =>
        persistDocumentImageDrawings(
          drawings,
          persistedDocument.headers?.[sourceId]?.drawings,
          context,
        ),
    ) as IDocumentData['headers'],
    footers: mapReferenceSourceDrawings(
      documentData.footers,
      (drawings, sourceId) =>
        persistDocumentImageDrawings(
          drawings,
          persistedDocument.footers?.[sourceId]?.drawings,
          context,
        ),
    ) as IDocumentData['footers'],
  }
}

interface CellDocumentWithDrawings {
  drawings?: Record<string, object>
}

interface CellDataWithDocument {
  p?: CellDocumentWithDrawings | null
}

export function materializeDocumentImageCellData<T extends object>(
  cellData: T,
  context: DocumentImageStorageContext,
): T {
  const cell = cellData as CellDataWithDocument
  if (!cell.p?.drawings) return cellData

  return {
    ...cellData,
    p: {
      ...cell.p,
      drawings: materializeDocumentImageDrawings(cell.p.drawings, context),
    },
  }
}

export function persistDocumentImageCellData<T extends object>(
  cellData: T,
  persistedCellData: object | undefined,
  context: DocumentImageStorageContext,
): T {
  const cell = cellData as CellDataWithDocument
  if (!cell.p?.drawings) return cellData

  const persistedCell = persistedCellData as CellDataWithDocument | undefined
  return {
    ...cellData,
    p: {
      ...cell.p,
      drawings: persistDocumentImageDrawings(
        cell.p.drawings,
        persistedCell?.p?.drawings,
        context,
      ),
    },
  }
}
