<script setup lang="ts">
import { ElButton, ElDialog } from 'element-plus'
import { watch } from 'vue'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/dialog/style/css'

const props = defineProps<{
  visible: boolean
  pendingEdit?: boolean
  busy?: boolean
}>()

let previousEditorFocus: HTMLElement | null = null
watch(() => props.visible, (visible) => {
  if (visible && props.pendingEdit) {
    previousEditorFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  }
})
const restoreEditorFocus = (): void => {
  // Do not move the caret or edit the native document; just return keyboard focus.
  if (previousEditorFocus?.isConnected) previousEditorFocus.focus({ preventScroll: true })
  previousEditorFocus = null
  emit('closed')
}

const emit = defineEmits<{
  (event: 'exit'): void
  (event: 'reenter'): void
  (event: 'closed'): void
}>()
</script>

<template>
  <el-dialog
    :model-value="visible"
    :title="pendingEdit ? '闲置退出已暂停' : '已自动退出协作'"
    width="min(420px, calc(100vw - 32px))"
    align-center
    :close-on-click-modal="false"
    :close-on-press-escape="false"
    :show-close="false"
    @closed="restoreEditorFocus"
  >
    <p class="room-idle-dialog__message">
      {{ pendingEdit ? '当前单元格有未提交修改，闲置退出已暂停。请选择继续编辑，或放弃修改并退出。' : '您已长时间未操作，已自动退出。' }}
    </p>
    <template #footer>
      <el-button type="primary" :disabled="busy" @click="$emit('reenter')">
        {{ pendingEdit ? '继续编辑' : '重新进入' }}
      </el-button>
      <el-button :loading="busy" @click="$emit('exit')">{{ pendingEdit ? '放弃修改并退出' : '退出' }}</el-button>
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
