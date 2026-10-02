<script setup lang="ts">
import { ElButton, ElDialog } from 'element-plus'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/dialog/style/css'

defineProps<{
  visible: boolean
}>()

defineEmits<{
  (event: 'exit'): void
  (event: 'reenter'): void
}>()
</script>

<template>
  <el-dialog
    :model-value="visible"
    title="已自动退出协作"
    width="min(420px, calc(100vw - 32px))"
    align-center
    :close-on-click-modal="false"
    :close-on-press-escape="false"
    :show-close="false"
  >
    <p class="room-idle-dialog__message">
      您已长时间未操作，已自动退出。
    </p>
    <template #footer>
      <el-button type="primary" @click="$emit('reenter')">
        重新进入
      </el-button>
      <el-button @click="$emit('exit')">退出</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.room-idle-dialog__message {
  margin: 0;
  color: var(--el-text-color-primary);
  font-size: 15px;
  line-height: 1.7;
}
</style>
