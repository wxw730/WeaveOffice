import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

const apiProxyTarget =
  process.env.VITE_API_PROXY_TARGET?.trim() || 'http://localhost:3000'

export default defineConfig({
  plugins: [vue()],
  server: {
    proxy: {
      '/api': apiProxyTarget,
    },
  },
})
