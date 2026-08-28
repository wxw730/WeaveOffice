<script setup lang="ts">
import type { ErrorPresentation } from '../lib/api-client'

defineProps<{
  presentation: ErrorPresentation
}>()
</script>

<template>
  <div class="app-error-alert" role="alert">
    <span class="app-error-alert__icon" aria-hidden="true">!</span>
    <div>
      <strong>{{ presentation.title }}</strong>
      <p>{{ presentation.message }}</p>
    </div>
  </div>
</template>

<style scoped>
.app-error-alert {
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  padding: 0.85rem;
  border: 1px solid #fecaca;
  border-radius: 0.7rem;
  color: #7f1d1d;
  background: #fef2f2;
  line-height: 1.5;
}

.app-error-alert__icon {
  display: grid;
  width: 1.35rem;
  height: 1.35rem;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 50%;
  color: #fff;
  background: #dc2626;
  font-size: 0.8rem;
  font-weight: 900;
}

.app-error-alert strong,
.app-error-alert p {
  margin: 0;
}

.app-error-alert p {
  margin-top: 0.2rem;
  color: #991b1b;
  font-size: 0.9rem;
}
</style>
