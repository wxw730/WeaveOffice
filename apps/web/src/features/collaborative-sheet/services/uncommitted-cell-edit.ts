import type { IDocumentBody, IDisposable } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import type { ISheetEditStartedEventParams } from '@univerjs/sheets-ui/facade'

/** Only the active native editor, never the workbook or a remote Yjs update. */
export function trackUncommittedCellEdit(options: {
  api: FUniver
  readBody(): IDocumentBody | undefined
  isReplacingEditStart?(event: ISheetEditStartedEventParams): boolean
  formulaHighlight?: { commandId: string; unitId: string }
  onChange?(dirty: boolean): void
}) {
  let baseline: string | undefined
  let active = false
  let dirty = false
  let promptVisible = false
  let beforeHighlight: { text: string | undefined; dirty: boolean } | undefined
  const isHighlight = (event: { id: string; params?: unknown }): boolean => {
    const target = options.formulaHighlight
    return !!target && event.id === target.commandId && event.params !== null &&
      typeof event.params === 'object' && 'unitId' in event.params && event.params.unitId === target.unitId
  }
  const subscriptions: IDisposable[] = []
  const fingerprint = () => JSON.stringify(options.readBody(), (_key, value: unknown) => {
    // Native undo may materialize optional empty collections (e.g. tables: []).
    // These are not a user edit. Sorting also ignores object-key insertion order.
    if (Array.isArray(value)) return value.length ? value : undefined
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
    }
    return value
  })
  const publish = (next: boolean): boolean => {
    if (dirty !== next) {
      dirty = next
      options.onChange?.(next)
    }
    return dirty
  }
  const refresh = (): boolean => publish(active && fingerprint() !== baseline)
  const reset = (): void => {
    active = false
    baseline = undefined
    promptVisible = false
    beforeHighlight = undefined
    publish(false)
  }

  subscriptions.push(
    options.api.addEvent(options.api.Event.BeforeSheetEditStart, ({ workbook }) => {
      // Capture the native editor BEFORE typing-to-replace empties its body.
      // Comparing against the stored cell would falsely detect plain→rich text normalization.
      if (!workbook.isCellEditing()) baseline = fingerprint()
    }),
    options.api.addEvent(options.api.Event.SheetEditStarted, (event) => {
      // Double-click/F2/formula-bar entry may normalize formula highlighting or
      // formatted values. That native setup is not a user change. Only keyboard
      // replacement needs the earlier baseline, before the old body is cleared.
      if (!active && !options.isReplacingEditStart?.(event)) baseline = fingerprint()
      active = true
      refresh()
    }),
    options.api.addEvent(options.api.Event.SheetEditChanging, refresh),
    options.api.addEvent(options.api.Event.BeforeCommandExecute, (event) => {
      if (active && isHighlight(event)) beforeHighlight = { text: options.readBody()?.dataStream, dirty }
    }),
    options.api.addEvent(options.api.Event.CommandExecuted, (event) => {
      if (!isHighlight(event) || !beforeHighlight) return
      const previous = beforeHighlight
      beforeHighlight = undefined
      // Univer recolors formula tokens asynchronously via a no-history native
      // command. A clean editor stays clean if that command changes no text;
      // reference clicks that change formula text still count as a real draft.
      if (active && !previous.dirty && previous.text === options.readBody()?.dataStream) baseline = fingerprint()
      refresh()
    }),
    options.api.addEvent(options.api.Event.BeforeSheetEditEnd, (event) => {
      // A modal must neither commit on blur nor discard through an Escape
      // shortcut reaching Univer. Explicit discard temporarily releases this gate.
      if (promptVisible) event.cancel = true
    }),
    options.api.addEvent(options.api.Event.SheetEditEnded, reset),
  )

  return {
    hasChanges: refresh,
    get promptVisible() { return promptVisible },
    setPromptVisible(visible: boolean) { promptVisible = visible },
    reset,
    dispose() {
      for (const subscription of subscriptions) subscription.dispose()
      reset()
    },
  }
}
