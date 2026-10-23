import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** Test-only assets. Never install Vue 2 in the production Vue 3 workspace. */
export async function loadHostVue2Runtime(root) {
  const assets = {
    'vue.js': 'vue@2.6.14/dist/vue.js',
    'element.js': 'element-ui@2.15.14/lib/index.js',
    'element.css': 'element-ui@2.15.14/lib/theme-chalk/index.css',
    'element-icons.woff': 'element-ui@2.15.14/lib/theme-chalk/fonts/element-icons.woff',
  }
  return Object.fromEntries(await Promise.all(Object.entries(assets).map(async ([name, asset]) => {
    if (process.env.HOST_OFFICE_TEST_RUNTIME_DIR) return [name, await readFile(path.join(process.env.HOST_OFFICE_TEST_RUNTIME_DIR, name))]
    const cache = path.join(root, 'test-results/host-office-home/runtime-vue2.6.14-element2.15.14', name)
    try { return [name, await readFile(cache)] } catch (error) { if (error.code !== 'ENOENT') throw error }
    let lastError
    for (const base of ['https://cdn.jsdelivr.net/npm/', 'https://unpkg.com/']) {
      try {
        const response = await fetch(base + asset, { signal: AbortSignal.timeout(30000) })
        if (!response.ok) throw new Error(`Test runtime download failed: HTTP ${response.status}`)
        const bytes = Buffer.from(await response.arrayBuffer())
        await mkdir(path.dirname(cache), { recursive: true })
        await writeFile(cache, bytes)
        return [name, bytes]
      } catch (error) { lastError = error }
    }
    throw lastError
  })))
}
