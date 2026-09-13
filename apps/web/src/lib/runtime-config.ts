const DEFAULT_ROOM_IDLE_TIMEOUT_MINUTES = 3

interface RuntimeConfigFile {
  collaboration?: {
    roomIdleTimeoutMinutes?: unknown
  }
}

export interface RuntimeConfig {
  collaboration: {
    roomIdleTimeoutMs: number
  }
}

const defaultRuntimeConfig: RuntimeConfig = {
  collaboration: {
    roomIdleTimeoutMs: DEFAULT_ROOM_IDLE_TIMEOUT_MINUTES * 60 * 1_000,
  },
}

let runtimeConfig = defaultRuntimeConfig

function normalizeRuntimeConfig(value: unknown): RuntimeConfig {
  const config = value as RuntimeConfigFile | null
  const roomIdleTimeoutMinutes =
    config?.collaboration?.roomIdleTimeoutMinutes

  if (
    typeof roomIdleTimeoutMinutes !== 'number' ||
    !Number.isFinite(roomIdleTimeoutMinutes) ||
    roomIdleTimeoutMinutes <= 0
  ) {
    console.warn(
      '[runtime-config] collaboration.roomIdleTimeoutMinutes is missing or invalid; using the 3-minute default.',
    )
    return defaultRuntimeConfig
  }

  return {
    collaboration: {
      roomIdleTimeoutMs: roomIdleTimeoutMinutes * 60 * 1_000,
    },
  }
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
  } catch (error) {
    runtimeConfig = defaultRuntimeConfig
    console.warn(
      '[runtime-config] Failed to load runtime-config.json; using the 3-minute default.',
      error,
    )
  }
}

export function getRuntimeConfig(): Readonly<RuntimeConfig> {
  return runtimeConfig
}
