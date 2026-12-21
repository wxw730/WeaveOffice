# GDT token 解密与登录接口

更新于 2026-12-21。

## 按环境配置

部署新 API 镜像前，请先确认各环境的宿主加密密钥。环境变量 `GDT_SECRET_KEY_BASE64`
填写对应 16 字节 SM4 密钥的标准 Base64 字符串，共 24 个字符，末尾为 `==`。
没有内置默认值。API 启动时读取一次，每个环境可以使用相同镜像。

- 本地开发在根目录的 `.env` 中设置该变量。
- Docker Compose 在 `deploy/container/.env` 或启动 Compose 的环境中设置，重建 API 容器。
  避免将密钥写入与 Collaboration 共用的 `weaveoffice.env`。
- K8s 在各环境的命名空间分别创建 Opaque Secret `weaveoffice-gdt`，键名为
  `GDT_SECRET_KEY_BASE64`。控制台明文值或 YAML 的 `stringData` 中直接填写上述字符串。
  使用 YAML 的 `data` 时，需要对上述字符串再做一层 Kubernetes 要求的 Base64 编码。
  API 容器最终收到的值应为原始的 24 字符串。详见 [Kubernetes Secret](https://kubernetes.io/docs/concepts/configuration/secret/)。
- [API Deployment 模板](../deploy/kubernetes/weaveoffice-api.yaml) 已添加可选的 `secretKeyRef`。
  已有部署请在控制台给 API 容器的同名环境变量关联此 Secret 的键。无需为迁移 Job、其他服务
  或共享 ConfigMap 配置密钥。轮换时与宿主协调切换，更新 Secret 后滚动重启所有 API 副本。
  同一时刻每个进程只接受一个密钥，滚动期间新旧副本可能出现登录结果差异。
- 不要将实际密钥写入仓库、浏览器配置或日志。旧版本的固定密钥在历史提交和旧镜像中仍可能存在，
  若已用于实际环境，请与宿主方协调轮换。

| 模式和配置 | 行为 |
| --- | --- |
| `local` | 忽略 GDT 密钥，不注册 GDT 接口，返回 404 |
| `host` 或 `hybrid`，未设置或空白 | 其他登录照常工作，合法请求体的 GDT 登录返回 503 `GDT_LOGIN_NOT_CONFIGURED`，不修改会话 |
| `host` 或 `hybrid`，非空但格式错误 | API 拒绝启动，错误标明变量名和格式要求 |
| `host` 或 `hybrid`，格式正确 | 用本环境密钥解密，解密或工号格式校验失败返回 401 `GDT_TOKEN_INVALID` |

## 已实现

服务端函数：`packages/auth/src/gdt-token.ts` 的 `decryptGdtToken(token, key)`。

- 使用 Node.js 原生 `crypto.createDecipheriv`，不新增 SM4 第三方依赖。
- API 在启动时解码密钥并创建解密函数，配置对象不保存明文密钥。
- 用户提供的样例匹配 **SM4-CBC、PKCS#7 填充、IV 等于解码后的密钥**。
  ECB 尝试填充校验失败；CBC 解密结果重新加密后与原密文完全一致。
  这是样例验证出的兼容参数，不表示 SM4 具有统一默认模式。
- 接受标准 Base64 和一次 URL 编码的 Base64（如 `%3D`、`%2B`、`%2F`）；保留 `+`，
  不使用会把 `+` 转为空格的表单解析，不静默容忍双重编码、杂字符或缺失填充。
- 输入长度最多 4096 个字符，验证 Base64 规范编码、非空且为 16 字节整数倍的密文、
  PKCS#7 填充和 UTF-8。失败统一抛出 `GdtTokenDecryptionError`，错误不包含密钥、密文或明文。
- 返回完整明文，不 JSON 解析、不按逗号拆分、不截取工号、不推断时间含义或有效期。
  新增的 `decryptGdtUserId(token, key)` 在此基础上取第一个英文逗号前的工号，保留大小写和前导零，
  要求 1～36 个字符，以字母或数字开头，其余允许字母、数字、`.`、`_`、`-`；不 trim 或转数字。
  缺少逗号、空工号、工号不合法一律拒绝，不将整段明文当作工号。

明文只解释首个英文逗号前的工号。后缀的含义、时区、过期与防重放规则尚未确认，
当前不会校验后缀。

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
  "user": {"userId":"test001","userName":"数据库中的姓名"},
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

## 安全边界

CBC 本身不提供身份来源／完整性保证或防重放能力；填充和 UTF-8 通过不能证明 token 未被修改。
固定 IV、IV 与密钥相同只为匹配此样例，不应作为新协议的安全设计。各环境独立配置密钥，仍需单独评估 token 防重放。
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
填充及工号规则。HTTP 专项使用模拟登录服务，使用独立测试密钥验证跨环境隔离、未配置密钥、工号、JSON 参数、模式、Cookie、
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
