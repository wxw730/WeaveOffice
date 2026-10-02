<script setup lang="ts">
import { ElButton, ElDropdown, ElDropdownItem, ElDropdownMenu } from 'element-plus'

import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/dropdown/style/css'
import 'element-plus/es/components/dropdown-item/style/css'
import 'element-plus/es/components/dropdown-menu/style/css'

defineProps<{
  compact: boolean
  disabled?: boolean
  exporting: boolean
  format: 'XLSX' | 'DOCX'
}>()
defineEmits<{ (event: 'export'): void }>()
</script>

<template>
  <el-dropdown v-if="compact" trigger="click" @command="$emit('export')">
    <el-button size="small" aria-label="更多文档操作" :loading="exporting">
      更多
    </el-button>
    <template #dropdown>
      <el-dropdown-menu>
        <el-dropdown-item command="export" :disabled="disabled || exporting">
          {{ exporting ? '导出中…' : `导出 ${format}` }}
        </el-dropdown-item>
      </el-dropdown-menu>
    </template>
  </el-dropdown>
  <el-button
    v-else
    type="primary"
    size="small"
    :loading="exporting"
    :disabled="disabled || exporting"
    @click="$emit('export')"
  >
    {{ exporting ? '导出中…' : `导出 ${format}` }}
  </el-button>
</template>

<style scoped>
.el-dropdown .el-button {
  min-height: 36px;
}
</style>
