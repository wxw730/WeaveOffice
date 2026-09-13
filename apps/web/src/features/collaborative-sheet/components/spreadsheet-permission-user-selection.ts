import type { ICollaborator } from '@univerjs/protocol'

import type { SpreadsheetPermissionViewMode } from '../collaboration'

export function spreadsheetPermissionCollaboratorUserId(
  collaborator: ICollaborator,
): string {
  return collaborator.subject?.userID ?? collaborator.id
}

export function uniqueSpreadsheetPermissionCollaborators(
  collaborators: readonly ICollaborator[],
): ICollaborator[] {
  return Array.from(
    new Map(
      collaborators.map((collaborator) => [
        spreadsheetPermissionCollaboratorUserId(collaborator),
        collaborator,
      ]),
    ).values(),
  )
}

/**
 * Keeps edit and view membership mutually exclusive.
 *
 * Under specified-view mode, removing an editor means downgrading that user to
 * view-only. Without this transition the user loses View permission as well,
 * and Univer correctly masks the protected cell even though its Yjs data is
 * still present.
 */
export function reconcileSpreadsheetPermissionEditSelection(
  previousEditSelection: readonly ICollaborator[],
  nextEditSelection: readonly ICollaborator[],
  currentViewSelection: readonly ICollaborator[],
  viewMode: SpreadsheetPermissionViewMode,
  readerRole: ICollaborator['role'],
): {
  editSelection: ICollaborator[]
  viewSelection: ICollaborator[]
} {
  const editSelection = uniqueSpreadsheetPermissionCollaborators(
    nextEditSelection,
  )
  const nextEditUserIds = new Set(
    editSelection.map(spreadsheetPermissionCollaboratorUserId),
  )
  const downgradedViewers =
    viewMode === 'specified'
      ? previousEditSelection
          .filter(
            (collaborator) =>
              !nextEditUserIds.has(
                spreadsheetPermissionCollaboratorUserId(collaborator),
              ),
          )
          .map((collaborator) => ({
            ...collaborator,
            role: readerRole,
          }))
      : []
  const viewSelection =
    viewMode === 'specified'
      ? uniqueSpreadsheetPermissionCollaborators([
          ...currentViewSelection,
          ...downgradedViewers,
        ]).filter(
          (collaborator) =>
            !nextEditUserIds.has(
              spreadsheetPermissionCollaboratorUserId(collaborator),
            ),
        )
      : []

  return { editSelection, viewSelection }
}
