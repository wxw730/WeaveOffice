# 宿主用户登录接口

日期：2026-10-20。提供后端接口、模式配置、会话维护、用户表字段对齐及登录页手动测试按钮；尚未绑定具体客户端 JS 桥。

2026-10-29：新增同模式下的 `POST /api/v1/auth/gdt-login`，接受 JSON `{ "token": "SM4密文" }`，
解密后取第一个逗号前的工号。两种入口共用用户检查、会话复用／切换、分片撤销通知及 Cookie
处理；原 host-login 不变。密文参数、限制与测试见[GDT 登录说明](./gdt-token-decryption.md)。

## 1. 信任边界

按用户明确选择，本接口**不验证宿主登录状态或认证凭证**，信任调用者声明的用户 ID。
查询用户存在且 `status = 1` 不代表证明了调用者身份：可访问接口的人可以提交其他用户 ID，
取得其会话及相应文档权限。内网、页面随客户端关闭、查询用户表均不能消除这一风险。
不是 SSO 或身份凭证交换；默认关闭，不应在普通独立部署中启用。

现有文档成员、分享、查看者只读、文件归属、导出权限仍然校验，但按该会话所声明的用户执行。
不在每次编辑或每个 Yjs Update 时新增认证 SQL，也不改变协同模型、图片地址、转换协议。

## 2. 模式与配置

API 读取以下环境变量；示例已补入 `.env.example`、`deploy/weaveoffice.env.example`、
`deploy/container/weaveoffice.env.example`、`deploy/kubernetes/config/server.env.example`（中文注释）。

| 配置 | 默认值 | 含义 |
| --- | --- | --- |
| `AUTH_MODE` | `local` | `local` 仅普通登录/注册；`host` 仅宿主登录；`hybrid` 两者同时开放 |
| `HOST_SESSION_TTL_MS` | `2592000000` | 新宿主会话固定有效期，默认 30 天；正整数、最多 30 天 |
| `SESSION_CLEANUP_INTERVAL_MS` | `600000` | host/hybrid 模式，每 10 分钟执行一次过期会话清理；正整数，最多 2147483647 |
| `SESSION_CLEANUP_BATCH_SIZE` | `500` | 每批最多删除 500 条已过期会话；允许 1～5000 |

普通密码登录有效期保持原先 30 天。宿主有效期仅用于**新建**宿主会话；重复进入或修改配置不会
延长/缩短现有会话。混合模式复用普通登录会话时，也保留其原过期时间。用户可自行退出后重新登录。

开发测试可显式配置 `AUTH_MODE=hybrid`；默认 `.env` 未被自动修改，宿主接口仍返回 404。
`host` 模式在后端不注册普通登录、注册路由（404），不是只隐藏页面按钮。
`/auth/me`、`/auth/logout`、文档授权及其他业务路由在各模式保持可用。模式切换不自动清除已有会话。

登录页从公开只读 `GET /api/v1/auth/config` 获取 `{ "mode": "local|host|hybrid" }`，响应禁止缓存，
不返回任何认证凭证或部署秘密。普通模式不显示宿主按钮；混合模式保留密码登录并增加“宿主登录（测试）”；
宿主模式隐藏密码和注册，仅填工号即可点击测试按钮或回车提交。注册子页面不显示宿主按钮。
无需增加前端环境变量；配置读取失败/3 秒超时不开放宿主按钮，提示检查 API，仍允许尝试普通登录。

本地手动测试：在 `.env` 设置 `AUTH_MODE=hybrid`，重启最新 API 并刷新 `/login`，填写
`sys_user.user_name` 后点击“宿主登录（测试）”，密码可留空。账号必须存在且 `status=1`。
登录成功更新前端认证缓存，再跳转原 `redirect` 或首页；请求期间禁用表单，避免重复请求及身份切换。
该入口是用户明确要求的手工测试入口，不会自动从客户端获取身份，也不改变已说明的冒用风险。

示例只开启宿主入口：

```dotenv
AUTH_MODE=host
HOST_SESSION_TTL_MS=2592000000
SESSION_CLEANUP_INTERVAL_MS=600000
SESSION_CLEANUP_BATCH_SIZE=500
```

Cookie 沿用 `weaveoffice_session`、HttpOnly、SameSite=Lax、Path=/，Secure 由原
`SESSION_COOKIE_SECURE` 配置控制；生产应使用 HTTPS。WebView 必须允许保存并发送 Cookie。

## 3. 接口

```http
POST /api/v1/auth/host-login
Content-Type: application/json

{"userId":"wxw730"}
```

只接受 `userId`。必须是 1～36 个字符，以英文字母或数字开头，后续允许字母、数字、`.`、`_`、`-`；
不转数字、不强制大小写、不用显示姓名替代身份。现有 `ascii_bin` 身份语义保留。
不接受 `userName`、`real_name`、角色、有效期或密码等额外字段；姓名以数据库值为准。

成功 200，响应 `Cache-Control: no-store`，并设置 Session Cookie：

```json
{"user":{"userId":"wxw730","userName":"王兴闻 Jack"}}
```

| 情况 | 结果 |
| --- | --- |
| Cookie 对应同一用户的有效 Session | 复用原 Token/原有效期，更新最近访问时间，不新增记录 |
| 无 Cookie | 创建独立新会话，不按 userId 复用其他设备会话 |
| Cookie 不存在于数据库，或会话过期 | 生成新随机 Token，不接受客户端指定 Token 作为新会话 ID |
| Cookie 对应其他用户 | 短事务撤销当前旧会话并创建新会话；提交后通知所有协作分片重校验旧会话连接 |
| 用户不存在或 status 不为 1 | 401 `HOST_USER_UNAVAILABLE`，不创建会话、不替换当前 Cookie/撤销当前会话 |
| 参数不合法 | 400，沿用项目参数校验响应 |
| 模式未开放宿主入口 | 404 |
| 切换会话后的协作通知失败 | 503 `HOST_SESSION_SWITCH_REFRESH_FAILED`，不下发新 Cookie，可用原 Cookie 重试 |
| 数据库操作失败 | 500，沿用项目错误响应，事务回滚 |

账号切换失败的边界：旧会话删除已经提交，不会为了通知失败恢复旧权限；新会话不下发，并尝试删除
未下发的新会话。仍保留客户端原 Cookie，因此重试时即使原记录已经删除，也会再次通知原 Token
的哈希，避免因删除成功/通知失败而漏掉原连接。清理未下发会话若也失败，记录不含 Token 的日志，
该记录按原过期时间失效并清理。数据库与协作通知不是跨服务原子事务，不承诺通知成功前瞬时失效。

相同会话对应的多个旧页面会一起收到权限失效关闭；同用户其他浏览器的独立会话不受影响。
正常退出继续使用原 `/api/v1/auth/logout`，包括现有多实例会话撤销通知。

## 4. 调用时机与生命周期

每次宿主打开、重新进入或刷新页面，JS 桥就绪后取当前 ID，调用此接口；成功后才运行页面路由鉴权、
文档权限查询、编辑器加载与 WebSocket 建连。同一次页面运行内的切文档、编辑、保存、导入导出
不重复调用。不要仅因为有 Cookie 就跳过入口初始化，否则宿主切换账号可能继续使用旧身份。

接入方应合并并发初始化请求；发生 401 时重新获取当前宿主身份，登录成功后重建需要重建的连接，
不要无限静默重试或丢弃尚未保存的编辑。账号切换不应继续沿用原用户的 Y.Doc/撤销栈。

本轮未绑定具体 JS 桥，也没有加入全局自动重试；前端 `hostLogin(userId)` 已封装相同请求并更新认证缓存。
后续真正接入客户端时仍应先从 JS 桥取得身份，再进行页面初始化。接入方原始请求示例：

```ts
const response = await fetch('/api/v1/auth/host-login', {
  method: 'POST',
  credentials: 'include',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ userId: currentHostUserId }),
})
if (!response.ok) throw new Error('宿主登录失败，请按接口错误信息处理')
const { user } = await response.json()
// 此处再初始化应用认证状态/路由/文档，不能仅发请求而不更新前端认证缓存。
```

页面随客户端关闭会结束连接，但不保证 Cookie 被删除或 MySQL 会话被撤销；WebView 清空 Cookie 后
再进入会产生新会话。无 Cookie 的并发首次请求、响应丢失等情况也可能产生未使用会话，不提供跨设备
“按用户 ID 全局单会话”。过期清理只删除期限已到的记录，不删除当前有效会话、不访问宿主状态。

清理任务每实例一个低频计时器，单批 SQL 使用已有过期时间索引、有限条数；不重叠，不在登录请求里
全表清理。失败日志后下个周期再执行，关闭 API 时先停止并等待在途批次，再关闭连接池。

## 5. 用户字段与迁移

用户要求将本地表与宿主字段统一：

| sys_user 字段 | 含义 | 对外映射 |
| --- | --- | --- |
| `user_name` | 稳定唯一用户 ID，CHAR(36)/ascii_bin，主键 | `userId` |
| `real_name` | 显示姓名，VARCHAR(120)，支持中文/英文 | `userName` |
| `status` | TINYINT UNSIGNED，默认 1；只有 1 允许认证 | 不对外暴露 |

新增 `0009_host_user_fields.sql`，先将原姓名 `user_name` 改为 `real_name`，再将原 ID `user_id`
改为 `user_name`，增加 `status`。使用一个 MySQL 8 ALTER 完成，已有用户 ID/姓名和全部关联值保留。
`password_hash` 保留给普通登录；宿主登录、会话及文档授权不读取密码字段。

随后按用户要求新增 `0010_rename_sys_user.sql`，将 `users` 表重命名为 `sys_user`；不改写已经执行
的 0009。用户字段及所有关联值保持不变，认证、成员、版本、初始化和测试统一读取 `sys_user`。
若目标表已存在，迁移直接失败，不覆盖、不合并现有表。

文档/会话/文件/分享/版本表的 `user_id`、`owner_id`、`created_by` 等列不重命名，也不新增外键。
已更新认证、成员/批量成员、短事务关联检查、版本作者、初始化与集成测试中的用户表 SQL；API 字段、
Awareness、批注与保护规则身份协议不变。停用用户无法普通/宿主登录，已有会话后续 HTTP 认证、
WebSocket 建连/重校验及文档授权也拒绝；成员关系、历史版本作者保留，不因停用删除内容。
直接改数据库 status 不会主动广播事件，既有 WebSocket 需要原有重校验/到期机制才能感知。

现有库：在维护窗口停止 API 和 Collaboration，再执行 `npm run db:migrate`，随后更新并启动两项服务。
本次已对本机 `.env` 指向的开发库执行迁移，不清库；未修改实际 `.env` 或重启用户现有服务。
旧代码不兼容新字段，不能只更新 API 而继续运行旧 Collaboration。

全新空库可使用 `deploy/kubernetes/mysql/weaveoffice-schema-v0010.sql`，它包含 0001～0010 的
准确迁移校验和；不要对已有库重跑全量 DDL，也不要直接对宿主已有用户表执行本地字段重命名迁移。
当前用户表名为 `sys_user`；若宿主字段类型/密码方案不同，仍需在真正部署接入时单独适配，不能直接将
本系统初始化脚本用于含有宿主业务表的数据库。

## 6. 验证

新增 `npm run verify:host-login`：真实 MySQL + 临时 HTTP/WebSocket，测试用户独立创建并清理；
验证三种模式、参数、字母/大小写 ID、真实姓名、停用、并发复用/固定有效期、混合登录、会话替换
事务回滚、多设备隔离、编辑广播/查看者保护/非成员拒绝、旧连接关闭、通知故障与重试、过期重建、
防会话固定、分批过期清理/计时器停止及退出。清理 SQL 使用连接内临时测试表，不清理真实用户会话。

同时回归普通 API、文档/权限、3000 人批量权限、MySQL/WebSocket 鉴权、真实对象存储 XLSX/DOCX
导入导出、版本作者、无外键事务边界，以及前后端类型检查和生产构建。具体客户端 JS 桥/WebView
持久 Cookie、宿主退出关页行为需要实际客户端联调，不以本地 HTTP 测试替代。

登录页增量测试：`npm run verify:browser:host-login`，真实 Chromium + Vue 页面 + 临时 API + 本地
MySQL，8 项通过：普通模式隐藏/密码校验、混合模式免密码/刷新/Cookie 及期限复用、工号校验与
未知/停用用户错误、重复点击阻断、宿主模式回车、账号切换旧会话失效、普通注册、配置失败时安全回退。
仅 HTTP 传输桥接到隔离 API，非伪造认证响应；临时用户自动清理，不重启现有四服务。
