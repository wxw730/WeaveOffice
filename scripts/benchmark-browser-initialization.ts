import { chromium } from '@playwright/test'

import type { SpreadsheetInitializationPerformanceSnapshot } from '../apps/web/src/features/collaborative-sheet/services/spreadsheet-initialization-performance.js'

interface CollaborationHealthSnapshot {
  runtime?: {
    cpuSystemMicros: number
    cpuUserMicros: number
    heapUsedBytes: number
    residentSetBytes: number
  }
  transport?: {
    receivedBytes: number
    sentBytes: number
  }
}

interface BrowserRunResult {
  browserHeapUsedBytes?: number
  initialization: SpreadsheetInitializationPerformanceSnapshot
  navigation: {
    decodedBodyBytes: number
    domContentLoadedMs: number
    encodedBodyBytes: number
    loadEventMs: number
    responseMs: number
    transferBytes: number
  }
  wallClockMilliseconds: number
}

function readArgument(name: string): string | undefined {
  const prefix = `--${name}=`
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(
    prefix.length,
  )
}

function readRunCount(): number {
  const value = Number(readArgument('runs') ?? 3)
  if (!Number.isSafeInteger(value) || value <= 0 || value > 20) {
    throw new TypeError('--runs must be an integer between 1 and 20.')
  }
  return value
}

async function readHealth(
  url: string | undefined,
): Promise<CollaborationHealthSnapshot | undefined> {
  if (!url) return undefined
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
  if (!response.ok) {
    throw new Error(`Collaboration health request failed: ${response.status}`)
  }
  return (await response.json()) as CollaborationHealthSnapshot
}

function createHealthDelta(
  before: CollaborationHealthSnapshot | undefined,
  after: CollaborationHealthSnapshot | undefined,
): object | undefined {
  if (!before || !after) return undefined

  return {
    cpuSystemMicros:
      (after.runtime?.cpuSystemMicros ?? 0) -
      (before.runtime?.cpuSystemMicros ?? 0),
    cpuUserMicros:
      (after.runtime?.cpuUserMicros ?? 0) -
      (before.runtime?.cpuUserMicros ?? 0),
    heapUsedDeltaBytes:
      (after.runtime?.heapUsedBytes ?? 0) -
      (before.runtime?.heapUsedBytes ?? 0),
    receivedBytes:
      (after.transport?.receivedBytes ?? 0) -
      (before.transport?.receivedBytes ?? 0),
    residentSetDeltaBytes:
      (after.runtime?.residentSetBytes ?? 0) -
      (before.runtime?.residentSetBytes ?? 0),
    sentBytes:
      (after.transport?.sentBytes ?? 0) -
      (before.transport?.sentBytes ?? 0),
  }
}

function average(values: number[]): number {
  if (values.length === 0) return 0
  return (
    Math.round(
      (values.reduce((sum, value) => sum + value, 0) / values.length) *
        100,
    ) / 100
  )
}

const baseUrl = (readArgument('base-url') ?? 'http://127.0.0.1:4173').replace(
  /\/$/,
  '',
)
const documentId = readArgument('document-id')
if (!documentId) {
  throw new TypeError('--document-id is required.')
}
const runCount = readRunCount()
const healthUrl = readArgument('collaboration-health-url')
const userId = process.env.WEAVEOFFICE_BENCHMARK_USER_ID
const password = process.env.WEAVEOFFICE_BENCHMARK_PASSWORD

if ((userId && !password) || (!userId && password)) {
  throw new TypeError(
    'WEAVEOFFICE_BENCHMARK_USER_ID and WEAVEOFFICE_BENCHMARK_PASSWORD must be set together.',
  )
}

const configuredBrowserChannel = readArgument('browser-channel')
const browser = await chromium.launch({
  channel:
    configuredBrowserChannel === 'bundled'
      ? undefined
      : (configuredBrowserChannel ?? (process.env.CI ? undefined : 'chrome')),
  headless: true,
})
const results: BrowserRunResult[] = []
const healthBefore = await readHealth(healthUrl)

try {
  for (let run = 0; run < runCount; run += 1) {
    const context = await browser.newContext()
    try {
      if (userId && password) {
        const response = await context.request.post(
          `${baseUrl}/api/v1/auth/login`,
          { data: { userId, password } },
        )
        if (!response.ok()) {
          throw new Error(`Benchmark login failed: ${response.status()}`)
        }
      }

      const page = await context.newPage()
      const startedAt = performance.now()
      await page.goto(`${baseUrl}/collaborative-sheet/${documentId}`, {
        waitUntil: 'domcontentloaded',
      })
      if (new URL(page.url()).pathname === '/login') {
        throw new Error(
          'Benchmark document requires authentication. Set WEAVEOFFICE_BENCHMARK_USER_ID and WEAVEOFFICE_BENCHMARK_PASSWORD.',
        )
      }
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="collaboration-connection"]')
            ?.getAttribute('data-status') === 'connected',
        undefined,
        { timeout: 120_000 },
      )
      await page.waitForFunction(
        () => {
          const diagnosticsWindow = window as typeof window & {
            __WEAVEOFFICE_DIAGNOSTICS__?: {
              spreadsheetInitializations: unknown[]
            }
          }
          return (
            (diagnosticsWindow.__WEAVEOFFICE_DIAGNOSTICS__
              ?.spreadsheetInitializations.length ?? 0) > 0
          )
        },
        undefined,
        { timeout: 120_000 },
      )
      const wallClockMilliseconds = performance.now() - startedAt
      const browserMetrics = await page.evaluate(() => {
        const diagnosticsWindow = window as typeof window & {
          __WEAVEOFFICE_DIAGNOSTICS__?: {
            spreadsheetInitializations: SpreadsheetInitializationPerformanceSnapshot[]
          }
        }
        const initialization =
          diagnosticsWindow.__WEAVEOFFICE_DIAGNOSTICS__
            ?.spreadsheetInitializations.at(-1)
        if (!initialization) {
          throw new Error('Spreadsheet initialization metrics are unavailable.')
        }

        const navigation = performance.getEntriesByType(
          'navigation',
        )[0] as PerformanceNavigationTiming | undefined
        const memory = performance as Performance & {
          memory?: { usedJSHeapSize: number }
        }

        return {
          browserHeapUsedBytes: memory.memory?.usedJSHeapSize,
          initialization,
          navigation: {
            decodedBodyBytes: navigation?.decodedBodySize ?? 0,
            domContentLoadedMs:
              (navigation?.domContentLoadedEventEnd ?? 0) -
              (navigation?.startTime ?? 0),
            encodedBodyBytes: navigation?.encodedBodySize ?? 0,
            loadEventMs:
              (navigation?.loadEventEnd ?? 0) -
              (navigation?.startTime ?? 0),
            responseMs:
              (navigation?.responseEnd ?? 0) -
              (navigation?.requestStart ?? 0),
            transferBytes: navigation?.transferSize ?? 0,
          },
        }
      })

      results.push({ ...browserMetrics, wallClockMilliseconds })
    } finally {
      await context.close()
    }
  }
} finally {
  await browser.close()
}

const healthAfter = await readHealth(healthUrl)
const phaseNames = Object.keys(results[0]?.initialization.phases ?? {}) as Array<
  keyof SpreadsheetInitializationPerformanceSnapshot['phases']
>
const phaseAverages = Object.fromEntries(
  phaseNames.map((phase) => [
    phase,
    average(results.map((result) => result.initialization.phases[phase])),
  ]),
)

console.log(
  JSON.stringify(
    {
      baseUrl,
      documentId,
      generatedAt: new Date().toISOString(),
      runCount,
      runs: results,
      serverDelta: createHealthDelta(healthBefore, healthAfter),
      summary: {
        averageBrowserHeapUsedBytes: average(
          results
            .map((result) => result.browserHeapUsedBytes)
            .filter((value): value is number => value !== undefined),
        ),
        averagePhasesMilliseconds: phaseAverages,
        averageWallClockMilliseconds: average(
          results.map((result) => result.wallClockMilliseconds),
        ),
      },
    },
    null,
    2,
  ),
)
