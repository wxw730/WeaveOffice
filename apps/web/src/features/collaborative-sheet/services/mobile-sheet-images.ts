import { DrawingTypeEnum, type IDisposable, type Univer } from '@univerjs/core'
import { IDrawingManagerService } from '@univerjs/drawing'
import { Image as CanvasImage, DeviceType, IRenderManagerService, Vector2 } from '@univerjs/engine-render'
import { RemoveSheetDrawingCommand } from '@univerjs/sheets-drawing'
import { SheetCanvasPopManagerService } from '@univerjs/sheets-ui'
import { IGalleryService } from '@univerjs/ui'

// Univer 1.3 draws this control in the same scene as its floating image.
const PREVIEW_SUFFIX = '-mobile-preview'
const TAP_DISTANCE = 12
const TAP_DURATION_MS = 500

export function installMobileSheetImages(container: HTMLElement, univer: Univer, workbookId: string): IDisposable {
  const injector = univer.__getInjector()
  const renders = injector.get(IRenderManagerService)
  const drawings = injector.get(IDrawingManagerService)
  const gallery = injector.get(IGalleryService)
  const doc = container.ownerDocument
  let cancelGesture: (() => void) | undefined

  // This menu is scoped to the mobile Univer instance. Omit the size panel,
  // crop and reset-size actions while retaining the other native commands.
  injector.get(SheetCanvasPopManagerService).registerFeatureMenu(DrawingTypeEnum.DRAWING_IMAGE,
    (unitId, subUnitId, drawingId) => {
      const params = { unitId, drawings: [{ unitId, subUnitId, drawingId }] }
      return [
        { label: 'sheets-drawing-ui.image-popup.delete', index: 1, disable: false,
          commandId: RemoveSheetDrawingCommand.id, commandParams: params },
        ...(['flipH', 'flipV'] as const).map((axis, index) => ({
          label: `sheets-drawing-ui.image-popup.${axis}`, index: index + 2, disable: false,
          commandId: 'sheet.command.toggle-flip-drawings', commandParams: { ...params, [axis]: true },
        })),
      ]
    })

  function onPointerDown(event: PointerEvent): void {
    cancelGesture?.()
    if (!event.isPrimary || event.button !== 0 || !(event.target instanceof HTMLCanvasElement) ||
      !container.contains(event.target)) return
    const render = renders.getRenderUnitById(workbookId)
    if (!render || event.target !== render.engine.getCanvasElement()) return
    const { scene, engine } = render
    const rect = event.target.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    // Scene picking accounts for frozen panes, scrolling, zoom and stacking.
    const hit = scene.pick(new Vector2(
      (event.clientX - rect.left) * engine.width / rect.width,
      (event.clientY - rect.top) * engine.height / rect.height,
    ), event.pointerType === 'touch' ? DeviceType.Touch : DeviceType.Mouse)
    if (!hit || !('oKey' in hit)) return
    // Tapping the current cell's border bypasses Univer's new-cell selection
    // handler, so it otherwise leaves the previous image handles active.
    if (hit.oKey.startsWith('__SpreadsheetSelection')) {
      const transformer = scene.getTransformer()
      if (transformer?.getSelectedObjectMap().values().next().value instanceof CanvasImage) {
        transformer.clearSelectedObjects()
      }
      return
    }
    const image = hit instanceof CanvasImage ? hit : hit.oKey.endsWith(PREVIEW_SUFFIX)
      ? scene.getObject(hit.oKey.slice(0, -PREVIEW_SUFFIX.length))
      : null
    if (!(image instanceof CanvasImage) || !image.visible) return

    if (drawings.getDrawingOKey(image.oKey)?.drawingType !== DrawingTypeEnum.DRAWING_IMAGE) return
    // Univer creates resize handles only after selection. Keep the first
    // swipe for sheet scrolling and leave rotation off on mobile.
    const editableBody = hit === image && drawings.getDrawingEditable()
    const dragging = editableBody && scene.getTransformerByCreate().getSelectedObjectMap().has(image.oKey)
    if (editableBody) {
      image.transformerConfig = { ...image.transformerConfig, rotateEnabled: false, moveOnlyWhenSelected: true }
    } else {
      event.stopPropagation()
    }
    const { left, top } = image
    const targets = dragging ? [] : [...new Set([image, hit])].filter(object => object.evented)
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    const finish = () => {
      controller.abort()
      for (const object of targets) object.evented = true
      cancelGesture = undefined
    }
    cancelGesture = finish
    let moved = false
    const track = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return
      moved ||= Math.hypot(next.clientX - event.clientX, next.clientY - event.clientY) >= TAP_DISTANCE
    }
    // Prevent a synthetic click from immediately dismissing the new gallery.
    // On unselected images, let Univer's touch scroller hit the sheet beneath.
    container.addEventListener('touchstart', touch => {
      touch.preventDefault()
      for (const object of targets) object.evented = false
    }, { ...options, passive: false })
    doc.addEventListener('pointermove', track, options)
    doc.addEventListener('pointercancel', finish, options)
    doc.defaultView?.addEventListener('blur', finish, options)
    doc.addEventListener('pointerup', up => {
      if (up.pointerId !== event.pointerId) return
      track(up)
      finish()
      if (!editableBody) up.stopPropagation()
      // A second tap previews even small images without an expand button.
      if (editableBody && !dragging) return
      if (image.left !== left || image.top !== top) return
      if (moved || up.timeStamp - event.timeStamp >= TAP_DURATION_MS ||
        !image.visible || scene.getObject(image.oKey) !== image) return
      const source = image.getNative()?.src
      if (source) gallery.open({
        images: [source],
        className: 'mobile-sheet-image-preview',
        onOpenChange: open => { if (!open) gallery.close() },
      })
    }, options)
  }

  // Run before the host's read-only pointer guard. Only the main sheet canvas
  // can start a preview, including when the document is view-only.
  doc.addEventListener('pointerdown', onPointerDown, true)
  return {
    dispose() {
      doc.removeEventListener('pointerdown', onPointerDown, true)
      cancelGesture?.()
    },
  }
}
