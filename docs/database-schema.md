# WeaveOffice 数据库结构与迁移

最后更新：2026-09-12

## 当前边界

Express API 和协作 WebSocket 服务均连接 MySQL 8。运行时使用 `mysql2/promise`、参数化原生
SQL 和 InnoDB 事务；项目内轻量迁移器负责按版本执行 SQL 文件，不依赖 ORM 或数据库代码生成器。
`documents.collaboration_key` 是路由中的公开文档标识，协作内容由
`yjs_document_snapshots` 和 `yjs_document_updates` 持久化。LevelDB 只保留为显式启用的单机
兼容模式，不会与 MySQL 双写，也不会自动迁移历史数据。

## 首批表

| 表 | 用途 |
| --- | --- |
| `database_migrations` | 已执行迁移版本、SHA-256 校验值和执行时间 |
| `users` | 用户基础信息和密码哈希；应用层必须把邮箱规范化后再写入 |
| `sessions` | 登录会话的令牌摘要、到期时间和最后访问时间；不保存原始令牌 |
| `documents` | 文档元数据、公开协作键、文档内序号、协作代际、类型、所有者、回收站状态和模型版本 |
| `document_members` | 文档成员及 `owner`、`editor`、`viewer` 角色 |
| `document_shares` | 分享权限、有效期、令牌摘要及后续密码/取消分享扩展字段 |
| `document_versions` | 用户手动版本的文档归属、对象文件、创建者和软删除时间，不保存版本正文 |
| `uploaded_files` | 对象存储文件的归属、对象键、摘要、大小、用途和生命周期 |
| `yjs_document_snapshots` | Yjs 压缩快照、状态向量和文档内序号 |
| `yjs_document_updates` | 快照之后的 Yjs 二进制增量和文档内序号 |

`spreadsheet` 和 `document`（Word/DOCX）共用 `documents`，但使用独立的编辑器适配器。Yjs
二进制内容使用 `LONGBLOB`，不会把整份工作簿 JSON 写入业务表。UUID 由 Node.js 应用层生成，
以 `CHAR(36)` 和 `ascii_bin` 保存；业务文本统一使用 `utf8mb4_0900_ai_ci`。

时间字段使用 `DATETIME(3)`，应用和连接统一按 UTC 读写。密码使用 Node.js scrypt 和每个密码独立
的随机盐。浏览器只持有 `HttpOnly` 会话 Cookie，数据库只保存 SHA-256 令牌摘要。

每次增量写入都会在 InnoDB 事务中通过 `SELECT ... FOR UPDATE` 锁定文档行，再原子增加
`documents.collaboration_sequence`，避免并发写入分配重复序号，同时更新文档的 `updated_at`。
加载文档时在 Repeatable Read 事务中读取最新快照以及快照后的有序增量；压缩时锁定文档行、
生成完整 Yjs 快照，并删除已覆盖的增量和旧快照。数据库中不存在对应 `collaboration_key` 时，
WebSocket 升级返回 404，不会隐式创建空文档。

用户切换历史版本时，在同一事务中清空当前文档的系统快照与增量、写入目标完整快照，并增加
`documents.collaboration_generation`。WebSocket 连接携带该代际，防止恢复前残留页面把旧内容
重新合并回来。用户手动保存的版本正文不写入 MySQL，完整 Yjs 二进制位于对象存储，MySQL
`document_versions.file_id` 关联 `uploaded_files` 元数据。

文档创建、所有者成员关系和可选的首个 Yjs 更新在同一个事务中写入。成员管理、所有权转让、
回收站和分享链接的领域规则保持不变，并依靠 InnoDB 外键完成级联清理。

## 本地配置

先创建数据库和最小权限账号：

```sql
CREATE DATABASE weave_office
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER 'weaveoffice'@'127.0.0.1' IDENTIFIED BY 'replace-with-password';
GRANT ALL PRIVILEGES ON weave_office.* TO 'weaveoffice'@'127.0.0.1';
```

连接字符串只放在 Git 忽略的 `.env`：

```text
DATABASE_URL=mysql://weaveoffice:<local-password>@127.0.0.1:3306/weave_office
DATABASE_POOL_MAX=10
COLLABORATION_PERSISTENCE=mysql
```

## 迁移流程

迁移文件保存在 `packages/database/migrations/mysql/`。变更表结构时只允许追加新的、按数字排序的
`.sql` 文件，并使用 `-- statement-breakpoint` 分隔语句；已经在环境中执行的迁移不得修改。

```bash
npm run db:check
npm run db:migrate
npm run db:seed:local
npm run verify:database
npm run verify:mysql-persistence
```

迁移器使用 MySQL `GET_LOCK()` 防止多个发布任务同时迁移，并把文件 SHA-256 写入
`database_migrations`。MySQL DDL 会隐式提交，因此数据库迁移应作为部署前的单独任务运行，不能
依赖业务进程启动时自动修改表结构。每条迁移语句应设计为可安全重试，并在生产执行前完成备份和
SQL 审查。
