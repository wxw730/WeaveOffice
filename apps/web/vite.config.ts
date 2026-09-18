import { fileURLToPath } from 'node:url'

import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'

const appRoot = fileURLToPath(new URL('.', import.meta.url))
const environmentDirectory = fileURLToPath(new URL('../..', import.meta.url))

export default defineConfig(({ mode }) => {
  const fileEnvironment = loadEnv(mode, environmentDirectory, '')
  const environment = { ...fileEnvironment, ...process.env }
  const apiProxyTarget =
    environment.VITE_API_PROXY_TARGET?.trim() || 'http://localhost:3000'
  const collaborationProxyTarget =
    environment.VITE_COLLABORATION_PROXY_TARGET?.trim() ||
    'ws://localhost:1234'
  const proxy = {
    '/api': apiProxyTarget,
    '/collaboration': {
      target: collaborationProxyTarget,
      ws: true,
    },
  }

  return {
    root: appRoot,
    envDir: environmentDirectory,
    plugins: [vue()],
    build: {
      emptyOutDir: true,
      outDir: '../../dist/web',
    },
    preview: { proxy },
    server: {
      proxy,
    },
  }
})
