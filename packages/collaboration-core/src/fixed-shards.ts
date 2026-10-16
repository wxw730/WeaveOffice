import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { getCollaborationRoomKey } from '@weaveoffice/shared'

export interface CollaborationShard { id: string; url: string }
export interface FixedCollaborationShard { instanceId: string; shards: readonly CollaborationShard[] }

export function parseCollaborationShards(value: unknown): CollaborationShard[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 32) throw new TypeError('Collaboration shards must contain 1 to 32 endpoints.')
  const ids = new Set<string>(), addresses = new Set<string>()
  const shards = value.map((item: unknown) => {
    if (!item || typeof item !== 'object' || !('id' in item) || !('url' in item) ||
      typeof item.id !== 'string' || !/^collaboration-[0-9]+$/u.test(item.id) || typeof item.url !== 'string') {
      throw new TypeError('Each collaboration shard requires an id and HTTP origin.')
    }
    const url = new URL(item.url)
    // Explicit non-default ports keep the Nginx server identity unambiguous.
    const validHost = /^[a-z0-9.-]+$/u.test(url.hostname) || isIP(url.hostname.slice(1, -1)) === 6
    if (!validHost || url.protocol !== 'http:' || !url.port || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
      throw new TypeError('Shard URL must be an HTTP origin with an explicit non-default port and no credentials/path/query.')
    }
    if (ids.has(item.id) || addresses.has(url.host)) throw new TypeError('Duplicate collaboration shard id or endpoint.')
    ids.add(item.id); addresses.add(url.host)
    return { id: item.id, url: url.origin }
  })
  // StatefulSet creates ordinal identities 0..replicas-1; gaps would generate
  // Services selecting Pods that can never exist under this deployment model.
  for (let index = 0; index < shards.length; index++) {
    if (!ids.has(`collaboration-${index}`)) throw new TypeError('Collaboration shard ids must cover contiguous StatefulSet ordinals starting at zero.')
  }
  return shards
}

export function readCollaborationShards(environment: NodeJS.ProcessEnv = process.env): CollaborationShard[] {
  const file = environment.COLLABORATION_SHARDS_FILE?.trim()
  const inline = environment.COLLABORATION_SHARDS?.trim()
  if (file && inline) throw new TypeError('Use only one of COLLABORATION_SHARDS_FILE or COLLABORATION_SHARDS.')
  if (!file && !inline) return [] // Local/Compose single-instance compatibility.
  return parseCollaborationShards(JSON.parse(file ? readFileSync(file, 'utf8') : inline!))
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let result = value
  for (let bit = 0; bit < 8; bit++) result = result & 1 ? 0xedb88320 ^ result >>> 1 : result >>> 1
  return result >>> 0
})
function crc32(bytes: Uint8Array): number {
  let hash = 0xffffffff
  for (const byte of bytes) hash = crcTable[(hash ^ byte) & 255]! ^ hash >>> 8
  return (hash ^ 0xffffffff) >>> 0
}

/** Exact equal-weight Nginx `hash $arg_roomKey consistent` ring. This is an
 * admission guard, not a load balancer or an automatic failover mechanism.
 * https://github.com/nginx/nginx/blob/master/src/http/modules/ngx_http_upstream_hash_module.c
 */
export function createCollaborationShardRing(input: readonly CollaborationShard[]) {
  const shards = parseCollaborationShards(input)
  const points: Array<{ hash: number; shard: CollaborationShard }> = []
  for (const shard of shards) {
    const url = new URL(shard.url)
    const prefix = Buffer.from(`${url.hostname}\0${url.port}`)
    const bytes = Buffer.alloc(prefix.length + 4)
    prefix.copy(bytes)
    let previous = 0
    for (let index = 0; index < 160; index++) {
      bytes.writeUInt32LE(previous, prefix.length)
      previous = crc32(bytes)
      points.push({ hash: previous, shard })
    }
  }
  points.sort((left, right) => left.hash - right.hash)
  for (let index = 1; index < points.length; index++) {
    if (points[index]!.hash === points[index - 1]!.hash && points[index]!.shard.id !== points[index - 1]!.shard.id) {
      throw new TypeError('Shard hash collision; change endpoint identities before deployment.')
    }
  }
  return {
    shards,
    configurationId: createHash('sha256').update(JSON.stringify([...shards].sort((a, b) => a.id.localeCompare(b.id)))).digest('hex').slice(0, 16),
    owner(documentId: string): CollaborationShard {
      const hash = crc32(Buffer.from(getCollaborationRoomKey(documentId)))
      let low = 0, high = points.length
      while (low < high) {
        const middle = (low + high) >>> 1
        if (points[middle]!.hash < hash) low = middle + 1
        else high = middle
      }
      return points[low % points.length]!.shard
    },
  }
}
