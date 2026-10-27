import { HorizontalAlign, VerticalAlign } from '@univerjs/core'
import { Rect, Text, type IRectProps, type UniverRenderingContext } from '@univerjs/engine-render'

/** A non-interactive native canvas shape, owned by the peer selection group. */
export class SpreadsheetPresenceLabel extends Rect {
  constructor(
    key: string,
    private readonly name: string,
    private readonly nameColor: string,
    props: IRectProps,
  ) {
    super(key, { ...props, fill: 'rgba(255, 255, 255, 0.9)', evented: false })
  }

  override setOpacity(opacity: number): void {
    if (this.opacity === opacity) return
    super.setOpacity(opacity)
    if (opacity === 0) this.hide()
    else if (!this.visible) this.show()
    this.makeDirtyNoDebounce(true)
    // Objects added to an existing Group do not inherit its layer. Invalidate
    // the owning group as well, otherwise opacity changes can stay cached.
    this.ancestorGroup?.makeDirtyNoDebounce(true)
  }

  protected override _draw(context: UniverRenderingContext): void {
    context.save()
    try {
      context.globalAlpha *= this.opacity
      super._draw(context)
      // Use the public plain-text drawing helper, without a document skeleton or
      // Text instance (its 1.1.0 constructor calls makeDirty before initialization).
      Text.drawPlainWith(context, {
        text: this.name,
        color: this.nameColor,
        fontStyle: '12px Arial, "Microsoft YaHei", sans-serif',
        width: this.width,
        height: this.height,
        hAlign: HorizontalAlign.RIGHT,
        vAlign: VerticalAlign.MIDDLE,
      })
    } finally {
      context.restore()
    }
  }

  override toJson() {
    return { ...super.toJson(), text: this.name, color: this.nameColor, opacity: this.opacity }
  }
}
