<script setup lang="ts">
import { ElAlert } from 'element-plus'

import type { ErrorPresentation } from '../lib/api-client'

import 'element-plus/es/components/base/style/css'
import 'element-plus/es/components/alert/style/css'

defineProps<{
  presentation: ErrorPresentation
}>()
</script>

<template>
  <el-alert
    class="app-error-alert"
    type="error"
    :title="presentation.title"
    :description="presentation.message"
    :closable="false"
    show-icon
  />
</template>

<style scoped>
.app-error-alert {
  border: 1px solid var(--el-color-error-light-7);
}
</style>
