# WeaveOffice 仓库架构

最后更新：2026-08-29

## 目标

项目采用单仓库 npm workspaces。前端、业务 API 和实时协作服务拥有独立源码目录与运行入口，
共享业务能力通过 `packages/` 复用，不复制鉴权、权限或数据库实现。

## 应用

| 目录 | 进程 | 职责 | 默认端口 |
| --- | --- | --- | --- |
| `apps/web` | Vite 开发服务；生产为静态文件 | Vue、Univer、Yjs 客户端和产品界面 | 5173 |
| `apps/api` | Node.js / Fastify | 登录、文档、成员、后续分享上传统计 | 3000 |
| `apps/collaboration` | Node.js / WebSocket | Y.Doc 房间、Awareness、实时同步和持久化 | 1234 |

本地 PostgreSQL 默认使用 5432，它是三个应用依赖的基础设施，不属于应用源码目录。

## 共享包

| 目录 | 责任 |
| --- | --- |
| `packages/auth` | 密码、会话、用户和文档授权 |
| `packages/database` | PostgreSQL 连接、Drizzle Schema 和迁移 |
| `packages/documents` | 文档、回收站、成员角色和所有权转让 |
| `packages/sharing` | 分享令牌、角色、有效期和 PostgreSQL 分享领域服务 |
| `packages/collaboration-core` | 持久化接口、LevelDB/PostgreSQL 适配器和房间生命周期 |
| `packages/spreadsheet-import` | XLSX 解析、Univer 工作簿转换和初始 Yjs 更新编码 |
| `packages/spreadsheet-export` | 当前 Yjs Schema 解码、Univer 工作簿恢复和 XLSX 生成 |
| `packages/document-import` | DOCX 校验与 OOXML 解析、Word 数据构建和初始 Yjs 更新编码 |
| `packages/shared` | 房间名称等必须在浏览器和服务端一致的稳定协议 |

## 依赖规则

```text
apps/web ───────────────> packages/shared
apps/api ───────────────> auth + database + documents + sharing + spreadsheet/document-import/export
apps/collaboration ─────> auth + database + collaboration-core + shared
documents ──────────────> auth + database
auth ───────────────────> database + sharing（分享令牌授权）
sharing ────────────────> database
collaboration-core ─────> database + shared
spreadsheet-import ─────> shared + Univer 类型 + Yjs
document-import ─────────> shared + Univer 类型 + Yjs
spreadsheet-export ─────> collaboration-core + shared + Univer 类型 + Yjs
```

- 前端不得导入 `auth`、`database`、`documents` 等服务端包。
- API 不得导入协作应用内部实现。
- 协作服务不理解 Univer 数据结构，只处理 Yjs、连接、权限和持久化。
- 应用之间不得通过相对路径互相读取源码；共享实现必须进入 `packages/`。
- 跨服务的业务错误码和接口类型增多后，新增 `packages/contracts`，不在两端复制类型。

## 常用命令

```bash
npm run dev:web
npm run dev:api
npm run dev:collaboration

npm run typecheck
npm run typecheck:server
npm run build
```

根目录保留统一的 `package-lock.json`、数据库迁移、端到端测试和开发文档。以后新增 XLSX/DOCX
转换或统计任务时，在 `apps/worker` 增加第四个独立进程，不把 CPU 密集任务放入协作服务。
