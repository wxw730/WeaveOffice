# WeaveOffice

开源实时协同办公套件，从多人在线表格开始。当前基于 Vue 3、TypeScript、Vite、
Univer OSS、Yjs 和 WebSocket 构建。

后续阶段、技术选型和数据存储边界见
[开发路线图与技术栈](docs/development-roadmap.md)。

当前已完成计划中的 Step 7：单元格值、公式、批量粘贴和批量删除通过
`UniverYjsAdapter` 写入稀疏 Yjs 数据模型，并由 Node.js 协作服务器按
`sheet:{documentId}` 隔离房间。Awareness 会同步临时用户、当前工作表和选区，页面会显示
连接状态、在线用户，并用每个用户的颜色标记远端选区。显式调整的行高和列宽通过独立的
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

## 本地启动

安装依赖：

```bash
npm install
```

终端一启动协作服务器。未配置数据目录时使用内存模式：

```bash
npm run dev:server
```

需要在本地磁盘持久化时指定 LevelDB 数据目录：

```bash
COLLABORATION_DATA_DIR=.data/collaboration npm run dev:server
```

终端二启动前端：

```bash
npm run dev
```

然后分别打开两个标签页：

```text
http://localhost:5173/collaborative-sheet/demo
```

相同 `documentId` 会同步；例如 `demo2` 会进入另一个隔离房间。协作服务器存活检查位于
`http://localhost:1234/health`，就绪检查位于 `http://localhost:1234/ready`。

## 配置

前端默认连接当前主机的 `ws://<host>:1234/collaboration`。部署时可复制
`.env.example` 并设置：

```text
VITE_COLLABORATION_WS_URL=wss://example.com/collaboration
COLLABORATION_DATA_DIR=.data/collaboration
COLLABORATION_COMPACT_AFTER_UPDATES=500
```

服务端支持 `HOST`、`PORT`、`COLLABORATION_DATA_DIR` 和
`COLLABORATION_COMPACT_AFTER_UPDATES` 环境变量，并预留了 `authorize` 鉴权钩子。配置数据目录
后，每个 Yjs 增量会立即按顺序写入 LevelDB；单个活跃房间默认累计 500 个更新后，将已有增量
合并为压缩快照，房间空闲回收或服务关闭前还会执行最终压缩。设置阈值为 `0` 可关闭活跃期间
的自动压缩，但不会关闭空闲和退出压缩。重新进入房间或重启服务后可以恢复，Awareness 在线
状态不会落盘。未配置数据目录时仍为纯内存模式。

Vite 会读取 `.env` 中的前端变量；服务端变量需在启动进程时传入，示例见上方持久化启动命令。
持久化目录显式配置为空、指向文件或文件系统根目录，或者压缩阈值不是非负整数时，服务会
拒绝启动。

`/health` 始终用于判断 Node.js 进程是否存活，并返回连接数、房间数和持久化状态；一旦发生
文档加载、增量写入、压缩或关闭失败，持久化状态会变为 `degraded`，`/ready` 会返回 HTTP
503。加载失败的文档不会退化为空文档继续写入，从而避免覆盖原数据。当前尚未加入
PostgreSQL、Valkey/Redis 或业务数据库。

## 验证

```bash
npm run typecheck
npm run typecheck:server
npm run inventory:univer:verify
npm run verify:model
npm run verify:lifecycle
npm run verify:collaboration
npm run verify:persistence
npm run verify:worksheet
npm run verify:browser
npm run build
```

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
下一步  持久化失败 / 损坏数据保护 / 配置完善
后续    PostgreSQL 持久化与后端产品化
```
