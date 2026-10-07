import assert from 'node:assert/strict'
import { DocumentImageCache } from '../src/features/documents/document-image-cache.js'

class TestImage extends EventTarget {
  complete = true
  naturalWidth = 2
  naturalHeight = 2
  src = '/image.png'
  currentSrc = ''
  load(): void {
    this.complete = true
    this.naturalWidth = this.naturalHeight = 2
    this.dispatchEvent(new Event('load'))
  }
}
const image = (): HTMLImageElement => new TestImage() as unknown as HTMLImageElement
const limits = { maxImageEntries: 2, maxDecodedBytes: 32, maxPreviewEntries: 2, maxPreviewBytes: 8 }
const cache = new DocumentImageCache(limits)
const first = image(), second = image(), third = image()
cache.set('first', first)
cache.set('second', second)
assert.strictEqual(cache.get('first'), first) // protect the recently used entry
cache.set('third', third)
assert.equal(cache.get('second'), null)
assert.strictEqual(cache.get('first'), first)
assert.equal(second.src, '/image.png', 'Eviction does not abort/blank a native image.')
const huge = image()
Object.defineProperty(huge, 'naturalWidth', { value: 100 })
cache.set('huge', huge)
assert.equal(cache.get('huge'), null, 'Decoded-byte budget also bounds the cache.')
assert.strictEqual(cache.get('first'), first, 'An oversized entry does not flush healthy cached images.')
const loading = new TestImage()
loading.complete = false
cache.set('failed', loading as unknown as HTMLImageElement)
assert(cache.get('failed'))
loading.naturalWidth = loading.naturalHeight = 0
loading.dispatchEvent(new Event('error'))
assert.equal(cache.get('failed'), null, 'Failed entries must not poison future lookups.')
const replacement = image()
cache.set('same', loading as unknown as HTMLImageElement)
cache.set('same', replacement)
loading.dispatchEvent(new Event('error'))
assert.strictEqual(cache.get('same'), replacement, 'An old request cannot evict its replacement.')
const alreadyFailed = image()
Object.defineProperty(alreadyFailed, 'naturalWidth', { value: 0 })
cache.set('already-failed', alreadyFailed)
assert.equal(cache.get('already-failed'), null)

const create = URL.createObjectURL
const revoke = URL.revokeObjectURL
const live = new Set<string>()
const revoked: string[] = []
let sequence = 0
URL.createObjectURL = () => { const url = `blob:test-${sequence++}`; live.add(url); return url }
URL.revokeObjectURL = url => { live.delete(url); revoked.push(url) }
try {
  const a = cache.reservePreview(4)!, b = cache.reservePreview(4)!
  assert(a && b)
  assert.equal(cache.reservePreview(1), undefined, 'Pending previews are bounded before upload.')
  const url = cache.createPreview(a, new Blob(['1234']))!
  assert(live.has(url))
  const preview = new TestImage()
  preview.complete = false
  preview.src = url
  cache.set('preview', preview as unknown as HTMLImageElement)
  assert(live.has(url), 'Do not revoke a still-loading preview.')
  preview.load()
  assert(!live.has(url), 'A decoded/registered native preview releases its Blob URL.')
  assert(preview.naturalWidth > 0)
  assert.strictEqual(cache.get('preview'), preview)
  const c = cache.reservePreview(4)!
  assert(c, 'Released capacity can be reused.')
  const unused = cache.createPreview(c, new Blob(['1234']))!
  cache.releasePreview(unused) // clipboard only uses the stable source, not preview
  cache.releasePreview(unused)
  assert.equal(revoked.filter(value => value === unused).length, 1)
  cache.createPreview(b, new Blob(['1234']))
  cache.dispose()
  cache.dispose()
  assert.equal(live.size, 0)
  assert.equal(cache.get('preview'), null)
  assert.equal(cache.reservePreview(1), undefined)
  assert.equal(cache.createPreview(a, new Blob()), undefined, 'Late uploads cannot allocate after dispose.')

  const evictions = new DocumentImageCache({ ...limits, maxImageEntries: 1 })
  const pendingReservation = evictions.reservePreview(4)!
  const pendingUrl = evictions.createPreview(pendingReservation, new Blob(['1234']))!
  const pendingImage = new TestImage()
  pendingImage.complete = false
  pendingImage.src = pendingUrl
  evictions.set('pending', pendingImage as unknown as HTMLImageElement)
  evictions.set('newer', image())
  assert.equal(evictions.get('pending'), null)
  assert(live.has(pendingUrl), 'Eviction cannot revoke a pending preview.')
  pendingImage.load()
  assert(!live.has(pendingUrl), 'Pending preview cleanup survives cache eviction.')
  assert(evictions.get('newer'))
  evictions.dispose()
} finally {
  URL.createObjectURL = create
  URL.revokeObjectURL = revoke
  cache.dispose()
}
console.log('Image cache verification passed: LRU, decoded-byte budget, failures, pending preview bounds, loaded previews and late-disposal cleanup.')
