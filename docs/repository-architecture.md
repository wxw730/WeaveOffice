# WeaveOffice 仓库架构

最后更新：2026-10-05

## 目标

项目采用单仓库 npm workspaces。前端、业务 API、实时协作和文件转换服务拥有独立源码目录与运行入口，
共享业务能力通过 `packages/` 复用，不复制鉴权、权限或数据库实现。

## 应用

| 目录 | 进程 | 职责 | 默认端口 |
| --- | --- | --- | --- |
| `apps/web` | Vite 开发服务；生产为静态文件 | Vue、Univer、Yjs 客户端和产品界面 | 5173 |
| `apps/api` | Node.js / Express | 登录、文档、成员、后续分享上传统计 | 3000 |
| `apps/collaboration` | Node.js / WebSocket | Y.Doc 房间、Awareness、实时同步和持久化 | 1234 |
| `apps/conversion` | Node.js / HTTP + 每任务子进程 | 文件预算预检、XLSX/DOCX 转换、初始 Yjs 编码 | 3001（内部） |

MySQL 8 和 S3 是 API/协作服务的外部依赖。转换服务不挂数据库或对象存储密钥，通过 API 的
短期签名回调读取文档图片；浏览器不直接访问转换接口。

## 共享包

| 目录 | 责任 |
| --- | --- |
| `packages/auth` | 密码、会话、用户和文档授权 |
| `packages/database` | MySQL 8 连接、原生 SQL 迁移和轻量迁移器 |
| `packages/documents` | 文档、回收站、成员角色和所有权转让 |
| `packages/sharing` | 分享令牌、角色、有效期和 MySQL 分享领域服务 |
| `packages/collaboration-core` | 持久化接口、LevelDB/MySQL 适配器和房间生命周期 |
| `packages/spreadsheet-import` | XLSX 解析、Univer 工作簿转换和初始 Yjs 更新编码 |
| `packages/spreadsheet-export` | 当前 Yjs Schema 解码、Univer 工作簿恢复和 XLSX 生成 |
| `packages/document-import` | DOCX 校验与 OOXML 解析、Word 数据构建和初始 Yjs 更新编码 |
| `packages/document-export` | Yjs 解码、DOCX 文件生成 |
| `packages/office-conversion` | 内部二进制协议、HTTP 客户端、配置与 ZIP/XML 资源预算 |
| `packages/shared` | 房间名称等必须在浏览器和服务端一致的稳定协议 |

## 依赖规则

```text
apps/web ───────────────> packages/shared
apps/api ───────────────> auth + database + documents + sharing + files + office-conversion
apps/collaboration ─────> auth + database + collaboration-core + shared
apps/conversion ────────> office-conversion + spreadsheet/document-import/export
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
npm run dev:conversion

npm run typecheck
npm run typecheck:server
npm run build
```

根目录保留统一的 `package-lock.json`、数据库迁移、端到端测试和开发文档。生产 API 通过 HTTP
调用第四个转换服务，不把转换放在 API 或协作事件循环。测试显式注入本地转换器不构成生产降级。
首版无持久化任务队列；后续如增加异步任务中心，另行评估，不预先引入 BullMQ/Redis。
职责、保存确认与部署边界见[独立转换服务](office-conversion-service.md)。
