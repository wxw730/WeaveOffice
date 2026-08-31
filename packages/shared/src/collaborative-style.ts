const HASH_MASK_64 = 0xffff_ffff_ffff_ffffn
const FNV_PRIME_64 = 0x0000_0100_0000_01b3n
const FNV_OFFSET_PRIMARY = 0xcbf2_9ce4_8422_2325n
const FNV_OFFSET_SECONDARY = 0x8422_2325_cbf2_9ce4n

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeJsonValue)
  }

  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .filter((key) => value[key] !== undefined)
        .sort()
        .map((key) => [key, normalizeJsonValue(value[key])]),
    )
  }

  return value
}

function hashUtf16(value: string, offset: bigint): string {
  let hash = offset

  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index))
    hash = (hash * FNV_PRIME_64) & HASH_MASK_64
  }

  return hash.toString(16).padStart(16, '0')
}

export function serializeCollaborativeStyle(style: object): string {
  const serialized = JSON.stringify(normalizeJsonValue(style))

  if (serialized === undefined) {
    throw new TypeError('Collaborative style must be JSON serializable.')
  }

  return serialized
}

/** Creates a deterministic content address for a JSON-compatible style. */
export function createCollaborativeStyleId(style: object): string {
  const serialized = serializeCollaborativeStyle(style)
  return `ws-${hashUtf16(serialized, FNV_OFFSET_PRIMARY)}${hashUtf16(serialized, FNV_OFFSET_SECONDARY)}`
}

export function isCollaborativeStyleEqual(
  left: object,
  right: object,
): boolean {
  return serializeCollaborativeStyle(left) === serializeCollaborativeStyle(right)
}
