# GDT token 解密与登录接口

日期：2026-10-29。先完成解密，经用户确认逗号前为工号后，已接入登录；不处理逗号后内容的有效期。

## 已实现

服务端函数：`packages/auth/src/gdt-token.ts` 的 `decryptGdtToken(token)`。

- 使用 Node.js 原生 `crypto.createDecipheriv`，不新增 SM4 第三方依赖。
- 密钥按用户要求暂时固定在服务端源码，Base64 解码后是 16 字节；不写入前端或普通日志。
- 用户提供的样例匹配 **SM4-CBC、PKCS#7 填充、IV 等于解码后的密钥**。
  ECB 尝试填充校验失败；CBC 解密结果重新加密后与原密文完全一致。
  这是样例验证出的兼容参数，不表示 SM4 具有统一默认模式。
- 接受标准 Base64 和一次 URL 编码的 Base64（如 `%3D`、`%2B`、`%2F`）；保留 `+`，
  不使用会把 `+` 转为空格的表单解析，不静默容忍双重编码、杂字符或缺失填充。
- 输入长度最多 4096 个字符，验证 Base64 规范编码、非空且为 16 字节整数倍的密文、
  PKCS#7 填充和 UTF-8。失败统一抛出 `GdtTokenDecryptionError`，错误不包含密钥、密文或明文。
- 返回完整明文，不 JSON 解析、不按逗号拆分、不截取工号、不推断时间含义或有效期。
  新增的 `decryptGdtUserId(token)` 在此基础上取第一个英文逗号前的工号，保留大小写和前导零，
  要求 1～36 个字符，以字母或数字开头，其余允许字母、数字、`.`、`_`、`-`；不 trim 或转数字。
  缺少逗号、空工号、工号不合法一律拒绝，不将整段明文当作工号。

用户样例的解密结果：

```text
w14645,20261029133928
```

确认工号为 `w14645`。尾部看起来是时间字符串，但其含义、时区、过期与防重放规则尚未确认，
本次不据此拒绝请求；后半段为空、不是时间或包含其他逗号也不作解释。

## 接口与会话

```http
POST /api/v1/auth/gdt-login
Content-Type: application/json

{"token":"宿主提供的SM4密文"}
```

只接受 JSON 对象中的 `token` 字段，不接受工号／姓名等附加字段、查询参数形式的登录凭证或明文
工号兜底。支持原示例中 `%3D` 等一次 URL 编码，调用方不需要手动解码。

`AUTH_MODE=host` 或 `hybrid` 开放此入口；`local` 不注册，返回 404。不改变 `/auth/config` 的
模式协议或页面按钮；原 `/auth/host-login` 和普通登录的现有模式行为不变。

解密和工号校验通过后，调用现有 `HostLoginService.login`。两个路由复用同一后处理函数：

1. 查询 `sys_user.user_name`，必须存在且 `status=1`；姓名以 `real_name` 为准，不创建用户。
2. 同用户有效 Cookie 会话复用原 Token／原到期时间，只更新活跃时间；无有效会话则新建。
   不按工号全局复用其他浏览器会话，也不自动授予文档权限。
3. 当前 Cookie 属于其他用户或已失效时，复用原事务切换规则和旧会话全分片刷新通知。
   通知失败返回 503，不下发新 Cookie，并尝试删除未下发的会话；保留原 Cookie 以供重试。
4. 成功返回 HTTP 200、`Cache-Control: no-store`，通过 `Set-Cookie` 写入 `weaveoffice_session`。
   Cookie 的 HttpOnly、SameSite、Path、Secure 及 Session TTL／清理机制完全沿用宿主登录。
   自 2026-11-23 起，仅 GDT 登录在 JSON 中额外返回 `sessionToken`，值与该 Cookie 完全一致，
   是可用于认证的原始 Session Token，不是数据库 Session ID 或 Token 哈希。

```json
{
  "user": {"userId":"w14645","userName":"数据库中的姓名"},
  "sessionToken": "与weaveoffice_session相同的值"
}
```

原 `/auth/host-login`、密码登录和 `/auth/me` 的响应仍只包含 `user`；错误响应不返回
`sessionToken`。其他接口仍按现有 Cookie 方式认证，本次不新增 Bearer Token 认证。

请求体不合规为 400；密文／工号格式无效为 401 `GDT_TOKEN_INVALID`；用户不存在或停用沿用
401 `HOST_USER_UNAVAILABLE`；会话切换通知失败沿用 503 `HOST_SESSION_SWITCH_REFRESH_FAILED`。
数据库执行异常沿用 500，不伪装成凭证无效。凭证无效／用户不可用不会覆盖或撤销原 Cookie 会话。
不返回输入密文、解密明文或密钥，不记录 GDT 凭证或 Session Token 内容，也不开放单独的公开解密接口。

调用示例（宿主使用同源代理）：

```js
const response = await fetch('/api/v1/auth/gdt-login', {
  method: 'POST',
  credentials: 'include',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: hostToken })
})
if (!response.ok) throw new Error('登录失败，请按响应错误处理')
const { user, sessionToken } = await response.json()
// sessionToken 是敏感登录凭证；不要打印到日志或写入公开存储。
// 成功后再查询文档权限、初始化编辑器和建立 WebSocket。
```

本次仅更新 API 镜像；原来已配置 host/hybrid 的环境不改 ConfigMap，不修改数据库结构，不升级
第三方依赖，不需要更新 Web、Collaboration 或 Conversion。本地修改不等于已经部署到内网。

## 安全边界

CBC 本身不提供身份来源／完整性保证或防重放能力；填充和 UTF-8 通过不能证明 token 未被修改。
固定 IV、IV 与密钥相同只为匹配此样例，不应作为新协议的安全设计。当前硬编码密钥按用户要求
暂用于接入；正式投产需评估密钥管理、轮换和 token 防重放，不应把密钥下发前端。
后缀不校验意味着旧 token 仍可用于登录，不能将 Session 的 30 天默认有效期视为 GDT token 的
有效期。原明文 host-login 入口仍然存在，两者同时开放并不消除其已有的身份冒用边界。
响应体中的 `sessionToken` 可被调用方 JavaScript 读取，Cookie 的 HttpOnly 不会保护该副本。
应使用 HTTPS／可信内网传输，调用方不要记录、公开或不必要地持久化；响应保持 `no-store`。

## 验证

项目 Node.js 24 环境执行（运行时需支持 OpenSSL `sm4-cbc`）：

```bash
npm run verify:gdt-token
npm run verify:gdt-login
npm run verify:gdt-login:integration
npm run verify:host-login
npm run verify:api
npm run build
```

解密专项不连接数据库，覆盖样例、重新加密比对、UTF-8、块边界、URL/Base64、超限、非法
填充及工号规则。HTTP 专项使用模拟登录服务，验证真实样例的工号、JSON 参数、模式、Cookie、
Session 响应一致性、数据库姓名和异常分支。MySQL 专项使用唯一用户与独立回滚事务，
验证返回的 Session 可认证、固定有效期／并发复用、
两入口互通、多设备隔离、停用／未知用户、无隐式文档授权、切换通知失败重试、过期与退出；
不修改真实用户，也不依赖 MinIO。原宿主专项另行验证真实 WebSocket 的会话失效和只读保护。

2026-10-29 首次结果：解密／工号规则 61 项、GDT HTTP 36 项、真实 MySQL 12 项全部通过；原宿主登录
真实 WebSocket 专项、常规 API 与 XLSX 导出权限 49 项通过，前后端类型检查和生产构建通过。
构建仅保留既有第三方 `use client` 与大分包警告。尚未在内网宿主客户端或 GreatDB 现场联调。

2026-11-23 Session 响应扩展回归：解密 61 项、GDT HTTP 37 项、真实 MySQL 12 项，
原宿主登录（含真实 WebSocket）、前后端类型检查及生产构建均通过。确认新建／复用／切换
返回的 Session 与 Cookie 一致、可认证，失败不返回 Session，原宿主登录响应不变；
MySQL 专项测试数据已回滚。构建仍只有既有第三方指令与大分包警告，未部署内网。
