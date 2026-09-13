import { createApp } from 'vue'

import App from './App.vue'
import { loadRuntimeConfig } from './lib/runtime-config'
import router from './router'
import './style.css'

async function bootstrap(): Promise<void> {
  await loadRuntimeConfig()
  createApp(App).use(router).mount('#app')
}

void bootstrap()
