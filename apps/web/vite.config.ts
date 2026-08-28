import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

const apiProxyTarget =
  process.env.VITE_API_PROXY_TARGET?.trim() || 'http://localhost:3000'

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  envDir: '../..',
  plugins: [vue()],
  build: {
    emptyOutDir: true,
    outDir: '../../dist/web',
  },
  server: {
    proxy: {
      '/api': apiProxyTarget,
    },
  },
})
