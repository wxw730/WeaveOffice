<script setup lang="ts">
import { ElButton } from 'element-plus'
import type { CollaborationPersistenceStatus } from '@weaveoffice/shared'
defineProps<{ status: CollaborationPersistenceStatus; connected: boolean; busy?: boolean }>()
defineEmits<{ (event: 'recover'): void; (event: 'exit'): void }>()
</script>

<template>
  <aside v-if="status !== 'healthy'" class="persistence-notice" role="alert" data-testid="persistence-suspension">
    <span>文档保存异常或积压过多，已暂停编辑。可重试恢复，或先复制重要内容备份。所有人离开后，未保存修改将被丢弃，可能无法恢复。恢复成功后会重新加载文档，以服务器保留的内容为准。</span>
    <div>
      <el-button type="primary" :loading="status === 'recovering'" :disabled="busy || !connected || status === 'recovering'" @click="$emit('recover')">重试恢复</el-button>
      <el-button :loading="busy" @click="$emit('exit')">退出</el-button>
    </div>
  </aside>
</template>

<style scoped>
.persistence-notice { display: flex; flex-shrink: 0; gap: 0.75rem; align-items: center; flex-wrap: wrap; padding: 0.5rem 0.75rem; background: #fff4df; color: #854d0e; font-size: 0.85rem; }
.persistence-notice > span { flex: 1; min-width: 200px; }
.persistence-notice > div { white-space: nowrap; }
</style>
