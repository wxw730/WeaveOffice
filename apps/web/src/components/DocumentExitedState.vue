<script setup lang="ts">
import { ElButton, ElResult } from 'element-plus'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/result/style/css'

defineProps<{ busy?: boolean }>()
defineEmits<{ (event: 'reenter'): void }>()
</script>

<template>
  <section class="document-exited-state" data-testid="document-exited-state" role="status">
    <el-result
      icon="info"
      title="已退出文档"
      sub-title="协作连接已断开。请手动关闭当前标签页或窗口。"
    >
      <template #extra>
        <el-button type="primary" :disabled="busy" @click="$emit('reenter')">重新进入文档</el-button>
      </template>
    </el-result>
  </section>
</template>

<style scoped>
.document-exited-state {
  display: grid;
  flex: 1;
  min-height: 0;
  place-items: center;
  overflow: auto;
  padding: 16px;
}
</style>
