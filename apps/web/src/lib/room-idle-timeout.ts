import { onBeforeUnmount, onMounted } from 'vue'

import { getRuntimeConfig } from './runtime-config'

export const ROOM_IDLE_TIMEOUT_TEST_EVENT =
  'weaveoffice:test-room-idle-timeout'

const ACTIVITY_EVENTS = [
  'input',
  'keydown',
  'pointerdown',
  'pointermove',
  'touchstart',
  'wheel',
] as const
const POINTER_MOVE_THROTTLE_MS = 1_000

export interface RoomIdleTimeoutController {
  restart(): void
  stop(): void
}

interface UseRoomIdleTimeoutOptions {
  onTimeout(): void
  timeoutMs?: number
}

/**
 * Ends a collaboration-room session after a continuous period without local
 * keyboard, pointer, touch, input, or scrolling activity.
 */
export function useRoomIdleTimeout(
  options: UseRoomIdleTimeoutOptions,
): RoomIdleTimeoutController {
  const timeoutMs =
    options.timeoutMs ?? getRuntimeConfig().collaboration.roomIdleTimeoutMs
  let active = false
  let deadline = 0
  let lastPointerMoveAt = 0
  let timer: number | undefined

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError('Room idle timeout must be a positive number.')
  }

  const clearTimer = (): void => {
    if (timer === undefined) return
    window.clearTimeout(timer)
    timer = undefined
  }

  const expire = (): void => {
    if (!active) return
    active = false
    clearTimer()
    options.onTimeout()
  }

  const expireIfDeadlinePassed = (): boolean => {
    if (!active || Date.now() < deadline) return false
    expire()
    return true
  }

  const schedule = (): void => {
    clearTimer()
    if (!active) return
    timer = window.setTimeout(() => {
      if (!expireIfDeadlinePassed()) {
        schedule()
      }
    }, Math.max(0, deadline - Date.now()))
  }

  const recordActivity = (event: Event): void => {
    if (!active) return
    const now = Date.now()
    if (expireIfDeadlinePassed()) return
    if (
      event.type === 'pointermove' &&
      now - lastPointerMoveAt < POINTER_MOVE_THROTTLE_MS
    ) {
      return
    }
    if (event.type === 'pointermove') lastPointerMoveAt = now
    deadline = now + timeoutMs
    schedule()
  }

  const restart = (): void => {
    active = true
    deadline = Date.now() + timeoutMs
    schedule()
  }

  const stop = (): void => {
    active = false
    clearTimer()
  }

  onMounted(() => {
    for (const eventName of ACTIVITY_EVENTS) {
      window.addEventListener(eventName, recordActivity, {
        capture: true,
        passive: true,
      })
    }
    if (import.meta.env.VITE_ENABLE_E2E_DRIVER === 'true') {
      window.addEventListener(ROOM_IDLE_TIMEOUT_TEST_EVENT, expire)
    }
    window.addEventListener('focus', expireIfDeadlinePassed)
    document.addEventListener('visibilitychange', expireIfDeadlinePassed)
    restart()
  })

  onBeforeUnmount(() => {
    stop()
    for (const eventName of ACTIVITY_EVENTS) {
      window.removeEventListener(eventName, recordActivity, true)
    }
    if (import.meta.env.VITE_ENABLE_E2E_DRIVER === 'true') {
      window.removeEventListener(ROOM_IDLE_TIMEOUT_TEST_EVENT, expire)
    }
    window.removeEventListener('focus', expireIfDeadlinePassed)
    document.removeEventListener('visibilitychange', expireIfDeadlinePassed)
  })

  return { restart, stop }
}
