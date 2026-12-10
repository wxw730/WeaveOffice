import type { IDisposable, IPermissionService, IRange } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import {
  Shape, SHEET_VIEWPORT_KEY,
  type IShapeProps, type IViewportInfo, type UniverRenderingContext,
  type IRender, type IRenderManagerService, type SpreadsheetSkeleton,
} from '@univerjs/engine-render'
import { SheetSkeletonManagerService } from '@univerjs/sheets-ui'
import type { CollaborationAwareness, CollaborationPresence } from '../collaboration/collaboration-awareness'

interface EditingPeer {
  clientId: number
  name: string
  color: string
  sheetId: string
  range: IRange
}
interface EditingBox extends EditingPeer { left: number; top: number; right: number; bottom: number }
const DATA_VIEWPORTS = new Set<string>([
  SHEET_VIEWPORT_KEY.VIEW_MAIN, SHEET_VIEWPORT_KEY.VIEW_MAIN_LEFT_TOP,
  SHEET_VIEWPORT_KEY.VIEW_MAIN_TOP, SHEET_VIEWPORT_KEY.VIEW_MAIN_LEFT,
])
// Dedicated, uncached overlay layer. Never use highlightRanges/SelectionControl:
// their refresh path recreates every native mark, once for every peer.
const OVERLAY_LAYER = 100
export const EDITING_PRESENCE_KEY = 'weaveoffice-editing-presence'

/** One passive, reusable native Canvas object for the entire editor. */
export class EditingPresenceShape extends Shape<IShapeProps> {
  private boxes: EditingBox[] = []
  private boxesSignature = '[]'
  constructor(workbookId: string) {
    super(`${EDITING_PRESENCE_KEY}:${workbookId}`, { evented: false })
  }
  setBoxes(boxes: EditingBox[]): void {
    const signature = JSON.stringify(boxes)
    if (signature === this.boxesSignature) return
    this.boxesSignature = signature
    this.boxes = boxes
    this.makeDirtyNoDebounce()
  }
  /** Read-only snapshot, also useful for isolated renderer regression tests. */
  getEditingPeers(): readonly EditingBox[] { return this.boxes }
  override isRender(): boolean { return false } // Do our own per-viewport culling.
  protected override _draw(ctx: UniverRenderingContext, info?: IViewportInfo): void {
    if (!info || !DATA_VIEWPORTS.has(info.viewportKey)) return
    const bound = info.viewBound
    const stacked = new Map<string, number>()
    ctx.save()
    ctx.font = '12px sans-serif'
    ctx.textAlign = 'right'
    ctx.textBaseline = 'top'
    ctx.lineWidth = 2
    for (const box of this.boxes) {
      if (box.right < bound.left || box.left > bound.right || box.bottom < bound.top || box.top > bound.bottom) continue
      ctx.strokeStyle = box.color
      ctx.strokeRect(box.left, box.top, box.right - box.left, box.bottom - box.top)
      if (box.right > bound.right || box.bottom > bound.bottom) continue
      // Same-cell contenders (or multiple connections) retain every name.
      const corner = `${box.right}:${box.bottom}`
      const line = stacked.get(corner) ?? 0
      stacked.set(corner, line + 1)
      const name = box.name.slice(0, 40)
      const width = Math.min(250, ctx.measureText(name).width + 8)
      const right = Math.min(bound.right - 3, Math.max(bound.left + width, box.right))
      const top = Math.max(bound.top + 2, Math.min(bound.bottom - 17, box.bottom + 3 + line * 17))
      ctx.fillStyle = 'rgba(255,255,255,0.94)'
      ctx.fillRect(right - width, top, width, 16)
      ctx.fillStyle = box.color
      ctx.fillText(name, right - 4, top + 1, 242)
    }
    ctx.restore()
  }
}

export interface UniverEditingPresenceOptions {
  awareness: CollaborationAwareness
  univerAPI: FUniver
  workbookId: string
  renderManager: IRenderManagerService
  permissionService: Pick<IPermissionService, 'permissionPointUpdate$'>
}

function peer(presence: CollaborationPresence): EditingPeer[] {
  const edit = presence.editingCell
  return presence.isLocal || !edit ? [] : [{ clientId: presence.clientId, name: presence.user.name,
    color: presence.user.color, sheetId: edit.sheetId, range: edit.range }]
}

/** Editing state only. Does not publish selections, mutate cells, or own locks. */
export class UniverEditingPresenceAdapter implements IDisposable {
  private peers: EditingPeer[] = []
  private signature = ''
  private render: IRender | undefined
  private shape: EditingPresenceShape | undefined
  private skeletons: SheetSkeletonManagerService | undefined
  private readonly subscriptions: { unsubscribe(): void }[] = []
  private renderSubscriptions: { unsubscribe(): void }[] = []
  private frame: number | undefined
  private disposed = false
  private readonly unsubscribeAwareness: () => void

  constructor(private readonly options: UniverEditingPresenceOptions) {
    this.subscriptions.push(options.renderManager.created$.subscribe(render => this.bind(render)))
    this.subscriptions.push(options.permissionService.permissionPointUpdate$.subscribe(() => this.schedule()))
    this.subscriptions.push(options.renderManager.disposed$.subscribe(id => {
      if (id === options.workbookId) this.unbind()
    }))
    const render = options.renderManager.getRenderUnitById(options.workbookId)
    if (render) this.bind(render)
    this.unsubscribeAwareness = options.awareness.subscribe(snapshot => {
      const peers = snapshot.connectionStatus === 'connected' && snapshot.synced !== false
        ? snapshot.connections.flatMap(peer).sort((a, b) => a.clientId - b.clientId) : []
      const signature = JSON.stringify(peers)
      if (signature === this.signature) return
      this.signature = signature
      this.peers = peers
      this.schedule()
    })
  }

  private bind(render: IRender): void {
    if (this.disposed || render.unitId !== this.options.workbookId || render === this.render) return
    this.unbind()
    this.render = render
    this.skeletons = render.with(SheetSkeletonManagerService)
    this.shape = new EditingPresenceShape(this.options.workbookId)
    render.scene.addObject(this.shape, OVERLAY_LAYER)
    this.renderSubscriptions.push(this.skeletons.currentSkeleton$.subscribe(() => this.schedule()))
    this.renderSubscriptions.push(render.activated$.subscribe(() => this.schedule()))
    this.schedule()
  }

  private schedule(): void {
    if (this.disposed || this.frame !== undefined) return
    this.frame = requestAnimationFrame(() => { this.frame = undefined; this.refresh() })
  }

  private refresh(): void {
    const skeleton = this.skeletons?.getCurrentSkeleton()
    const sheet = this.options.univerAPI.getWorkbook(this.options.workbookId)?.getActiveSheet()
    if (!skeleton || !sheet || skeleton.worksheet.getSheetId() !== sheet.getSheetId()) {
      this.shape?.setBoxes([])
      return
    }
    const permission = sheet.getWorksheetPermission()
    const boxes: EditingBox[] = []
    for (const entry of this.peers) {
      const range = entry.range
      if (entry.sheetId !== sheet.getSheetId() || !validRange(skeleton, range)) continue
      // A hint must not disclose an otherwise masked/hidden cell. Huge forged
      // merged claims are ignored, never expanded into unbounded permission work.
      if ((range.endRow - range.startRow + 1) * (range.endColumn - range.startColumn + 1) > 1024) continue
      let viewable = true
      for (let row = range.startRow; row <= range.endRow && viewable; row++) {
        if (!skeleton.worksheet.getRowVisible(row)) { viewable = false; break }
        for (let col = range.startColumn; col <= range.endColumn; col++) {
          if (!skeleton.worksheet.getColVisible(col) || !permission.canViewCell(row, col)) { viewable = false; break }
        }
      }
      if (!viewable) continue
      const start = skeleton.getNoMergeCellWithCoordByIndex(range.startRow, range.startColumn)
      const end = skeleton.getNoMergeCellWithCoordByIndex(range.endRow, range.endColumn)
      boxes.push({ ...entry, left: start.startX, top: start.startY, right: end.endX, bottom: end.endY })
    }
    this.shape?.setBoxes(boxes)
  }

  private unbind(): void {
    for (const subscription of this.renderSubscriptions) subscription.unsubscribe()
    this.renderSubscriptions = []
    if (this.shape) { this.render?.scene.removeObject(this.shape); this.shape.dispose() }
    this.shape = undefined
    this.render = undefined
    this.skeletons = undefined
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubscribeAwareness()
    for (const subscription of this.subscriptions) subscription.unsubscribe()
    if (this.frame !== undefined) cancelAnimationFrame(this.frame)
    this.unbind()
    this.peers = []
  }
}

function validRange(skeleton: SpreadsheetSkeleton, range: IRange): boolean {
  return range.startRow >= 0 && range.startColumn >= 0 && range.endRow < skeleton.worksheet.getRowCount() &&
    range.endColumn < skeleton.worksheet.getColumnCount()
}
