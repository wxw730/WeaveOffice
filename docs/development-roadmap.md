# WeaveOffice 开发路线图与技术栈

最后更新：2026-08-31

本文档记录当前已经确定的产品方向、技术选型、实施顺序和阶段验收标准。开始新的开发阶段前，
应先阅读本文件和 `docs/collaborative-sheet-plan.md`，并在阶段完成后更新进度。

## 1. 产品方向

WeaveOffice 是开源实时协同办公套件，当前先完成协作电子表格，后续扩展文档管理、上传、
分享、权限、统计和 Word/DOCX 在线编辑。

目标：

- 单文档 20 人流畅协作，目标支持 50 人在线。
- 表格与 Word 共用账号、权限、分享、存储、统计和任务系统。
- 只使用 Univer OSS，不使用 Univer Pro 或商业协同 SDK。
- Yjs 是协同数据源，Univer 负责编辑界面和本地计算。

## 2. 已确定的技术栈

### 2.1 前端与协同

| 领域 | 选型 | 用途 |
| --- | --- | --- |
| 前端 | Vue 3、TypeScript、Vite | 产品界面与构建 |
| 表格 | Univer OSS | 表格编辑、样式和公式计算 |
| 协同 | Yjs | CRDT、离线编辑和并发合并 |
| 实时通信 | WebSocket、`ws`、`y-websocket` | 房间内增量同步 |
| 浏览器测试 | Playwright | 双客户端真实协同回归 |

### 2.2 后端产品化

| 领域 | 选型 | 用途 |
| --- | --- | --- |
| 语言 | TypeScript | API、协作服务和 Worker 共用类型 |
| 运行时 | Node.js 24 LTS | HTTP、WebSocket 和后台任务 |
| HTTP API | Fastify 5 | 账号、文档、分享、上传和统计 API |
| API Schema | TypeBox、JSON Schema、OpenAPI | 请求校验、类型推导和接口文档 |
| 数据访问 | Drizzle ORM、`pg`、Drizzle Kit | PostgreSQL 查询与迁移 |
| 主数据库 | PostgreSQL 18 | 业务数据、Yjs 增量和快照 |
| 对象存储 | MinIO（本地）、S3 兼容服务（生产） | XLSX、DOCX、图片、附件和归档 |
| 分布式中间件 | Valkey 或 Redis | 跨实例广播、缓存、限流和会话 |
| 后台任务 | BullMQ | 导入导出、快照压缩和统计聚合 |
| 日志与监控 | Pino、Prometheus、OpenTelemetry | 日志、指标和链路追踪 |
| 部署 | Docker Compose，后期 Kubernetes | 单机和集群部署 |

主线后端继续使用 Node.js + TypeScript。Yjs 属于 JavaScript/TypeScript 生态，WebSocket 是
I/O 密集型工作；XLSX/DOCX 转换等 CPU 密集任务放入独立 Worker，不阻塞协作连接。

## 3. 数据存储边界

### PostgreSQL

保存用户、会话、文档元数据、成员权限、分享链接、审计日志、统计数据，以及生产环境的
Yjs 二进制增量和快照。Yjs 数据使用 `BYTEA`，不能在每次按键时写入完整工作簿 JSON。

计划中的核心表：

- `users`
- `sessions`
- `documents`
- `document_members`
- `document_shares`
- `yjs_document_snapshots`
- `yjs_document_updates`
- `uploaded_files`
- `audit_logs`
- `document_daily_stats`

### LevelDB

只作为显式启用的单机兼容模式。生产和默认本地开发使用 PostgreSQL；两者通过
`CollaborationPersistence` 接口隔离，无需修改 Vue、Univer、Yjs 数据模型或协同适配器。

### 对象存储

保存用户上传的 XLSX/DOCX、图片、附件、导出文件、大型归档快照和备份。PostgreSQL 只保存
对象键、大小、摘要、内容类型和归属关系。

### Valkey / Redis

只保存可重建的临时数据和分布式消息，不是文档最终数据源。Awareness 在线状态也不持久化。

## 4. 总体架构

```text
Vue / Univer / Yjs
├── REST API ──────> Fastify API ──────> PostgreSQL
│                         └────────────> S3 / MinIO
└── WebSocket ─────> Collaboration Server
                          ├────────────> Yjs 增量与快照
                          └────────────> Valkey / Redis 跨实例广播

BullMQ Worker
├── XLSX / DOCX 导入导出
├── 快照压缩
└── 统计聚合
```

当前采用单仓库 npm workspaces，三个运行应用和共享能力已经物理拆分：

```text
apps/web                    Vue / Univer / Yjs 客户端
apps/api                    Fastify 业务 API
apps/collaboration          Yjs WebSocket 协作服务
packages/auth               账号、会话和文档鉴权
packages/database           PostgreSQL / Drizzle
packages/documents          文档及成员领域服务
packages/sharing            分享令牌、角色、有效期和分享领域服务
packages/collaboration-core 协作持久化与房间生命周期
packages/shared             跨端稳定协议与工具
```

三个应用可以独立启动和部署，但继续共用一个 Git 仓库和根级锁文件。前端不能依赖后端包，API
不能依赖协作应用；跨应用代码只能通过 `packages/` 复用。后续 Worker 作为第四个应用加入。

## 5. 开发路线图

### 阶段 A：本地协作 MVP（已完成）

- 单元格、公式、样式、数字格式同步。
- 稳定行列 ID 和并发插入、删除。
- 合并、隐藏、尺寸、冻结和工作表生命周期。
- 协同安全撤销重做、断线重连、离线合并。
- 双浏览器自动化测试和循环写入检测。

### 阶段 B：文档持久化（已完成）

1. 定义 `CollaborationPersistence` 接口。✓
2. 实现 LevelDB 本地适配器。✓
3. 接入房间初始化、增量写入、回收和服务关闭生命周期。✓
4. 实现服务重启后的文档恢复。✓
5. 增加房间隔离和 Awareness 不持久化测试。✓
6. 增加空文档和存储失败测试。✓
7. 增加数据目录配置校验、损坏数据保护、持久化健康状态和就绪检查。✓
8. 实现可配置的快照阈值、顺序增量写入和活跃房间压缩。✓

验收标准：所有客户端退出或 Node.js 重启后文档仍可恢复；Awareness 不落盘；原有协同和
双浏览器回归全部通过。

### 阶段 C：后端产品化

0. 将前端、API、协作服务拆分为 npm workspaces，并提取共享包。✓
1. 引入 Fastify，拆分 REST API 和 WebSocket 协作服务入口。✓
2. 配置 PostgreSQL 18 本机开发环境和独立 `weave_office` 数据库。✓
3. 引入 `pg`、Drizzle Schema、数据库连接和迁移。✓
4. 实现 PostgreSQL `CollaborationPersistence` 适配器并替换生产环境 LevelDB。✓
5. 实现用户、会话和服务端 WebSocket 鉴权。✓
6. 实现文档 CRUD、列表和回收站。✓
   - 成员文档列表、新建空白表格、所有者/编辑者重命名。✓
   - 所有者软删除、回收站、恢复和永久删除。✓
   - 产品不提供文档复制功能。
7. 实现所有者、编辑者、查看者权限。✓
   - 成员列表、按已注册邮箱添加成员、角色修改和移除。✓
   - 事务化所有权转让，原所有者降为编辑者。✓
   - 查看者前端只读和 WebSocket 协议级写入拦截。✓
8. 实现分享链接。◐
   - 所有者创建和查看分享链接、只读/可编辑角色、有效期、登录用户访问。✓
   - 分享权限贯通 REST API 与 WebSocket，分享访问者不成为正式成员。✓
   - 访问密码和取消分享按当前产品范围暂缓；数据字段与授权条件已预留。
9. 实现 XLSX 上传、导入和导出。✓
   - `.xlsx` 上传、服务端解析和新建在线协作表格。✓
   - 值、公式、基础样式、数字格式、边框、合并、隐藏、冻结、行高和列宽导入。✓
   - 文档、所有者成员关系和首个 Yjs 更新同事务持久化。✓
   - 从 PostgreSQL Yjs 内容导出 XLSX，并保留与首版导入对齐的核心格式。✓
   - 浮动图片导入导出待对象存储与 Worker 阶段实现。
10. 优化大文档存储体积与首次同步性能。
    - 建立单元格记录数、Yjs 更新/快照大小、首次同步耗时和浏览器初始化耗时基线；只读文档
      体积诊断命令和指标回归测试已完成，浏览器端分阶段耗时埋点待补充。
    - 定义空单元格规范化规则，不持久化没有值、公式、样式、批注、图片或其他有效属性的记录；
      保守规则、前端写入拦截和 XLSX 初始编码拦截已完成。✓
    - 避免对整片空白区域逐格保存重复样式；新建和新导入文档使用内容寻址的共享样式字典，
      单元格只保存样式引用，动态编辑、远端回放和刷新恢复已完成。✓
    - 在写入适配器中拦截空记录和无变化单元格，避免新文档继续产生无效记录。✓
    - 按当前产品决策不迁移旧 Yjs 文档；开发与生产数据可清空后重新创建，避免在线迁移影响编辑。
    - 为 WebSocket/Yjs 初始同步启用可配置的 `permessage-deflate`，默认阈值为 1024 字节；关闭
      上下文复用以限制内存，健康检查暴露实际配置，不支持压缩的客户端自动回退。✓
    - 对比压缩前后的公网传输量、同步耗时、服务器 CPU 和内存占用，避免以过高 CPU 换取带宽。
    - 增加大范围粘贴、批量样式、两万单元格、刷新恢复和双客户端协同回归测试。
11. 实现访问、编辑和活跃用户统计及审计日志。

大文档性能阶段验收标准：

- 逻辑空单元格不产生持久化记录，重复样式不再逐格保存完整副本。
- 新建和新导入文档直接使用样式字典；旧测试数据清空后重新创建，不执行在线格式迁移。
- 支持压缩的客户端与服务器协商 WebSocket 压缩，不支持压缩时仍能正常协作。
- “测试表格1、测试表格2”在当前公网环境下可以稳定完成首次同步，不再依赖放宽超时掩盖问题。
- 建立压缩前后数据体积、加载耗时和服务器资源消耗的可重复基准。

### 阶段 D：生产部署与水平扩展

1. 使用 Valkey/Redis 进行多实例 Yjs 更新广播。
2. 使用 MinIO/S3 保存上传文件和附件。
3. 使用 BullMQ 处理导入导出、快照压缩和统计任务。
4. 增加限流、备份、恢复、监控、告警和压测。
5. 完成单文档 20 人流畅、50 人在线目标验收。

### 阶段 E：Word/DOCX 在线协作

1. 抽象 `spreadsheet` 和 `document` 文档类型。
2. 建立独立富文本 Yjs 适配器。
3. 实现段落、样式、列表、表格、图片协同。
4. 实现 DOCX 上传、解析、在线编辑和导出。
5. 复用账号、权限、分享、统计、对象存储和 Worker。
6. 建立双浏览器 Word 协作回归测试。

## 6. 当前开发焦点

阶段 B，以及阶段 C 的鉴权、文档生命周期、成员权限、首版分享和 XLSX 核心导入导出已经完成。
Fastify API、PostgreSQL 持久化、Cookie 会话、成员管理、分享链接角色与有效期，以及成员/分享
viewer 的 WebSocket 协议级只读已经落地。首页可上传 `.xlsx` 并创建持久化协作文档；表格页面
可以从 PostgreSQL 中的 Yjs 内容下载 XLSX。导入和导出转换器均为独立包，后续可以不改变 API
契约地迁移到 Worker。按照当前产品范围，分享密码和取消分享暂缓。大文档空单元格写入治理与
新文档共享样式字典和 WebSocket/Yjs 初始同步压缩已经完成，旧测试数据不做迁移。下一步先在
公网部署环境记录压缩前后的传输量、同步耗时与服务资源基线，并完成大文档浏览器回归；随后实现
访问、编辑、活跃用户统计及审计日志。图片等高级表格 I/O 能力留到对象存储与 Worker 阶段。
