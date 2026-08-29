# WeaveOffice 数据库结构与迁移

最后更新：2026-08-29

## 当前边界

Fastify API 和协作 WebSocket 服务均已连接 PostgreSQL，Drizzle 负责 Schema 和版本化迁移。
`documents.collaboration_key` 是路由中的公开文档标识，协作内容由
`yjs_document_snapshots` 和 `yjs_document_updates` 持久化。LevelDB 只保留为显式启用的单机
兼容模式，不会与 PostgreSQL 双写，也不会自动迁移历史 LevelDB 数据。

## 首批表

| 表 | 用途 |
| --- | --- |
| `users` | 用户基础信息和密码哈希；应用层必须把邮箱规范化后再写入 |
| `sessions` | 登录会话的令牌摘要、到期时间和最后访问时间；不保存原始令牌 |
| `documents` | 文档元数据、公开协作键、文档内序号、类型、所有者、回收站状态和模型版本 |
| `document_members` | 文档成员及 `owner`、`editor`、`viewer` 角色 |
| `document_shares` | 分享权限、有效期、令牌摘要及后续密码/取消分享扩展字段 |
| `yjs_document_snapshots` | Yjs 压缩快照、状态向量和文档内序号 |
| `yjs_document_updates` | 快照之后的 Yjs 二进制增量和文档内序号 |

`spreadsheet` 和未来的 `document`（Word/DOCX）共用 `documents`，但使用独立的编辑器适配器。
Yjs 内容使用 `BYTEA`，不会把整份工作簿 JSON 写入业务表。

密码使用 Node.js scrypt 和每个密码独立的随机盐。浏览器只持有 `HttpOnly` 会话 Cookie，数据库
只保存 SHA-256 令牌摘要。`sessions.user_id` 在用户删除时级联清理；到期会话不能通过 API 或
WebSocket 鉴权。

每次增量写入都在事务内原子增加 `documents.collaboration_sequence`，因此多个协作服务实例也不会
分配重复序号，同时更新文档的 `updated_at`。加载文档时读取最新快照以及该快照之后的有序增量；
压缩时锁定文档行、生成完整 Yjs 快照，并删除已覆盖的增量和旧快照。数据库中不存在对应
`collaboration_key` 时，WebSocket 升级返回 404，不会隐式创建空文档。协作进程启动时会先探测
数据库连接，不可连接时直接启动失败。

文档服务在一个事务中写入 `documents` 和所有者 `document_members`。新建表格使用同一个随机
UUID 作为主键和公开 `collaboration_key`，因此首页创建成功后可以直接进入对应协作房间；正式
登录态的新文档首次打开使用空白工作簿，种子文档 `demo` 继续使用预算示例。成员列表只返回
当前用户拥有成员关系的有效文档，重命名仅允许 `owner` 和 `editor`。软删除把状态改为
`trashed` 并记录 `trashed_at`，只有所有者能查看回收站、恢复或永久删除；永久删除依靠外键
级联清理成员、Yjs 快照和增量。

有效文档的所有成员都可以查看成员列表，只有 `owner` 可以按已注册邮箱添加成员、在 `editor`
和 `viewer` 之间调整角色以及移除非所有者。所有权转让在单个数据库事务中锁定文档行，同时更新
`documents.owner_id`、新所有者成员角色和原所有者成员角色；原所有者固定降为 `editor`，从而
保证文档始终只有一个所有者。成员变化不修改 Yjs 文档数据，也不需要数据库迁移。

分享链接使用 32 字节随机令牌，完整令牌只在创建时返回，数据库仅保存 SHA-256 摘要和末尾提示字符。
`role` 只允许 `editor`、`viewer`，`expires_at` 为空表示长期有效。`password_hash` 和
`revoked_at` 已作为可空字段预留；当前产品不开放访问密码和取消分享入口。分享访问不会写入
`document_members`，正式成员权限优先于分享权限。API 和 WebSocket 使用同一套分享有效性条件。

## 本地配置

连接字符串只放在 Git 忽略的 `.env`：

```text
DATABASE_URL=postgresql://postgres:<local-password>@127.0.0.1:5432/weave_office
DATABASE_POOL_MAX=10
COLLABORATION_PERSISTENCE=postgres
```

`.env.example` 只能保留密码占位符。

## 迁移流程

修改 `packages/database/src/schema.ts` 后执行：

```bash
npm run db:generate
```

必须先审查 `drizzle/` 中生成的 SQL，再执行：

```bash
npm run db:migrate
npm run db:seed:local
npm run verify:database
npm run verify:postgres-persistence
```

禁止在生产流程中使用 `drizzle-kit push` 绕过迁移历史。已有迁移只能追加，不能在部署后重写。
数据库验证使用事务插入用户、文档、成员、分享、快照和增量，验证结束后回滚，不留下测试业务数据。

`drizzle-kit` 只属于开发依赖，不能安装进生产运行镜像。当前完整依赖审计中的 4 个中危项来自
它的旧版 esbuild 工具链，迁移生成不会启动 esbuild 开发服务器；`npm audit --omit=dev` 的生产
依赖结果为 0。暂不强制覆盖其非兼容版本范围，后续随 Drizzle Kit 官方升级消除。
