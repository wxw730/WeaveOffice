<script setup lang="ts">
import { computed } from 'vue'

import type {
  CollaborationAwarenessSnapshot,
  CollaborationConnectionStatus,
  CollaborationPresence,
  CollaborationSelection,
} from '../collaboration'

const props = defineProps<{
  compact?: boolean
  readOnly?: boolean
  snapshot: CollaborationAwarenessSnapshot
}>()

const statusLabels: Record<CollaborationConnectionStatus, string> = {
  connecting: '连接中',
  connected: '已连接',
  reconnecting: '正在重连',
  disconnected: '已断开',
}

const visibleUsers = computed(() => props.snapshot.users.slice(0, 8))
const hiddenUserCount = computed(() =>
  Math.max(0, props.snapshot.users.length - visibleUsers.value.length),
)

function columnToName(column: number): string {
  let value = column + 1
  let name = ''

  while (value > 0) {
    value -= 1
    name = String.fromCharCode(65 + (value % 26)) + name
    value = Math.floor(value / 26)
  }

  return name
}

function formatSelection(selection: CollaborationSelection): string {
  const start = `${columnToName(selection.startColumn)}${selection.startRow + 1}`
  const end = `${columnToName(selection.endColumn)}${selection.endRow + 1}`
  return start === end ? start : `${start}:${end}`
}

function getUserTitle(presence: CollaborationPresence): string {
  const owner = presence.isLocal ? '（本机）' : ''
  const location = presence.selectedSheetId
    ? ` · ${presence.selectedSheetId}`
    : ''
  const selection = presence.selections[0]
    ? ` · ${formatSelection(presence.selections[0])}`
    : ''
  const connections =
    presence.connectionCount > 1
      ? ` · ${presence.connectionCount} 个窗口`
      : ''
  return `${presence.user.name}${owner}${connections}${location}${selection}`
}
</script>

<template>
  <aside
    class="presence-bar"
    :class="{ 'presence-bar--compact': compact }"
    aria-label="协作状态"
  >
    <div class="presence-bar__status">
      <div
        class="presence-bar__connection"
        :data-status="snapshot.connectionStatus"
        data-testid="collaboration-connection"
      >
        <span class="presence-bar__connection-dot" aria-hidden="true" />
        {{ statusLabels[snapshot.connectionStatus] }}
      </div>
      <span
        v-if="readOnly"
        class="presence-bar__readonly"
        data-testid="collaboration-readonly"
      >
        只读查看
      </span>
    </div>

    <div class="presence-bar__users">
      <span class="presence-bar__count" data-testid="collaboration-user-count">
        {{ snapshot.users.length }} 人在线
      </span>
      <div class="presence-bar__avatars" aria-label="在线用户">
        <span
          v-for="presence in visibleUsers"
          :key="presence.user.id"
          class="presence-bar__avatar"
          :style="{ backgroundColor: presence.user.color }"
          :title="getUserTitle(presence)"
        >
          {{ presence.user.name.slice(-2) }}
        </span>
        <span
          v-if="hiddenUserCount > 0"
          class="presence-bar__avatar presence-bar__avatar--more"
        >
          +{{ hiddenUserCount }}
        </span>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.presence-bar {
  display: flex;
  min-height: 2.5rem;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.4rem 0.65rem;
  border: 1px solid #dbe5ef;
  border-bottom: 0;
  border-radius: 0.75rem 0.75rem 0 0;
  background: #ffffff;
  color: #475569;
  font-size: 0.8rem;
}

.presence-bar--compact {
  min-height: 2rem;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.presence-bar__status,
.presence-bar__connection,
.presence-bar__users,
.presence-bar__avatars {
  display: flex;
  align-items: center;
}

.presence-bar__status {
  min-width: 0;
  gap: 0.65rem;
}

.presence-bar__connection {
  gap: 0.4rem;
  font-weight: 700;
}

.presence-bar__connection-dot {
  width: 0.55rem;
  height: 0.55rem;
  border-radius: 50%;
  background: #94a3b8;
}

.presence-bar__connection[data-status='connected']
  .presence-bar__connection-dot {
  background: #16a34a;
}

.presence-bar__connection[data-status='connecting']
  .presence-bar__connection-dot,
.presence-bar__connection[data-status='reconnecting']
  .presence-bar__connection-dot {
  background: #f59e0b;
}

.presence-bar__connection[data-status='disconnected']
  .presence-bar__connection-dot {
  background: #dc2626;
}

.presence-bar__readonly {
  padding: 0.22rem 0.55rem;
  border: 1px solid #fde68a;
  border-radius: 999px;
  color: #92400e;
  background: #fffbeb;
  font-size: 0.75rem;
  font-weight: 800;
  white-space: nowrap;
}

.presence-bar__users {
  min-width: 0;
  justify-content: flex-end;
  gap: 0.65rem;
}

.presence-bar__count {
  white-space: nowrap;
}

.presence-bar__avatars {
  padding-right: 0.2rem;
}

.presence-bar__avatar {
  display: grid;
  width: 1.75rem;
  height: 1.75rem;
  place-items: center;
  margin-right: -0.25rem;
  border: 2px solid #ffffff;
  border-radius: 50%;
  color: #ffffff;
  font-size: 0.62rem;
  font-weight: 800;
  cursor: default;
}

.presence-bar__avatar--more {
  color: #475569;
  background: #e2e8f0;
}

@media (max-width: 640px) {
  .presence-bar__count {
    display: none;
  }
}
</style>
