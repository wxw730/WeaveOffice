<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

import {
  createWebsocketCollaborationSession,
  type CollaborationAwarenessSnapshot,
} from '../collaboration'
import { createDemoWorkbook } from '../data/demo-workbook'
import {
  createCollaborativeSpreadsheetLifecycle,
  type CollaborativeSpreadsheetLifecycle,
} from '../services/create-collaborative-spreadsheet-lifecycle'
import { createStandaloneSpreadsheet } from '../services/create-standalone-spreadsheet'
import CollaborationPresenceBar from './CollaborationPresenceBar.vue'
import '../styles/univer.css'

const props = defineProps<{
  documentId: string
}>()

const container = ref<HTMLDivElement | null>(null)
const initializationError = ref<string | null>(null)
const awarenessSnapshot = ref<CollaborationAwarenessSnapshot>({
  connectionStatus: 'connecting',
  users: [],
})

let lifecycle: CollaborativeSpreadsheetLifecycle | null = null
let stopped = false
const initializationController = new AbortController()

const clearBrowserTestDriver = (): void => {
  if (
    lifecycle &&
    window.__COLLABORATIVE_SHEET_E2E__ === lifecycle.testDriver
  ) {
    delete window.__COLLABORATIVE_SHEET_E2E__
  }
}

const disposePageSession = (): void => {
  if (stopped) {
    return
  }

  stopped = true
  initializationController.abort()
  clearBrowserTestDriver()
  lifecycle?.dispose()
  lifecycle = null
}

const handlePageHide = (event: PageTransitionEvent): void => {
  if (!event.persisted) {
    disposePageSession()
  }
}

onMounted(async () => {
  window.addEventListener('pagehide', handlePageHide)

  if (!container.value) {
    initializationError.value = '无法找到电子表格挂载容器。'
    return
  }

  try {
    const initialWorkbookData = createDemoWorkbook()
    const createdLifecycle = await createCollaborativeSpreadsheetLifecycle({
      container: container.value,
      documentId: props.documentId,
      initialWorkbookData,
      factories: {
        createCollaborationSession: createWebsocketCollaborationSession,
        createSpreadsheetSession: createStandaloneSpreadsheet,
      },
      onAwarenessChange(snapshot) {
        awarenessSnapshot.value = snapshot
      },
      signal: initializationController.signal,
    })

    if (stopped) {
      createdLifecycle.dispose()
      return
    }

    lifecycle = createdLifecycle
    if (import.meta.env.VITE_ENABLE_E2E_DRIVER === 'true') {
      window.__COLLABORATIVE_SHEET_E2E__ = createdLifecycle.testDriver
    }
  } catch (error) {
    console.error('Collaborative spreadsheet initialization failed.', error)
    awarenessSnapshot.value = {
      connectionStatus: 'disconnected',
      users: [],
    }

    if (initializationController.signal.aborted) {
      return
    }

    initializationError.value =
      error instanceof Error ? error.message : '电子表格初始化失败。'
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('pagehide', handlePageHide)
  disposePageSession()
})
</script>

<template>
  <section class="standalone-spreadsheet">
    <CollaborationPresenceBar :snapshot="awarenessSnapshot" />
    <div ref="container" class="standalone-spreadsheet__host" />
    <div v-if="initializationError" class="standalone-spreadsheet__error" role="alert">
      {{ initializationError }}
    </div>
  </section>
</template>

<style scoped>
.standalone-spreadsheet {
  position: relative;
  display: flex;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
}

.standalone-spreadsheet__host {
  min-height: 0;
  flex: 1;
}

.standalone-spreadsheet__error {
  position: absolute;
  inset: 1rem;
  display: grid;
  place-items: center;
  padding: 1rem;
  border: 1px solid #fecaca;
  border-radius: 0.75rem;
  color: #991b1b;
  background: rgb(254 242 242 / 92%);
  text-align: center;
}
</style>
