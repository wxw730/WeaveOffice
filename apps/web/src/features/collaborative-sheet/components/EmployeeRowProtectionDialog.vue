<script setup lang="ts">
import { ElButton, ElDialog, ElForm, ElFormItem, ElOption, ElSelect } from 'element-plus'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { EmployeeRowProtectionController } from '../services/employee-row-protection-controller'
import type { EmployeeProtectionInspection } from '../services/employee-row-protection'

import 'element-plus/es/components/dialog/style/css'
import 'element-plus/es/components/form/style/css'
import 'element-plus/es/components/form-item/style/css'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/option/style/css'

const props = defineProps<{ getController(): EmployeeRowProtectionController | undefined; disabled: boolean }>()
const emit = defineEmits<{ close: [] }>()
const inspection = ref<EmployeeProtectionInspection | null>(null)
const selectedColumn = ref<number>()
const error = ref('')
const success = ref('')
let controller: EmployeeRowProtectionController | undefined
let unsubscribe: (() => void) | undefined

function load(): void {
  error.value = ''
  try {
    if (!controller) throw new Error('表格尚未就绪，请稍后重新打开配置。')
    const current = controller.inspect()
    inspection.value = current
    if (current.enabled) selectedColumn.value = current.column
    else if (!current.columns.some(column => column.index === selectedColumn.value)) selectedColumn.value = undefined
  } catch (reason) {
    inspection.value = null
    error.value = reason instanceof Error ? reason.message : '无法读取防护配置，请稍后重试。'
  }
}

function apply(enabled: boolean): void {
  if (props.disabled || !inspection.value || !controller) return
  error.value = ''; success.value = ''
  try {
    const { sheetId } = inspection.value
    if (enabled) {
      if (selectedColumn.value === undefined) throw new Error('请手动选择工号列。')
      controller.enable(sheetId, selectedColumn.value)
    } else controller.disable(sheetId)
    success.value = enabled ? '已开启一键防护，规则已提交协作同步。' : '已关闭一键防护。'
    load()
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '防护配置失败，请重试。'
  }
}

onMounted(() => {
  controller = props.getController()
  unsubscribe = controller?.subscribe(load)
  load()
})
onBeforeUnmount(() => unsubscribe?.())
</script>

<template>
  <el-dialog
    :model-value="true"
    title="一键防护"
    width="min(560px, calc(100vw - 32px))"
    align-center
    destroy-on-close
    @close="emit('close')"
  >
    <div class="employee-protection" data-testid="employee-protection-dialog">
      <p>仅配置当前工作表。第一行是表头，第二行起按工号逐行授权；同一工号的多行均可访问。</p>
      <p>其他人工号行的单元格内容会被遮蔽，不隐藏行。所有者保留全部权限，文档查看者不会获得编辑权限。</p>
      <template v-if="inspection">
        <p><strong>工作表：</strong>{{ inspection.sheetName }}　<strong>状态：</strong>{{ inspection.enabled ? '已开启' : '未开启' }}</p>
        <el-form label-position="top" @submit.prevent="apply(true)">
          <el-form-item label="工号列" required>
            <el-select
              v-model="selectedColumn"
              placeholder="请选择存储工号的列"
              aria-label="工号列"
              :disabled="disabled || inspection.enabled"
              style="width: 100%"
            >
              <el-option v-for="column in inspection.columns" :key="column.index" :label="column.label" :value="column.index" />
            </el-select>
          </el-form-item>
        </el-form>
      </template>
      <p v-if="inspection?.enabled && inspection.column === -1" class="employee-protection__error" role="alert">防护配置冲突或工号列已不存在，请先关闭一键防护，再重新配置。</p>
      <p class="employee-protection__warning">首行必须填写非空固定值；影响行归属的合并单元格会拒绝配置。空工号和未使用行仅所有者可访问。</p>
      <p class="employee-protection__warning">工号建议填写文本；数字仅支持安全整数，并按显示值匹配，以保留数字格式中的前导零。</p>
      <p class="employee-protection__warning">开启后，修改表头、工号、增删或移动行列、排序及合并前，请先关闭防护，调整后重新开启。开启／关闭会清空各客户端已有的整格撤销历史，避免旧操作改变行归属；后续编辑仍可正常撤销。</p>
      <p class="employee-protection__warning">仅做前端单元格防护，不是服务端数据隔离。浮动图片等独立对象、既有历史版本不因本次配置自动获得行级保密。</p>
      <p v-if="error" class="employee-protection__error" role="alert">{{ error }}</p>
      <p v-if="success" class="employee-protection__success" role="status">{{ success }}</p>
    </div>
    <template #footer>
      <el-button @click="emit('close')">关闭</el-button>
      <el-button v-if="!inspection" @click="load">重新校验</el-button>
      <el-button v-else-if="inspection.enabled" type="danger" :disabled="disabled" @click="apply(false)">关闭一键防护</el-button>
      <el-button v-else type="primary" :disabled="disabled || selectedColumn === undefined" @click="apply(true)">开启一键防护</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.employee-protection { line-height: 1.7; overflow-wrap: anywhere; }
.employee-protection__warning { color: var(--el-color-warning-dark-2); font-size: 0.8rem; }
.employee-protection__error { color: var(--el-color-danger); }
.employee-protection__success { color: var(--el-color-success-dark-2); }
</style>
