import { createRequire } from 'node:module'

import type { IDocDrawingBase, IDocumentData } from '@univerjs/core'

// Node resolves Univer's CJS entry; use the same native builder as its image UI.
const core = createRequire(import.meta.url)('@univerjs/core') as typeof import('@univerjs/core')

export const nativeWorksheetDefaults = {
  rowHeight: core.DEFAULT_WORKSHEET_ROW_HEIGHT,
  columnWidth: core.DEFAULT_WORKSHEET_COLUMN_WIDTH,
}

export function createNativeCellImageDocument(
  source: string,
  width = 60,
  height = 40,
): IDocumentData {
  const model = core.createDocumentModelWithStyle('', {})
  const drawing: IDocDrawingBase & { source: string; imageSourceType: string } = {
    unitId: model.getUnitId(),
    subUnitId: model.getUnitId(),
    drawingId: 'native-cell-image',
    drawingType: core.DrawingTypeEnum.DRAWING_IMAGE,
    imageSourceType: source.startsWith('data:') ? 'BASE64' : 'UUID',
    source,
    transform: { width, height },
    docTransform: {
      size: { width, height },
      positionH: { relativeFrom: 0, posOffset: 0 },
      positionV: { relativeFrom: 0, posOffset: 0 },
      angle: 0,
    },
    layoutType: core.PositionedObjectLayoutType.INLINE,
    behindDoc: core.BooleanNumber.FALSE,
    title: '',
    description: '',
  }
  const actions = core.BuildTextUtils.drawing.add({
    documentDataModel: model,
    drawings: [drawing],
    selection: { collapsed: true, startOffset: 0, endOffset: 0 },
  })
  if (!actions) throw new Error('Native Univer cell image fixture creation failed.')
  model.apply(actions)
  return model.getSnapshot()
}
