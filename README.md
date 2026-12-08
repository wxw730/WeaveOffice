# WeaveOffice

开源实时协同办公套件，从多人在线表格开始。当前基于 Vue 3、TypeScript、Vite、
Univer OSS、Yjs 和 WebSocket 构建。

后续阶段、技术选型和数据存储边界见
[开发路线图与技术栈](docs/development-roadmap.md)。
腾讯云首版单机上线步骤见
[生产部署文档](docs/production-deployment.md)。
API 错误格式、中文提示和前端兜底规则见
[错误码与用户提示约定](docs/api-error-conventions.md)。

当前已完成本地协作、完整结构同步、协同安全撤销重做、断线恢复、MySQL 8 文档持久化和
账号会话鉴权：单元格值、公式、批量粘贴和批量删除通过
`UniverYjsAdapter` 写入稀疏 Yjs 数据模型，并由 Node.js 协作服务器按
`sheet:{documentId}` 隔离房间。Awareness 会同步每个浏览器窗口的临时用户、当前工作表和选区；
页面按登录用户 `userId` 去重显示在线人数，同一账号的多个窗口仍保留独立连接和远端选区。
显式调整的行高和列宽通过独立的
`UniverYjsDimensionAdapter` 同步，隐藏和取消隐藏行列通过稳定 ID 同步，不会为这些变化传输
整个工作簿快照。冻结区域同样使用稳定行列 ID 作为边界，插入或删除行列后会重新计算 Univer
所需的坐标。公式表达式参与协作，
计算值、结果类型和错误值由各客户端本地派生，避免多个客户端互相覆盖计算结果。新增、
删除、重命名和调整工作表标签顺序也会同步；工作表和单元格中的本地样式 ID 会在进入
Yjs 前展开，确保复制内容的数字格式可跨浏览器恢复。撤销和重做由当前浏览器自己的
`Y.UndoManager` 历史处理，不会回滚其他在线用户的操作。客户端断线期间的修改保留在
本地 `Y.Doc` 中，重连后通过 Yjs 状态向量只交换缺失更新；离线修改与其他客户端的在线
修改会自动合并，在线用户状态也会在重连后立即重新发布。页面初始化、路由切换、刷新和
退出由独立生命周期服务管理：初始化失败或被取消时会清理半成品资源，退出时按 Univer、
Awareness、WebSocket/Y.Doc 的顺序释放，而且重复清理是安全的。

## 仓库结构

项目使用单仓库 npm workspaces，运行时拆成四个独立应用：

```text
apps/
├── web/                    Vue 3、Univer 和 Yjs 客户端
├── api/                    Express 业务 API
├── collaboration/          Yjs WebSocket 协作服务
└── conversion/             XLS/XLSX/DOCX 独立转换服务（内部 3001）
packages/
├── auth/                   账号、Cookie 会话和文档鉴权
├── database/               MySQL 8、原生 SQL 和版本化迁移
├── documents/              文档、成员和权限领域服务
├── sharing/                分享令牌、角色、有效期和授权扩展
├── collaboration-core/     Yjs 持久化和房间生命周期
├── spreadsheet-import/     XLS/XLSX 转换和初始 Yjs 更新编码
├── spreadsheet-export/     Yjs 解码和 XLSX 文件生成
├── document-import/        DOCX 转换和初始 Yjs 更新编码
├── document-export/        DOCX 文件生成
├── office-conversion/      二进制转换协议、客户端、配置和资源预算
└── shared/                 前后端共享的稳定协议
```

四个应用共用根目录 `package-lock.json`，但源代码、启动入口和测试已经分离。详细依赖边界见
[仓库架构说明](docs/repository-architecture.md)。

## 本地启动

安装依赖：

```bash
npm install
```

开发环境要求 Node.js 20 或更高版本、npm 10 或更高版本；生产目标仍采用路线图中的
Node.js 24 LTS。

项目直接使用本机 MySQL 8，不依赖 Docker。首次配置时，需要创建 `weave_office` 数据库，
并在被 Git 忽略的 `.env` 中配置 `DATABASE_URL`。`.env.example` 只包含密码占位符，不要提交
本机密码。确认服务已启动、执行数据库迁移并创建本地 `demo` 文档：

```sql
CREATE DATABASE weave_office
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER 'weaveoffice'@'127.0.0.1' IDENTIFIED BY 'replace-with-password';
GRANT ALL PRIVILEGES ON weave_office.* TO 'weaveoffice'@'127.0.0.1';
```

```bash
npm run db:check
npm run db:migrate
npm run db:seed:local
```

本地种子账号工号是 `local`，用户名是 `Local Developer`，默认开发密码是 `weaveoffice-local`；可以在被忽略的
`.env` 中用 `LOCAL_DEVELOPMENT_PASSWORD` 覆盖，然后重新执行 `npm run db:seed:local`。

终端一启动 Express API：

```bash
npm run dev:api
```

终端二启动协作服务器。项目 `.env` 默认配置为 MySQL 持久化和会话鉴权：

```bash
npm run dev:collaboration
```

原来的 `npm run dev:server` 继续作为兼容别名保留。

如需显式运行旧的单机 LevelDB 模式，可覆盖启动配置：

```bash
COLLABORATION_PERSISTENCE=leveldb COLLABORATION_DATA_DIR=.data/collaboration npm run dev:collaboration
```

验证数据库与 MySQL 协作持久化：

```bash
npm run verify:database
npm run verify:mysql-persistence
```

API 默认监听 `http://localhost:3000`，提供 `/health`、`/ready` 和 `/api/v1/status`。
MySQL 正常时 `/ready` 返回 `database: connected`；未配置或不可用时返回 HTTP 503。注册、
登录、退出和当前用户接口位于 `/api/v1/auth/*`；`GET/POST /api/v1/documents` 提供成员文档列表
和新建，`PATCH /api/v1/documents/:documentId` 提供所有者、编辑者重命名。所有者还可以通过
`DELETE /api/v1/documents/:documentId` 移入回收站，通过 `POST .../restore` 恢复，通过
`DELETE .../permanent` 永久删除。会话使用 `HttpOnly`、`SameSite=Lax` Cookie。
有效文档成员可通过 `GET /api/v1/documents/:documentId/members` 查看成员；所有者可通过对应的
`POST`、`PATCH`、`DELETE` 成员接口添加、修改和移除成员，并通过
`POST /api/v1/documents/:documentId/transfer-ownership` 转让所有权。当前添加成员要求对方已经
注册，当前通过唯一工号 `userId` 添加成员。

文档所有者可以创建只读或可编辑的分享链接，并设置 7 天、30 天或长期有效。访问者需要登录，
但不会被自动加入 `document_members`；分享令牌会同时参与文档访问 API 和 WebSocket 握手鉴权。
完整令牌只在创建时显示，数据库只保存摘要。当前版本不提供分享密码和取消分享入口，对应的
`password_hash`、`revoked_at` 字段和失效查询条件已经预留。

首页“导入 Excel”支持上传不超过 20 MB 的 `.xls` 或 `.xlsx` 文件并创建新的协作表格。XLSX 导入工作表、值、公式、基础
样式、数字格式、边框、合并区域、隐藏状态、冻结区域、行高和列宽；文档元数据、所有者成员关系
和首个 Yjs 更新会在 MySQL 同一个事务中保存。支持的 Excel 浮动图片和 Word 图片直接写入对象
存储，纯样式空白格保留。上传接口为 `POST /api/v1/imports/xlsx?fileName=...`，请求体使用 XLSX
原始二进制。XLS/XLSX/DOCX 转换在独立服务的有限并发子进程中执行，超限整份拒绝、不裁剪样式。
详情页导出前先通过原协作连接冻结当前快照并等待其 MySQL 增量保存确认，再鉴权、转换、下载；
不会因保存尚未完成而回退导出旧内容。XLSX 公式保存表达式，Excel 打开时重新计算。

旧版 XLS 使用 `POST /api/v1/imports/xls?fileName=...`，请求体为原始二进制，
`Content-Type: application/vnd.ms-excel`。支持 BIFF5/BIFF8 工作簿，先在转换服务内规范化为
XLSX，再复用现有导入和协同链路；图片、图表及复杂样式等不保证保留，导入后会显示兼容性提示，
导出仍为 XLSX。详见[旧版 XLS 导入说明](docs/office-conversion-service.md)。

终端三启动转换服务（必需用于导入/导出，不影响普通编辑）：

```bash
npm run dev:conversion
```

开发默认内部 token 与 `.env.example` 一致；自定义后需为 API 和转换服务配置相同值。
转换服务不自动加载含数据库凭据的根 `.env`。详见[转换配置、部署与保存确认](docs/office-conversion-service.md)。

终端四启动前端：

```bash
npm run dev:web
```

浏览器打开登录页；登录后首页会显示数据库中的文档列表，可以新建空白表格、重命名并打开：

```text
http://localhost:5173/login
http://localhost:5173/
http://localhost:5173/collaborative-sheet/demo
```

相同 `documentId` 会同步。MySQL 模式要求有效会话和 `document_members` 成员关系；非成员
返回 403，数据库中不存在的文档不会由任意 URL 自动创建。`owner`、`editor` 可以写入，`viewer`
的 Yjs 写入会在 WebSocket 协议层被丢弃，前端同时显示只读状态。本地种子会创建 `demo` 并把
本地账号设为 owner。协作服务器存活检查位于
`http://localhost:1234/health`，就绪检查位于 `http://localhost:1234/ready`。

## 配置

前端默认通过当前页面同源的 `/collaboration` 建立 WebSocket；Vite 开发服务器会把该路径代理到
`localhost:1234`。部署时可复制 `.env.example` 并设置：

```text
VITE_COLLABORATION_PROXY_TARGET=ws://localhost:1234
COLLABORATION_PERSISTENCE=mysql
COLLABORATION_COMPACT_AFTER_UPDATES=500
COLLABORATION_WEBSOCKET_COMPRESSION_ENABLED=true
COLLABORATION_WEBSOCKET_COMPRESSION_THRESHOLD_BYTES=1024
DATABASE_URL=mysql://user:password@host:3306/weave_office
OBJECT_STORAGE_ENABLED=true
OBJECT_STORAGE_ENDPOINT=http://127.0.0.1:9000
OBJECT_STORAGE_BUCKET=weaveoffice
LOCAL_DEVELOPMENT_PASSWORD=replace-with-local-development-password
```

服务端支持 `HOST`、`PORT`、`COLLABORATION_PERSISTENCE`、`COLLABORATION_DATA_DIR` 和
`COLLABORATION_COMPACT_AFTER_UPDATES` 环境变量，并预留了 `authorize` 鉴权钩子。
`COLLABORATION_PERSISTENCE` 可设为 `mysql`、`leveldb` 或 `memory`。MySQL 模式必须同时启用
MinIO/S3 对象存储：Yjs 增量按房间有序保存，已排队的小增量可合并成一条数据库记录，
每次保存按文档内原子序号写入 `yjs_document_updates`；单个活跃房间默认
累计保存 500 个原始更新后，完整快照正文写入对象存储，`yjs_document_snapshots` 只保存对象键、大小、
SHA-256、ETag 和序号。房间空闲回收或服务关闭前还会执行最终压缩。设置阈值为
`0` 可关闭活跃期间的自动压缩，但不会关闭空闲和退出压缩。重新进入房间或重启服务后可以
恢复，Awareness 在线状态不会落库。LevelDB 模式必须同时配置 `COLLABORATION_DATA_DIR`；
`memory` 模式不持久化。

协同快照请求默认 30 秒取消；保存积压达到条数、字节数或等待时间保护线时暂停整个房间，
保留连接并提示手动恢复。批量、积压和超时配置及验收边界见
[编辑与保存队列优化](docs/editor-queue-optimization.md)，配置示例附有中文注释。

WebSocket `permessage-deflate` 默认开启，只压缩不小于 1024 字节的消息。可以通过
`COLLABORATION_WEBSOCKET_COMPRESSION_ENABLED=false` 关闭，或使用
`COLLABORATION_WEBSOCKET_COMPRESSION_THRESHOLD_BYTES` 调整非负整数阈值。服务端要求双方不
复用压缩上下文，以限制多连接时的内存占用；浏览器会在握手时自动协商，不支持压缩的客户端
继续使用原始 Yjs WebSocket 协议。`/health` 的 `websocketCompression` 字段会返回实际配置。

Vite 会读取 `.env` 中的前端变量，并在开发模式把 `/api` 代理到 `localhost:3000`、把
`/collaboration` 代理到 `localhost:1234`；
`dev:collaboration`、`dev:api` 和数据库脚本也会显式加载 `.env`。
持久化模式无效、LevelDB 未配置数据目录、目录指向文件或文件系统根目录，持久化压缩阈值或
WebSocket 压缩阈值不是非负整数，或者 WebSocket 压缩开关不是 `true`/`false` 时，服务会拒绝
启动。

`/health` 始终用于判断 Node.js 进程是否存活，并返回连接数、房间数和持久化状态；一旦发生
文档加载、增量写入、压缩或关闭失败，持久化状态会变为 `degraded`，`/ready` 会返回 HTTP
503。加载失败的文档不会退化为空文档继续写入，从而避免覆盖原数据。

生产部署必须让网页、API 和 WebSocket 使用同一个站点域名，并通过反向代理分别路由 `/api` 和
`/collaboration`，这样浏览器才会自动把 `HttpOnly` 会话 Cookie 用于 WebSocket 握手。生产环境
Cookie 会自动增加 `Secure`；服务端只保存会话令牌的 SHA-256 摘要，密码使用带随机盐的 scrypt。

项目已经提供 Web、API、Collaboration、Conversion 四个单副本镜像目标及 Docker Compose 基线。完整构建、
配置、迁移、启动、验收和升级步骤见[镜像容器化部署](docs/container-deployment.md)。
K8s 支持默认两个协同实例的固定房间分片；同一文档固定命中一个实例，扩缩容需停机，见
[固定分片部署与扩容](docs/collaboration-fixed-shards.md)。Compose 仍保留单副本基线。

本地开发直接连接安装在主机上的 MySQL 8，默认地址是 `127.0.0.1:3306`，项目数据库为
`weave_office`。Express API 通过 `mysql2` 和原生参数化 SQL 连接数据库，用户、文档、成员、
Yjs 快照元数据和增量表已经纳入版本化迁移。协作 WebSocket 已由 MySQL 持久化适配器接管；
文档元数据来自 `documents`，协作内容从对象存储中的最新快照和 MySQL 中其后的有序增量恢复。
LevelDB 仅保留为显式选择的
单机兼容模式，不会自动迁移到 MySQL。详细结构见
[数据库结构与迁移](docs/database-schema.md)。

## 验证

```bash
npm run typecheck
npm run typecheck:server
npm run verify:api
npm run verify:authentication
npm run verify:database
npm run verify:documents
npm run verify:imports
npm run verify:conversion
npm run verify:shares
npm run verify:mysql-persistence
npm run inventory:univer:verify
npm run verify:model
npm run verify:spreadsheet-import
npm run verify:spreadsheet-export
npm run verify:lifecycle
npm run verify:collaboration
npm run verify:persistence
npm run verify:worksheet
npm run verify:browser
npm run verify:browser:auth
npm run build
```

`verify:api` 使用 Express 临时回环服务验证运行配置、数据库正常/故障/未配置三种就绪状态、
依赖清理、版本化路由、请求 Schema 和 404。`verify:database` 会验证真实 MySQL 8 连接、迁移、
无外键结构、枚举和 Yjs `LONGBLOB` 读写；测试数据在事务内回滚。
`verify:no-foreign-keys` 验证关联校验、永久删除的原子清理/回滚、并发写入及上传失败补偿。
全新初始化、清库与一致性边界见 [取消 MySQL 外键](docs/mysql-no-foreign-keys.md)。
`verify:mysql-persistence` 会验证两个独立适配器并发写入的原子序号、快照压缩、不存在文档
的 HTTP 404、真实 WebSocket 写入，以及服务重启后从 MySQL 恢复；测试业务数据会清理。
`verify:authentication` 使用真实 MySQL 和临时 WebSocket 服务验证工号注册、重复工号校验、scrypt
登录、会话、成员权限、未登录/非成员 403，以及 viewer 写入无法进入服务端 Y.Doc。
`verify:documents` 使用真实 MySQL 验证文档事务新建、UUID 协作键、有效与回收站列表、
重命名权限、所有者删除恢复、永久级联删除、REST API 和输入校验，测试完成后清理临时数据。
`verify:shares` 使用真实 MySQL 验证所有者创建和查看分享链接、令牌摘要、只读/编辑角色、
正式成员权限优先、有效期失效、REST 解析和分享感知的文档授权。
`verify:spreadsheet-import` 会生成真实 XLSX，验证值、公式、样式、合并、行列尺寸、冻结区域和
当前 Yjs Schema 的兼容性；`verify:imports` 使用真实 MySQL 验证鉴权、文件校验，以及文档、
所有者成员关系和首个 Yjs 更新的原子持久化，并验证导入后从数据库导出 XLSX 的往返链路。
`verify:spreadsheet-export` 会验证当前 Yjs Schema 解码、Excel 工作表名称兼容、值、公式、样式、
合并、隐藏、冻结及行列尺寸导出。
`verify:browser:auth` 会启动完整产品栈，验证登录跳转、Cookie、同账号多窗口、数据库文档列表、
新建、重命名、成员添加与角色修改、查看者只读、成员移除、分享链接只读/编辑访问、回收站完整
生命周期、WebSocket 连接、退出和会话失效。
`verify:collaboration` 会临时启动随机端口服务和两个真实 WebSocket 客户端，验证同房间同步、
跨房间隔离、主动断线、离线与在线并发修改、重连收敛、Awareness 离开与返回，以及收敛后
不再产生循环写入；同时验证页面退出后重新进入同一房间能够恢复服务器中的文档状态。
`verify:persistence` 会使用临时 LevelDB 数据目录启动两轮协作服务，验证空闲房间回收恢复、
服务重启恢复、文档隔离，以及 Awareness 不落盘；测试结束后会删除临时数据。
`verify:model` 会验证稳定行列 ID、完整单元格样式和数字格式、公式字段归一化、行列可见性、
冻结配置迁移与结构变化、合并区域迁移、工作表标签操作、用户隔离撤销重做和并发收敛。
`verify:lifecycle` 会验证正常初始化、初始化失败清理、重复退出，以及在 WebSocket 或 Univer
初始化途中退出时不会遗留会话。
`verify:worksheet` 会锁定远端新增工作表的执行策略，确保接收端创建标签但不切换当前工作表。
`verify:browser` 使用 Playwright 启动前端、协作服务器和两个隔离的 Chrome 上下文，验证
双向单元格同步、Canvas 鼠标选格与真实键盘编辑、两端公式计算、`#VALUE!` 错误值稳定收敛
和恢复、离线并发行列插入删除及公式引用收敛、远端新增工作表不抢焦点，以及合并、尺寸、
隐藏和冻结在结构变化及刷新后的恢复；工作表删除、重命名、排序及两端独立焦点也有完整
生命周期回归。过期的远端选区会在绘制前按当前工作表边界裁剪，
不会阻断刷新初始化；真实鼠标缩放列宽也会验证固定行高不会被自动重算。压力场景还会
执行双端批量写入、公式高频更新、单端离线期间的双端编辑和同格冲突，重连后连续采样
Yjs 状态向量，确认数据收敛且不再循环写入，并验证刷新后的恢复。失败时
截图、错误上下文和 trace 位于 `test-results/`，HTML 报告
位于 `playwright-report/`。本地运行使用系统 Chrome；CI 环境应先执行
`npx playwright install chromium`。
`inventory:univer:verify` 会检查当前 Univer 公开命令和事件是否与
[协同能力矩阵](docs/univer-collaboration-capability-matrix.md)一致。

## 开发顺序

```text
Step 0  Vue3 + TypeScript + Vite                  ✓
Step 1  Univer OSS 单机表格                       ✓
Step 2  Feature 架构                              ✓
Step 3  本地 Yjs 数据模型                         ✓
Step 4  UniverYjsAdapter                         ✓
Step 5  WebSocket 房间协作                        ✓
Step 6  Awareness / 在线用户 / 连接状态           ✓
Step 7  断线重连 / 生命周期 / 批量操作强化         ✓
扩展    行列结构 / 合并区域 / 工作表标签协作        ✓
清单    Univer 命令 / 事件协同能力矩阵              ✓
扩展    隐藏 / 取消隐藏行列协同                     ✓
回归    单元格样式 / 数字格式 / 边框 / 颜色          ✓
扩展    冻结 / 取消冻结行列协同                     ✓
扩展    Y.UndoManager 协同安全撤销 / 重做             ✓
回归    断线、离线修改和重新合并                     ✓
扩展    初始化、刷新、退出房间的完整生命周期          ✓
回归    双客户端 Univer 浏览器自动化协同测试（基础）   ✓
回归    键盘真实输入 / 公式错误值稳定收敛             ✓
回归    Canvas 鼠标交互 / 行列离线结构并发             ✓
回归    合并 / 冻结 / 隐藏 / 尺寸结构浏览器回归        ✓
回归    工作表删除 / 重命名 / 排序浏览器回归           ✓
回归    持续批量写入 / 并发编辑 / 循环写入检测         ✓
扩展    LevelDB 持久化 / 房间回收 / 服务重启恢复       ✓
强化    持久化失败 / 损坏数据保护 / 配置完善            ✓
后端    Express / MySQL 8 / 原生 SQL 基础设施           ✓
后端    MySQL 协作增量 / 快照持久化                     ✓
后端    用户、Cookie 会话与 WebSocket 成员鉴权          ✓
后端    文档列表 / 新建空白表格 / 重命名                 ✓
后端    文档软删除 / 回收站 / 恢复 / 永久删除            ✓
后端    文档成员 / 角色修改 / 移除 / 所有权转让           ✓
后端    分享链接 / 只读与编辑权限 / 有效期 / WebSocket 鉴权 ✓
暂缓    分享访问密码 / 取消分享（扩展字段已预留）
后端    XLSX 上传 / 导入 / 首个 Yjs 更新原子持久化  ✓
后端    MySQL Yjs 内容 / XLSX 导出下载               ✓
下一步  访问、编辑、活跃用户统计及审计日志
```
