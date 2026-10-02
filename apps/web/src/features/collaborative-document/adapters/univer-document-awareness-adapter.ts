import type { IDisposable } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import { DocSelectionManagerService, DocSkeletonManagerService } from '@univerjs/docs'
import { getTextRangeFromCharIndex, type TextRange } from '@univerjs/docs-ui'
import { Documents, type IRenderManagerService } from '@univerjs/engine-render'
import { DOCUMENT_SEGMENT_CONTENT_KEY } from '@weaveoffice/shared'
import type { Subscription } from 'rxjs'
import * as Y from 'yjs'

import type { LocalCollaborativeDocument } from '../collaboration'
import type { CollaborationAwareness } from '../../collaborative-sheet/collaboration/collaboration-awareness'

export interface DocumentRemoteSelection {
  clientId: number
  userName: string
  startOffset: number
  endOffset: number
  segmentId: string
  segmentPage: number
}

export interface UniverDocumentAwarenessAdapterOptions {
  awareness: CollaborationAwareness
  collaborativeDocument: LocalCollaborativeDocument
  documentId: string
  renderManager: IRenderManagerService
  selectionManager: DocSelectionManagerService
  univerAPI: FUniver
  isApplyingRemoteState(): boolean
}

/** Peer ranges use independent native render objects, never the local selection manager. */
export class UniverDocumentAwarenessAdapter {
  private readonly subscriptions: Subscription[] = []
  private readonly commandListener: IDisposable
  private readonly unsubscribeAwareness: () => void
  private readonly ranges: TextRange[] = []
  private frame: number | null = null
  private disposed = false
  private lastPublished = ''
  private lastLogicalSelection = ''
  private selectionRevision = 0
  private restoringNativeSelection = false
  private renderedSelections: DocumentRemoteSelection[] = []

  constructor(private readonly options: UniverDocumentAwarenessAdapterOptions) {
    const render = options.renderManager.getRenderUnitById(options.documentId)
    this.subscriptions.push(options.selectionManager.textSelection$.subscribe(selection => {
      if (selection.unitId !== options.documentId || options.isApplyingRemoteState() || this.restoringNativeSelection) return
      const revision = ++this.selectionRevision
      // Native editing can announce the new caret before CommandExecuted copies
      // its text into Yjs. Anchor it only after that synchronous mutation finishes.
      queueMicrotask(() => {
        if (this.disposed || revision !== this.selectionRevision || options.isApplyingRemoteState()) return
        const logicalSelection = JSON.stringify(selection.textRanges.map(range => ({
          start: range.startOffset, end: range.endOffset,
          segment: range.segmentId ?? selection.segmentId ?? '',
          page: Math.max(0, range.segmentPage ?? selection.segmentPage ?? 0),
        })))
        // Layout refreshes can emit the unchanged absolute range after a peer edit.
        // Keep its existing relative anchor instead of silently moving it backwards.
        if (logicalSelection === this.lastLogicalSelection) return
        this.lastLogicalSelection = logicalSelection
        const positions = selection.textRanges.slice(0, 20).flatMap(range => {
          const segmentId = range.segmentId ?? selection.segmentId ?? ''
          const content = this.getContent(segmentId)
          if (!content || range.startOffset < 0 || range.endOffset < range.startOffset ||
            range.endOffset > content.length) return []
          return [{
            anchor: [...Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(content, range.startOffset, -1))],
            focus: [...Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(content, range.endOffset, -1))],
            segmentId, segmentPage: Math.max(0, range.segmentPage ?? selection.segmentPage ?? 0),
          }]
        })
        const serialized = JSON.stringify(positions)
        if (serialized !== this.lastPublished) {
          this.lastPublished = serialized
          options.awareness.updateDocumentSelections(positions)
        }
      })
    }))
    if (render) this.subscriptions.push(render.with(DocSkeletonManagerService).currentSkeleton$.subscribe(() => this.schedule()))
    this.commandListener = options.univerAPI.addEvent(options.univerAPI.Event.CommandExecuted, () => this.schedule())
    this.unsubscribeAwareness = options.awareness.subscribe(() => this.schedule())
    options.collaborativeDocument.document.on('afterTransaction', this.schedule)
  }

  getRenderedSelections(): DocumentRemoteSelection[] {
    return structuredClone(this.renderedSelections)
  }

  private getContent(segmentId: string): Y.Text | undefined {
    const document = this.options.collaborativeDocument
    if (!segmentId) return document.content
    const content = (document.headers.get(segmentId) ?? document.footers.get(segmentId))?.get(DOCUMENT_SEGMENT_CONTENT_KEY)
    return content instanceof Y.Text ? content : undefined
  }

  private readonly schedule = (): void => {
    if (this.disposed || this.frame !== null) return
    this.frame = requestAnimationFrame(() => {
      this.frame = null
      this.render()
    })
  }

  private render(): void {
    this.restoreLocalSelection()
    this.clearRanges()
    const render = this.options.renderManager.getRenderUnitById(this.options.documentId)
    if (!render || !(render.mainComponent instanceof Documents)) return
    const skeleton = render.with(DocSkeletonManagerService).getSkeleton()
    if (!skeleton) return
    for (const presence of this.options.awareness.getSnapshot().connections) {
      if (presence.isLocal) continue
      for (const selection of presence.documentSelections ?? []) {
        const content = this.getContent(selection.segmentId)
        if (!content) continue
        // Untrusted/expired Awareness anchors are ignored rather than breaking the editor.
        try {
          const anchor = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(Uint8Array.from(selection.anchor)), this.options.collaborativeDocument.document)
          const focus = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(Uint8Array.from(selection.focus)), this.options.collaborativeDocument.document)
          if (!anchor || !focus || anchor.type !== content || focus.type !== content) continue
          const startOffset = Math.min(anchor.index, focus.index)
          const endOffset = Math.max(anchor.index, focus.index)
          const range = getTextRangeFromCharIndex(startOffset, endOffset, render.scene,
            render.mainComponent, skeleton, { strokeWidth: 2, stroke: presence.user.color,
              strokeActive: presence.user.color, fill: `${presence.user.color}33` },
            selection.segmentId, selection.segmentPage)
          if (!range) continue
          range.activeStatic()
          this.ranges.push(range)
          this.renderedSelections.push({ clientId: presence.clientId, userName: presence.user.name,
            startOffset, endOffset, segmentId: selection.segmentId, segmentPage: selection.segmentPage })
        } catch {
          // Invalid relative position or a segment removed by concurrent editing.
        }
      }
    }
  }

  /** Keep the native caret at its relative anchor after peer edits, without focus/scroll changes. */
  private restoreLocalSelection(): void {
    const target = { unitId: this.options.documentId, subUnitId: this.options.documentId }
    const current = this.options.selectionManager.getSelectionInfo(target)
    if (!current || this.options.isApplyingRemoteState()) return
    const local = this.options.awareness.getSnapshot().connections.find(connection => connection.isLocal)
    const ranges = (local?.documentSelections ?? []).flatMap(selection => {
      const content = this.getContent(selection.segmentId)
      if (!content) return []
      try {
        const anchor = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(Uint8Array.from(selection.anchor)), this.options.collaborativeDocument.document)
        const focus = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(Uint8Array.from(selection.focus)), this.options.collaborativeDocument.document)
        if (!anchor || !focus || anchor.type !== content || focus.type !== content) return []
        return [{ startOffset: Math.min(anchor.index, focus.index), endOffset: Math.max(anchor.index, focus.index),
          segmentId: selection.segmentId, segmentPage: selection.segmentPage,
          collapsed: anchor.index === focus.index }]
      } catch { return [] }
    })
    if (!ranges.length) return
    const logical = JSON.stringify(ranges.map(range => ({ start: range.startOffset, end: range.endOffset,
      segment: range.segmentId, page: range.segmentPage })))
    if (logical === this.lastLogicalSelection) return
    this.lastLogicalSelection = logical
    this.restoringNativeSelection = true
    try {
      this.options.selectionManager.replaceDocRanges(ranges, target, current.isEditing,
        { ...current.options, shouldFocus: false })
    } finally { this.restoringNativeSelection = false }
  }

  private clearRanges(): void {
    for (const range of this.ranges.splice(0)) range.dispose()
    this.renderedSelections = []
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.frame !== null) cancelAnimationFrame(this.frame)
    for (const subscription of this.subscriptions) subscription.unsubscribe()
    this.commandListener.dispose()
    this.unsubscribeAwareness()
    this.options.collaborativeDocument.document.off('afterTransaction', this.schedule)
    this.options.awareness.updateDocumentSelections([])
    this.clearRanges()
  }
}
