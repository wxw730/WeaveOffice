import assert from 'node:assert/strict'
import { resolveEditorUiMode, type EditorDeviceCapabilities } from '../src/lib/editor-ui-mode'

const desktop: EditorDeviceCapabilities = {
  width: 1440, height: 960, coarsePointer: false, hover: true, maxTouchPoints: 0,
}
assert.equal(resolveEditorUiMode(desktop), 'desktop')
assert.equal(resolveEditorUiMode({ ...desktop, width: 390 }), 'desktop', 'narrow PC is not mobile')
assert.equal(resolveEditorUiMode({ ...desktop, maxTouchPoints: 10 }), 'desktop', 'touch laptop keeps mouse UI')
for (const [width, height] of [[390, 844], [844, 390], [820, 1180], [1180, 820], [1024, 1366]]) {
  assert.equal(resolveEditorUiMode({ width, height, coarsePointer: true, hover: false, maxTouchPoints: 5 }), 'mobile')
}
assert.equal(resolveEditorUiMode({ ...desktop, width: 390, hover: false, maxTouchPoints: 1 }), 'mobile')
assert.equal(resolveEditorUiMode({ ...desktop, width: 0, height: 0, coarsePointer: true }), 'desktop')
console.log('Editor device policy: desktop, phone, landscape, tablet and touch laptop passed.')
