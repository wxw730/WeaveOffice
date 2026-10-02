<script setup lang="ts">
import { ElPopover } from 'element-plus'
import { computed } from 'vue'

import 'element-plus/es/components/popover/style/css'

import type {
  CollaborationAwarenessSnapshot,
  CollaborationConnectionStatus,
  CollaborationPresence,
  CollaborationSelection,
} from '../collaboration'

const props = defineProps<{
  compact?: boolean
  compactScreen?: boolean
  touch?: boolean
  readOnly?: boolean
  snapshot: CollaborationAwarenessSnapshot
}>()

const statusLabels: Record<CollaborationConnectionStatus, string> = {
  connecting: '连接中',
  connected: '已连接',
  reconnecting: '正在重连',
  disconnected: '已断开',
}

const visibleUsers = computed(() => props.snapshot.users.slice(0, 3))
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
    :class="{ 'presence-bar--compact': compact, 'presence-bar--small': compactScreen }"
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
      <span v-if="!compactScreen || snapshot.users.length === 0" class="presence-bar__count" data-testid="collaboration-user-count">
        {{ snapshot.users.length }} 人在线
      </span>
      <ElPopover
        v-if="snapshot.users.length > 0"
        placement="bottom"
        :trigger="touch ? 'click' : 'hover'"
        :width="260"
        :show-after="0"
        :hide-after="0"
        :show-arrow="false"
      >
        <template #reference>
          <button
            type="button"
            class="presence-bar__avatars"
            aria-label="查看全部在线用户"
            data-testid="collaboration-user-avatars"
          >
            <span v-if="compactScreen" class="presence-bar__count" data-testid="collaboration-user-count">
              {{ snapshot.users.length }} 人在线
            </span>
            <span
              v-for="presence in visibleUsers"
              v-show="!compactScreen"
              :key="presence.user.id"
              class="presence-bar__avatar"
              :style="{ backgroundColor: presence.user.color }"
              :title="getUserTitle(presence)"
            >
              {{ presence.user.name.slice(-2) }}
            </span>
            <span
              v-if="hiddenUserCount > 0 && !compactScreen"
              class="presence-bar__avatar presence-bar__avatar--more"
              :title="`另有 ${hiddenUserCount} 人在线`"
            >
              +{{ hiddenUserCount }}
            </span>
          </button>
        </template>

        <section class="presence-list" aria-label="当前在线用户">
          <header class="presence-list__header">
            当前在线（{{ snapshot.users.length }}）
          </header>
          <div class="presence-list__body" data-testid="collaboration-user-list">
            <div
              v-for="presence in snapshot.users"
              :key="presence.user.id"
              class="presence-list__item"
              :title="getUserTitle(presence)"
            >
              <span
                class="presence-list__avatar"
                :style="{ backgroundColor: presence.user.color }"
                aria-hidden="true"
              >
                {{ presence.user.name.slice(-2) }}
              </span>
              <span class="presence-list__identity">
                <span class="presence-list__name">{{ presence.user.name }}</span>
                <span
                  v-if="presence.isLocal || presence.connectionCount > 1"
                  class="presence-list__meta"
                >
                  <template v-if="presence.isLocal">本机</template>
                  <template v-if="presence.isLocal && presence.connectionCount > 1">
                    ·
                  </template>
                  <template v-if="presence.connectionCount > 1">
                    {{ presence.connectionCount }} 个窗口
                  </template>
                </span>
              </span>
            </div>
          </div>
        </section>
      </ElPopover>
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
  gap: var(--detail-header-gap, 0.75rem);
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.presence-bar--compact .presence-bar__status,
.presence-bar--compact .presence-bar__users {
  gap: var(--detail-header-gap, 0.75rem);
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

button.presence-bar__avatars {
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

@media (pointer: coarse) {
  button.presence-bar__avatars {
    min-height: 36px;
  }
}

.presence-bar__connection {
  gap: 0.4rem;
  font-weight: 700;
  white-space: nowrap;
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
  cursor: default;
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

.presence-list__header {
  padding: 0.15rem 0.25rem 0.65rem;
  border-bottom: 1px solid #ebeef5;
  color: #303133;
  font-size: 0.85rem;
  font-weight: 700;
}

.presence-list__body {
  max-height: 15rem;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.35rem 0.1rem 0.1rem;
}

.presence-list__item {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.65rem;
  padding: 0.45rem 0.25rem;
  border-radius: 0.35rem;
}

.presence-list__item:hover {
  background: #f5f7fa;
}

.presence-list__avatar {
  display: grid;
  width: 2rem;
  height: 2rem;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 50%;
  color: #ffffff;
  font-size: 0.68rem;
  font-weight: 800;
}

.presence-list__identity {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 0.1rem;
}

.presence-list__name {
  overflow: hidden;
  color: #303133;
  font-size: 0.82rem;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.presence-list__meta {
  color: #909399;
  font-size: 0.72rem;
}

@media (max-width: 640px) {
  .presence-bar:not(.presence-bar--small) .presence-bar__count {
    display: none;
  }
}
</style>
