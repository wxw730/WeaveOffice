# WeaveOffice 数据库结构与迁移

最后更新：2026-10-20

## 当前边界

Express API 和协作 WebSocket 服务均连接 MySQL 8。运行时使用 `mysql2/promise`、参数化原生
SQL 和 InnoDB 事务；项目内轻量迁移器负责按版本执行 SQL 文件，不依赖 ORM 或数据库代码生成器。
`documents.collaboration_key` 是路由中的公开文档标识。协作增量由 `yjs_document_updates`
持久化，自动压缩快照正文位于 MinIO/S3，`yjs_document_snapshots` 只保存对象元数据。LevelDB
只保留为显式启用的单机
兼容模式，不会与 MySQL 双写，也不会自动迁移历史数据。

## 首批表

| 表 | 用途 |
| --- | --- |
| `database_migrations` | 已执行迁移版本、SHA-256 校验值和执行时间 |
| `sys_user` | 唯一用户 ID `user_name`、姓名 `real_name`、状态 `status`（1 正常）和普通登录密码哈希；不保存邮箱 |
| `sessions` | 登录会话的令牌摘要、到期时间和最后访问时间；不保存原始令牌 |
| `documents` | 文档元数据、公开协作键、文档内序号、协作代际、类型、所有者、回收站状态和模型版本 |
| `document_members` | 文档成员及 `owner`、`editor`、`viewer` 角色 |
| `document_shares` | 分享权限、有效期、令牌摘要及后续密码/取消分享扩展字段 |
| `document_versions` | 用户手动版本的文档归属、对象文件、创建者和软删除时间，不保存版本正文 |
| `uploaded_files` | 对象存储文件的归属、对象键、摘要、大小、用途和生命周期 |
| `yjs_document_snapshots` | 自动快照的对象键、大小、SHA-256、ETag 和文档内修订号 `revision_no`；不保存正文 |
| `yjs_document_updates` | 快照之后的 Yjs 二进制增量和文档内修订号 `revision_no` |

`spreadsheet` 和 `document`（Word/DOCX）共用 `documents`，但使用独立的编辑器适配器。Yjs
增量使用 `LONGBLOB`，完整自动快照二进制和状态向量均不进入 MySQL。需要状态向量时从恢复后的
`Y.Doc` 即时计算。文档、会话、文件等技术主键由 Node.js 应用层生成 UUID，以 `CHAR(36)` 和
`ascii_bin` 保存。用户表直接以 `user_name` 作为稳定用户 ID 主键，最长 36 个 ASCII 字符；
所有用户关联字段均保存该工号。当前最终结构不使用 MySQL 外键，关联校验和清理由应用事务负责。
业务文本统一使用 `utf8mb4_0900_ai_ci`。

账号 API 和前端用户对象只使用 `userId` 和 `userName`；登录、成员添加、在线人数、
表格保护指定人员、批注作者和版本创建者均使用同一工号身份。本次变更不提供旧邮箱
账号迁移，已有环境必须清空业务数据并从头执行迁移文件。

时间字段使用 `DATETIME(3)`，应用和连接统一按 UTC 读写。密码使用 Node.js scrypt 和每个密码独立
的随机盐。浏览器只持有 `HttpOnly` 会话 Cookie，数据库只保存 SHA-256 令牌摘要。

每次增量写入都会在 InnoDB 事务中通过 `SELECT ... FOR UPDATE` 锁定文档行，再原子增加
`documents.collaboration_sequence`，避免并发写入分配重复序号，同时更新文档的 `updated_at`。
加载文档时在 Repeatable Read 事务中读取最新快照元数据、从对象存储校验并读取正文，再读取快照
后的有序增量；压缩时锁定文档行、把完整 Yjs 快照写入对象存储、提交新元数据，并删除已覆盖的
增量和旧快照元数据。数据库中不存在对应 `collaboration_key` 时，
WebSocket 升级返回 404，不会隐式创建空文档。

用户切换历史版本时，先把目标完整快照写入对象存储，再在同一 MySQL 事务中清空当前文档的旧
系统快照元数据与增量、写入新快照元数据，并增加
`documents.collaboration_generation`。WebSocket 连接携带该代际，防止恢复前残留页面把旧内容
重新合并回来。用户手动保存的版本正文不写入 MySQL，完整 Yjs 二进制位于对象存储，MySQL
`document_versions.file_id` 关联 `uploaded_files` 元数据。

文档创建、所有者成员关系和可选的首个 Yjs 更新在同一个事务中写入。成员管理、所有权转让、
回收站和分享链接的领域规则保持不变。永久删除在文档行锁保护下，在同一事务中显式删除成员、
分享、版本、Yjs 增量和快照元数据，并将文件的 `document_id` 置空后删除文档，替代原外键联动。
详情、并发边界及部署验收见 [取消 MySQL 外键](mysql-no-foreign-keys.md)。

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

应用级迁移入口是 `scripts/migrate-database.ts`。迁移器使用 MySQL `GET_LOCK()` 防止多个发布
任务同时迁移，并把文件 SHA-256 写入
`database_migrations`。MySQL DDL 会隐式提交，因此数据库迁移应作为部署前的单独任务运行，不能
依赖业务进程启动时自动修改表结构。每条迁移语句应设计为可安全重试，并在生产执行前完成备份和
SQL 审查。

`0007` 只把 `yjs_document_snapshots.sequence` 和 `yjs_document_updates.sequence` 重命名为
`revision_no`；`documents.collaboration_sequence` 作为文档级修订号分配器保持不变。

`0008_remove_foreign_keys.sql` 移除全部 13 个外键，保留主键、唯一约束、索引和字段；历史 0001～0007
保持原校验值。全新空库可以直接执行 `deploy/kubernetes/mysql/weaveoffice-schema-v0010.sql`，
避免经过带外键的中间建表结构。旧 v0007/v0008/v0009 完整 SQL 保留历史参考。

`0009_host_user_fields.sql` 将原用户姓名列改为 `real_name`、原用户 ID 列改为 `user_name`，新增
默认值为 1 的 `status`。已有用户 ID、姓名及文档关联保留，不清库；其余表关联字段名称不变。
API/前端仍使用 `userId`（ID）、`userName`（姓名）。宿主登录模式及边界见[宿主登录](host-login.md)。

`0010_rename_sys_user.sql` 将 `users` 重命名为 `sys_user`，保留全部数据和关联值；当前代码统一
使用 `sys_user`，不兼容未执行该迁移的旧表名。若已有同名表，迁移失败而不是覆盖。

`0004`/`0005` 是受控的数据迁移：先暂存对象元数据列，逐份上传旧 `snapshot`、核对大小与
SHA-256，再删除 MySQL 二进制列。该首次迁移必须在 API 和协作服务停止写入后执行；失败时可直接
重跑。运行 MySQL 持久化模式时对象存储是必需依赖，不能再设置为关闭。
