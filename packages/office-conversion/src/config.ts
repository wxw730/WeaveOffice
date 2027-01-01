import { DEFAULT_OFFICE_CONVERSION_LIMITS, type OfficeConversionLimits } from '@weaveoffice/shared'

export interface ConversionConfig {
  host: string
  port: number
  token: string
  apiInternalUrl: string
  maxConcurrentTasks: number
  maxQueuedTasks: number
  taskTimeoutMs: number
  maxOutputBytes: number
  childHeapMb: number
  maxImageFetches: number
  limits: OfficeConversionLimits
}
export function readInteger(value: string | undefined, fallback: number, name: string, minimum = 1, maximum = 2 ** 31 - 1): number {
  if (value === undefined) return fallback
  if (!/^\d+$/u.test(value.trim())) throw new TypeError(`${name} must be an integer.`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) throw new TypeError(`${name} must be between ${minimum} and ${maximum}.`)
  return parsed
}
export function readConversionToken(env: NodeJS.ProcessEnv): string {
  const token = env.CONVERSION_INTERNAL_TOKEN?.trim() || (env.NODE_ENV === 'production' ? '' : 'weaveoffice-local-conversion-token')
  if (!token || token.length > 1024 || /[^\x21-\x7e]/u.test(token)) throw new TypeError('CONVERSION_INTERNAL_TOKEN must be 1-1024 printable ASCII characters without spaces.')
  return token
}
export function readInternalHttpUrl(value: string): string {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new TypeError('Internal service URL must be an HTTP(S) origin without credentials/path/query.')
  return url.origin
}
export function readConversionConfig(env: NodeJS.ProcessEnv = process.env): ConversionConfig {
  const limits = { ...DEFAULT_OFFICE_CONVERSION_LIMITS }
  for (const key of Object.keys(limits) as (keyof OfficeConversionLimits)[]) {
    const name = `CONVERSION_${key.replace(/([A-Z])/gu, '_$1').toUpperCase()}`
    limits[key] = readInteger(env[name], limits[key], name)
  }
  // Old templates pin both ordinary limits. Respect stricter local policies
  // unless the operator explicitly configures the Excel data limit.
  if (env.CONVERSION_MAX_SPREADSHEET_XML_BYTES === undefined) {
    for (const key of ['maxEntryBytes', 'maxXmlBytes'] as const) {
      if (limits[key] < DEFAULT_OFFICE_CONVERSION_LIMITS[key]) {
        limits.maxSpreadsheetXmlBytes = Math.min(limits.maxSpreadsheetXmlBytes, limits[key])
      }
    }
  }
  // XLSX's actual format dimensions, not a row*column allocation budget.
  if (limits.maxColumns > 16_384 || limits.maxRows > 1_048_576) throw new TypeError('Configured XLSX dimensions exceed the file format.')
  return {
    host: env.CONVERSION_HOST?.trim() || '0.0.0.0',
    port: readInteger(env.CONVERSION_PORT, 3001, 'CONVERSION_PORT', 0, 65_535),
    token: readConversionToken(env),
    apiInternalUrl: readInternalHttpUrl(env.CONVERSION_API_INTERNAL_URL || 'http://127.0.0.1:3000'),
    maxConcurrentTasks: readInteger(env.CONVERSION_MAX_CONCURRENT_TASKS, 1, 'CONVERSION_MAX_CONCURRENT_TASKS', 1, 32),
    maxQueuedTasks: readInteger(env.CONVERSION_MAX_QUEUED_TASKS, 0, 'CONVERSION_MAX_QUEUED_TASKS', 0, 100),
    taskTimeoutMs: readInteger(env.CONVERSION_TASK_TIMEOUT_MS, 60_000, 'CONVERSION_TASK_TIMEOUT_MS', 100, 600_000),
    maxOutputBytes: readInteger(env.CONVERSION_MAX_OUTPUT_BYTES, 128 * 1024 * 1024, 'CONVERSION_MAX_OUTPUT_BYTES'),
    childHeapMb: readInteger(env.CONVERSION_CHILD_HEAP_MB, 768, 'CONVERSION_CHILD_HEAP_MB', 64, 8192),
    maxImageFetches: readInteger(env.CONVERSION_MAX_IMAGE_FETCHES, 2, 'CONVERSION_MAX_IMAGE_FETCHES', 1, 16),
    limits,
  }
}
