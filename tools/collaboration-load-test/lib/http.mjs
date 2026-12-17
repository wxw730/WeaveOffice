import http from 'node:http'
import https from 'node:https'

// No redirects: a proxy must not silently send the session to a different host.
// Use core HTTP so Node 20.9.0 does not need experimental Fetch cookie APIs.
export function requestJson(url, { method = 'GET', body, binaryBody, contentType, cookie, timeoutMs = 15000, signal } = {}) {
  const target = new URL(url)
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new Error('不支持的 HTTP 地址。')
  return new Promise((resolve, reject) => {
    if (body !== undefined && binaryBody !== undefined) throw new Error('不能同时发送 JSON 和二进制正文。')
    const bytes = binaryBody === undefined ? (body === undefined ? undefined : Buffer.from(JSON.stringify(body))) : Buffer.from(binaryBody)
    const headers = { accept: 'application/json', 'cache-control': 'no-cache' }
    if (bytes) { headers['content-type'] = contentType || 'application/json'; headers['content-length'] = bytes.length }
    if (cookie) headers.cookie = cookie
    const req = (target.protocol === 'https:' ? https : http).request(target, { method, headers, signal }, res => {
      const chunks = []
      let size = 0
      res.on('data', chunk => {
        size += chunk.length
        if (size > 2 * 1024 * 1024) { req.destroy(new Error('HTTP 响应超过 2 MiB，可能代理路径错误。')); return }
        chunks.push(chunk)
      })
      res.on('error', reject)
      res.on('end', () => {
        const status = res.statusCode || 0
        let json = null
        try { if (size) json = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { /* Never print arbitrary HTML or credentials. */ }
        if (status < 200 || status >= 300) {
          const code = typeof json?.error?.code === 'string' && /^[A-Z0-9_]{1,100}$/u.test(json.error.code) ? ` ${json.error.code}` : ''
          reject(new Error(`${method} ${target.pathname} 返回 HTTP ${status}${code}；检查登录、权限及代理。`))
        } else if (size && json === null) reject(new Error(`${target.pathname} 没有返回 JSON，检查反向代理。`))
        else resolve({ json, headers: res.headers, status })
      })
    })
    const timer = setTimeout(() => req.destroy(new Error(`HTTP 请求超时：${target.pathname}`)), timeoutMs)
    req.once('close', () => clearTimeout(timer))
    req.once('error', error => reject(new Error(error.code ? `HTTP 连接失败 ${error.code}：${target.pathname}` : error.message)))
    req.end(bytes)
  })
}

export async function login(config, userId, signal) {
  const result = await requestJson(`${config.apiBase}/auth/host-login`, {
    method: 'POST', body: { userId }, timeoutMs: config.requestTimeoutMs, signal,
  })
  const entries = result.headers['set-cookie'] || []
  const entry = entries.find(value => value.startsWith('weaveoffice_session='))
  const match = /^weaveoffice_session=([A-Za-z0-9_-]{1,4096})(?:;|$)/u.exec(entry || '')
  if (!match || result.json?.user?.userId !== userId) throw new Error('宿主登录没有返回正确身份或 Session Cookie；检查代理是否保留 Set-Cookie。')
  const identity = { userId, userName: String(result.json.user.userName || userId), cookie: `weaveoffice_session=${match[1]}`,
    secureCookie: /;\s*Secure(?:;|$)/iu.test(entry) }
  // Return the grant before checking /access so callers can log it out even if
  // that second request fails. Never persist the cookie in reports or config.
  return identity
}

export async function authorize(config, identity, signal) {
  if (identity.secureCookie && !config.origin.startsWith('https:')) throw new Error('HTTP 地址返回了 Secure Cookie，与浏览器行为不符；请改用 HTTPS 或校正服务端配置。')
  const result = await requestJson(`${config.apiBase}/documents/${encodeURIComponent(config.collaborationKey)}/access`, {
    cookie: identity.cookie, timeoutMs: config.requestTimeoutMs, signal,
  })
  const access = result.json
  if (access?.user?.userId !== identity.userId || !['owner', 'editor'].includes(access?.role) || access?.document?.type !== 'spreadsheet' ||
      !Number.isSafeInteger(access.document.collaborationGeneration) || access.document.collaborationGeneration < 1 || typeof access.document.id !== 'string') {
    throw new Error('账号没有有效的表格编辑权限，或 /access 响应不兼容。')
  }
  return { ...identity, generation: access.document.collaborationGeneration, role: access.role, documentId: access.document.id }
}

export async function logout(config, identity) {
  await requestJson(`${config.apiBase}/auth/logout`, { method: 'POST', cookie: identity.cookie, timeoutMs: Math.min(config.requestTimeoutMs, 5000) })
}
