<template>
  <section
    class="spreadsheet-loading"
    role="status"
    aria-live="polite"
    aria-label="正在加载表格编辑器"
  >
    <div class="spreadsheet-loading__tabs" aria-hidden="true">
      <span class="spreadsheet-loading__tab" />
      <span class="spreadsheet-loading__tab" />
      <span class="spreadsheet-loading__tab" />
    </div>
    <div class="spreadsheet-loading__toolbar" aria-hidden="true">
      <span
        v-for="index in 12"
        :key="index"
        class="spreadsheet-loading__tool"
      />
    </div>
    <div class="spreadsheet-loading__formula" aria-hidden="true" />
    <div class="spreadsheet-loading__grid" aria-hidden="true" />
    <span class="spreadsheet-loading__message">正在加载表格编辑器…</span>
  </section>
</template>

<style scoped>
.spreadsheet-loading {
  position: relative;
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  overflow: hidden;
  background: #fff;
  color: var(--el-text-color-secondary, #606266);
}

.spreadsheet-loading__tabs,
.spreadsheet-loading__toolbar {
  display: flex;
  flex: none;
  align-items: center;
  border-bottom: 1px solid var(--el-border-color-lighter, #ebeef5);
}

.spreadsheet-loading__tabs {
  height: 2.75rem;
  justify-content: center;
  gap: 1.5rem;
}

.spreadsheet-loading__tab,
.spreadsheet-loading__tool,
.spreadsheet-loading__formula {
  border-radius: 0.25rem;
  background: var(--el-fill-color-light, #f5f7fa);
  animation: spreadsheet-loading-pulse 1.4s ease-in-out infinite;
}

.spreadsheet-loading__tab {
  width: 2.5rem;
  height: 1.25rem;
}

.spreadsheet-loading__toolbar {
  height: 3rem;
  gap: 1rem;
  padding: 0 1.25rem;
}

.spreadsheet-loading__tool {
  width: 1.5rem;
  height: 1.5rem;
}

.spreadsheet-loading__tool:nth-child(4),
.spreadsheet-loading__tool:nth-child(8) {
  width: 5rem;
}

.spreadsheet-loading__formula {
  width: calc(100% - 1rem);
  height: 2rem;
  flex: none;
  margin: 0.5rem;
}

.spreadsheet-loading__grid {
  min-height: 0;
  flex: 1;
  border-top: 1px solid var(--el-border-color-lighter, #ebeef5);
  background-image:
    linear-gradient(
      to right,
      transparent 0,
      transparent 5rem,
      var(--el-border-color-lighter, #ebeef5) 5rem,
      var(--el-border-color-lighter, #ebeef5) calc(5rem + 1px)
    ),
    linear-gradient(
      to bottom,
      transparent 0,
      transparent 1.75rem,
      var(--el-border-color-lighter, #ebeef5) 1.75rem,
      var(--el-border-color-lighter, #ebeef5) calc(1.75rem + 1px)
    );
  background-size: 5rem 100%, 100% 1.75rem;
}

.spreadsheet-loading__message {
  position: absolute;
  top: 10rem;
  left: 50%;
  padding: 0.65rem 1rem;
  border: 1px solid var(--el-border-color-light, #e4e7ed);
  border-radius: var(--el-border-radius-base, 4px);
  background: rgb(255 255 255 / 92%);
  box-shadow: var(--el-box-shadow-light, 0 0 12px rgb(0 0 0 / 12%));
  font-size: 0.85rem;
  transform: translateX(-50%);
}

@keyframes spreadsheet-loading-pulse {
  0%,
  100% {
    opacity: 0.55;
  }

  50% {
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .spreadsheet-loading__tab,
  .spreadsheet-loading__tool,
  .spreadsheet-loading__formula {
    animation: none;
  }
}
</style>
