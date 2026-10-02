export type EditorUiMode = 'desktop' | 'mobile'

export interface EditorDeviceCapabilities {
  width: number
  height: number
  coarsePointer: boolean
  hover: boolean
  maxTouchPoints: number
}

/** Choose once, before registering plugins; resizing must not recreate a room. */
export function resolveEditorUiMode(device: EditorDeviceCapabilities): EditorUiMode {
  const touchFirst = device.coarsePointer || (!device.hover && device.maxTouchPoints > 0)
  const shortSide = Math.min(device.width, device.height)
  return touchFirst && shortSide > 0 && shortSide <= 1024 ? 'mobile' : 'desktop'
}

export function detectEditorUiMode(): EditorUiMode {
  if (typeof window === 'undefined') return 'desktop'
  return resolveEditorUiMode({
    width: window.innerWidth,
    height: window.innerHeight,
    coarsePointer: window.matchMedia('(pointer: coarse)').matches,
    hover: window.matchMedia('(hover: hover)').matches,
    maxTouchPoints: navigator.maxTouchPoints,
  })
}
