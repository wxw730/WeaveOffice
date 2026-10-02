import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const esm = await import('../node_modules/@univerjs/icons/dist/esm/base.js')
const cjs = require('../node_modules/@univerjs/icons/dist/cjs/base.cjs')
for (const [format, { IconBase }] of [['ESM', esm], ['CJS', cjs]]) {
  assert.equal(IconBase.$$typeof, Symbol.for('react.forward_ref'), `${format} must accept React refs`)
  assert.equal(IconBase.render.length, 2, `${format} must receive ref as the second argument`)
  assert.equal(IconBase.displayName, 'UniverIcon', `${format} must preserve component identity`)
}
console.log('Verified Univer icon ref forwarding in both ESM and CJS entry points.')
