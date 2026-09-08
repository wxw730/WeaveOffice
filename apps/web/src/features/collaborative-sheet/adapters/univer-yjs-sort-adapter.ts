import {
  ICommandService,
  type IDisposable,
  type IRange,
} from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import {
  ReorderRangeMutation,
  SetRangeValuesMutation,
  type IReorderRangeMutationParams,
  type ISetRangeValuesMutationParams,
} from '@univerjs/sheets'

import {
  toCollaborativeCellData,
  type LocalCollaborativeWorkbook,
} from '../collaboration'
import type { UniverYjsRemoteApplyGuard } from './univer-yjs-remote-apply-guard'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isDimensionIndex(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0
}

function isRange(value: unknown): value is IRange {
  return (
    isRecord(value) &&
    isDimensionIndex(value.startRow) &&
    isDimensionIndex(value.endRow) &&
    isDimensionIndex(value.startColumn) &&
    isDimensionIndex(value.endColumn) &&
    value.startRow <= value.endRow &&
    value.startColumn <= value.endColumn
  )
}

function toReorderRangeParams(
  value: unknown,
): IReorderRangeMutationParams | undefined {
  if (
    !isRecord(value) ||
    typeof value.unitId !== 'string' ||
    typeof value.subUnitId !== 'string' ||
    !isRange(value.range) ||
    !isRecord(value.order)
  ) {
    return undefined
  }

  const order: Record<number, number> = {}

  for (const [targetRowKey, sourceRow] of Object.entries(value.order)) {
    const targetRow = Number(targetRowKey)

    if (!isDimensionIndex(targetRow) || !isDimensionIndex(sourceRow)) {
      return undefined
    }

    if (
      targetRow < value.range.startRow ||
      targetRow > value.range.endRow ||
      sourceRow < value.range.startRow ||
      sourceRow > value.range.endRow
    ) {
      return undefined
    }

    order[targetRow] = sourceRow
  }

  if (Object.keys(order).length === 0) {
    return undefined
  }

  return {
    unitId: value.unitId,
    subUnitId: value.subUnitId,
    range: value.range,
    order,
  }
}

export interface UniverYjsSortAdapterOptions {
  cellTransactionOrigin: unknown
  collaborativeWorkbook: LocalCollaborativeWorkbook
  remoteApplyGuard: UniverYjsRemoteApplyGuard
  univerAPI: FUniver
  workbookId: string
}

/** Synchronizes a completed sort as one cell transaction and fixes moved formulas. */
export class UniverYjsSortAdapter {
  private readonly commandExecutedListener: IDisposable
  private disposed = false

  constructor(private readonly options: UniverYjsSortAdapterOptions) {
    this.commandExecutedListener = options.univerAPI.addEvent(
      options.univerAPI.Event.CommandExecuted,
      (event) => {
        if (event.id === ReorderRangeMutation.id) {
          this.handleReorderRange(event.params as unknown)
        }
      },
    )
  }

  dispose(): void {
    if (this.disposed) {
      return
    }

    this.disposed = true
    this.commandExecutedListener.dispose()
  }

  private handleReorderRange(rawParams: unknown): void {
    if (this.disposed || this.options.remoteApplyGuard.isApplying) {
      return
    }

    const params = toReorderRangeParams(rawParams)

    if (!params || params.unitId !== this.options.workbookId) {
      return
    }

    const collaborativeSheet =
      this.options.collaborativeWorkbook.getSheet(params.subUnitId)
    const workbook = this.options.univerAPI.getWorkbook(params.unitId)
    const worksheet = workbook?.getSheetBySheetId(params.subUnitId)

    if (!collaborativeSheet || !workbook || !worksheet) {
      return
    }

    const rangeData = worksheet
      .getRange(
        params.range.startRow,
        params.range.startColumn,
        params.range.endRow - params.range.startRow + 1,
        params.range.endColumn - params.range.startColumn + 1,
      )
      .getCellDataGrid()
    const formulaCorrections: NonNullable<
      ISetRangeValuesMutationParams['cellValue']
    > = {}

    for (
      let targetRow = params.range.startRow;
      targetRow <= params.range.endRow;
      targetRow += 1
    ) {
      const sourceRow = params.order[targetRow]

      if (sourceRow === undefined || sourceRow === targetRow) {
        continue
      }

      for (
        let column = params.range.startColumn;
        column <= params.range.endColumn;
        column += 1
      ) {
        const data =
          rangeData[targetRow - params.range.startRow]?.[
            column - params.range.startColumn
          ]

        if (typeof data?.f !== 'string' || data.f.length === 0) {
          continue
        }

        const correctedFormula = this.options.univerAPI
          .getFormula()
          .moveFormulaRefOffset(data.f, 0, targetRow - sourceRow)

        if (correctedFormula === data.f) {
          continue
        }

        const rowCorrections = formulaCorrections[targetRow] ?? {}
        rowCorrections[column] = { f: correctedFormula }
        formulaCorrections[targetRow] = rowCorrections
        data.f = correctedFormula
      }
    }

    if (Object.keys(formulaCorrections).length > 0) {
      const commandService = worksheet.getInject().get(ICommandService)

      this.options.remoteApplyGuard.run(() => {
        commandService.syncExecuteCommand(
          SetRangeValuesMutation.id,
          {
            unitId: params.unitId,
            subUnitId: params.subUnitId,
            cellValue: formulaCorrections,
          },
          { onlyLocal: true },
        )
      })
    }

    const styles = workbook.getWorkbook().getStyles()

    this.options.collaborativeWorkbook.document.transact(() => {
      for (
        let row = params.range.startRow;
        row <= params.range.endRow;
        row += 1
      ) {
        for (
          let column = params.range.startColumn;
          column <= params.range.endColumn;
          column += 1
        ) {
          const data =
            rangeData[row - params.range.startRow]?.[
              column - params.range.startColumn
            ] ?? null

          if (data === null) {
            collaborativeSheet.deleteCell(row, column)
          } else {
            collaborativeSheet.setCell(
              row,
              column,
              toCollaborativeCellData(
                data,
                styles.getStyleByCell(data) ?? undefined,
              ),
            )
          }
        }
      }
    }, this.options.cellTransactionOrigin)
  }
}

export function createUniverYjsSortAdapter(
  options: UniverYjsSortAdapterOptions,
): UniverYjsSortAdapter {
  return new UniverYjsSortAdapter(options)
}
