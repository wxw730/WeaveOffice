const DEFAULT_ROOM_IDLE_TIMEOUT_MINUTES = 3
const DEFAULT_COLLABORATION_WEBSOCKET_URL = '/collaboration'

interface RuntimeConfigFile {
  collaboration?: {
    roomIdleTimeoutMinutes?: unknown
    webSocketUrl?: unknown
  }
  diagnostics?: {
    imageLogging?: unknown
  }
}

export interface RuntimeConfig {
  collaboration: {
    roomIdleTimeoutMs: number
    webSocketUrl: string
  }
  diagnostics: {
    imageLogging: boolean
  }
}

const defaultRuntimeConfig: RuntimeConfig = {
  collaboration: {
    roomIdleTimeoutMs: DEFAULT_ROOM_IDLE_TIMEOUT_MINUTES * 60 * 1_000,
    webSocketUrl:
      import.meta.env.VITE_COLLABORATION_WS_URL?.trim().replace(/\/$/u, '') ||
      DEFAULT_COLLABORATION_WEBSOCKET_URL,
  },
  diagnostics: {
    imageLogging: false,
  },
}

let runtimeConfig = defaultRuntimeConfig

function normalizeRuntimeConfig(value: unknown): RuntimeConfig {
  const config = value as RuntimeConfigFile | null
  const roomIdleTimeoutMinutes =
    config?.collaboration?.roomIdleTimeoutMinutes
  const configuredWebSocketUrl = config?.collaboration?.webSocketUrl

  const useDefaultRoomIdleTimeout =
    typeof roomIdleTimeoutMinutes !== 'number' ||
    !Number.isFinite(roomIdleTimeoutMinutes) ||
    roomIdleTimeoutMinutes <= 0
  const roomIdleTimeoutMs = useDefaultRoomIdleTimeout
    ? defaultRuntimeConfig.collaboration.roomIdleTimeoutMs
    : roomIdleTimeoutMinutes * 60 * 1_000

  if (useDefaultRoomIdleTimeout) {
    console.warn(
      '[runtime-config] collaboration.roomIdleTimeoutMinutes is missing or invalid; using the 3-minute default.',
    )
  }

  const webSocketUrl = normalizeWebSocketUrl(configuredWebSocketUrl)

  return {
    collaboration: {
      roomIdleTimeoutMs,
      webSocketUrl,
    },
    diagnostics: {
      imageLogging: config?.diagnostics?.imageLogging === true,
    },
  }
}

function normalizeWebSocketUrl(value: unknown): string {
  if (value === undefined || value === null || value === '') {
    return defaultRuntimeConfig.collaboration.webSocketUrl
  }

  if (typeof value !== 'string') {
    console.warn(
      '[runtime-config] collaboration.webSocketUrl is invalid; using the same-origin default.',
    )
    return defaultRuntimeConfig.collaboration.webSocketUrl
  }

  const normalized = value.trim().replace(/\/$/u, '')
  if (/^\/(?!\/)[^?#]*$/u.test(normalized)) return normalized

  try {
    const url = new URL(normalized)
    if (
      ['ws:', 'wss:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    ) {
      return normalized
    }
  } catch {
    // The shared warning below describes both malformed and unsupported URLs.
  }

  console.warn(
    '[runtime-config] collaboration.webSocketUrl must be a /path, ws:// URL, or wss:// URL; using the same-origin default.',
  )
  return defaultRuntimeConfig.collaboration.webSocketUrl
}

export async function loadRuntimeConfig(): Promise<void> {
  try {
    const response = await fetch(
      `${import.meta.env.BASE_URL}runtime-config.json`,
      { cache: 'no-store' },
    )
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }
    runtimeConfig = normalizeRuntimeConfig(await response.json())
    if (runtimeConfig.diagnostics.imageLogging) {
      console.log(
        '[CebOffice:image-debug]',
        '图片诊断日志已启用；日志不会输出 Base64、访问令牌或对象存储凭据。',
      )
    }
  } catch (error) {
    runtimeConfig = defaultRuntimeConfig
    console.warn(
      '[runtime-config] Failed to load runtime-config.json; using defaults.',
      error,
    )
  }
}

export function getRuntimeConfig(): Readonly<RuntimeConfig> {
  return runtimeConfig
}

export function getCollaborationWebSocketUrl(
  location: Pick<Location, 'host' | 'protocol'> = window.location,
): string {
  const configuredUrl = runtimeConfig.collaboration.webSocketUrl
  if (/^wss?:\/\//u.test(configuredUrl)) return configuredUrl

  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${location.host}${configuredUrl}`
}
