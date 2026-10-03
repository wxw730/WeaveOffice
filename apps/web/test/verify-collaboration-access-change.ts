import assert from 'node:assert/strict'
import { DOCUMENT_ACCESS_CHANGED_CLOSE_CODE, DOCUMENT_VERSION_RESTORED_CLOSE_CODE } from '@weaveoffice/shared'
import { createCollaborationAccessChangeHandler } from '../src/lib/collaboration-access-change.js'
import { toErrorPresentation, ApiError } from '../src/lib/api-client.js'

let disconnects = 0, callbacks = 0
const provider = { shouldConnect: true, disconnect() { disconnects++ } }
const controller = createCollaborationAccessChangeHandler(provider, () => callbacks++)
for (const event of [null, { code: 1006 }, { code: DOCUMENT_VERSION_RESTORED_CLOSE_CODE }]) {
  assert.equal(controller.handle(event), false)
  assert.equal(controller.isInvalidated(), false)
  assert.equal(provider.shouldConnect, true)
}
assert.equal(controller.handle({ code: DOCUMENT_ACCESS_CHANGED_CLOSE_CODE }), true)
assert.equal(controller.isInvalidated(), true)
assert.equal(provider.shouldConnect, false)
assert.equal(disconnects, 1); assert.equal(callbacks, 1)
assert.equal(controller.handle({ code: DOCUMENT_ACCESS_CHANGED_CLOSE_CODE }), true)
assert.equal(disconnects, 1); assert.equal(callbacks, 1)
assert.match(toErrorPresentation(new ApiError(503, 'COLLABORATION_ACCESS_REFRESH_FAILED', '')).title, /操作已保存/u)
console.log('Browser access-change handler verified: stop old reconnects, report once, preserve network/version close handling and show committed-operation errors.')
