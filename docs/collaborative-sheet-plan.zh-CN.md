# 协作电子表格计划——从零开始

## 1. 目标

从零创建一个协作式 Web 电子表格，其交互风格类似腾讯文档或飞书表格。

核心技术栈：

- Vue 3
- TypeScript
- Vite
- Univer 开源版（OSS）
- Yjs
- y-websocket 或兼容 Yjs 的 WebSocket Provider
- Node.js + TypeScript 协作服务器

所有核心依赖都必须开源，并适合私有化生产部署。

不得使用 Univer Pro。

---

## 2. 目标架构

前端：

```text
Vue 3
↓
Univer 开源版
↓
UniverYjsAdapter
↓
Y.Doc
↓
WebSocket Provider
```

后端：

```text
Node.js 协作服务器
↓
房间 / Y.Doc 生命周期
↓
未来接入 Redis 发布/订阅
↓
未来接入持久化
```

各层职责：

- Vue：应用界面和路由。
- Univer 开源版：电子表格界面、工作簿、工作表、单元格、公式和格式。
- UniverYjsAdapter：把本地 Univer 变更转换为 Yjs 更新，并将 Yjs 变更应用回 Univer。
- Yjs：维护 CRDT 协作状态。
- Awareness：维护在线用户、当前工作表和选区等临时状态。
- WebSocket：实时同步。
- 服务器：管理房间生命周期、鉴权钩子、持久化钩子，以及未来的水平扩展。

---

# 3. 开发阶段

## 第 0 步——初始化项目

本仓库开始时几乎为空。

直接在当前仓库中初始化前端。

必需技术栈：

- Vue 3
- TypeScript
- Vite

不得删除：

- `AGENTS.md`
- `docs/`

创建文件前：

1. 检查目录。
2. 确定当前最安全的 Vue/Vite 初始化方式。
3. 在当前目录中直接初始化前端。
4. 保持仓库简单。
5. 除非确有需要，否则不要添加 UI 框架。
6. 除非确有需要，否则不要添加 Pinia。
7. 此步骤不要添加后端框架。

初始化后：

- 安装依赖。
- 如果项目提供类型检查命令，则运行类型检查。
- 运行构建。
- 验证默认应用能够启动。

预期项目结构可以类似：

```text
project/
├── AGENTS.md
├── docs/
│   └── collaborative-sheet-plan.md
├── package.json
├── vite.config.ts
├── tsconfig.json
├── index.html
└── src/
    ├── main.ts
    ├── App.vue
    └── ...
```

如果当前 Vue 官方脚手架生成的结构不同，不要强行调整成上述结构。

---

## 第 1 步——安装并验证 Univer 开源版

基础 Vue 应用正常运行后：

1. 确定当前官方 Univer 电子表格所需的软件包。
2. 只使用开源的 Univer 软件包。
3. 不得安装 Univer Pro 软件包。
4. 如果某个软件包的许可证不明确，先核实许可证。
5. 先实现一个独立运行的电子表格页面。

创建类似下面的路由或页面：

`/collaborative-sheet/demo`

页面最初应当在没有 Yjs 的情况下正常工作。

独立电子表格至少应支持：

- 创建工作簿。
- 创建工作表。
- 编辑单元格。
- 公式。
- 基础格式设置。
- 行和列。

此时不要实现协作功能。

实现后：

- 运行类型检查。
- 运行构建。
- 手动验证页面。

---

## 第 2 步——建立功能模块结构

添加协作功能前，先清晰地组织功能代码。

建议结构：

```text
src/
└── features/
    └── collaborative-sheet/
        ├── components/
        ├── adapters/
        ├── collaboration/
        ├── composables/
        ├── types/
        └── utils/
```

如有必要，可根据生成项目的约定进行调整。

不要把全部逻辑都放进 `CollaborativeSheet.vue`。

---

## 第 3 步——在本地引入 Yjs

安装 Yjs。

此时不要连接 WebSocket。

创建本地协作数据模型。

建议的 Y.Doc 逻辑结构：

```text
Y.Doc
├── workbookMeta
├── sheets
└── sheetOrder
```

每个工作表：

```text
sheet
├── meta
├── cells
├── rows
├── columns
├── merges
└── config
```

单元格必须采用稀疏存储。

使用类似下面的键：

```text
0:0
0:1
10:5
```

不要分配巨大的二维矩阵。

可采用的类型：

```ts
interface CollaborativeCellData {
  value?: unknown
  formula?: string
  style?: Record<string, unknown>
}
```

实际字段必须与当前 Univer 开源版的数据结构一致。

不要自行设计不兼容的数据结构。

---

## 第 4 步——实现 UniverYjsAdapter

创建：

`UniverYjsAdapter`

这是关键抽象层。

职责：

```text
Univer
⇅
Yjs
```

Vue 组件不得在页面各处直接操作 Y.Map、Y.Array 或 Y.Doc。

本地更新流程：

```text
用户编辑单元格
↓
Univer 命令或变更
↓
UniverYjsAdapter
↓
Yjs 事务
↓
Y.Map
```

远端或本地 Yjs 更新流程：

```text
Yjs Observer
↓
UniverYjsAdapter
↓
Univer API 或命令
↓
电子表格界面
```

必须防止事件循环。

事务来源建议采用：

```ts
const LOCAL_ORIGIN = Symbol('univer-local')

ydoc.transact(() => {
  // 更新共享状态
}, LOCAL_ORIGIN)
```

如果当前 Univer API 提供更清晰的来源或 origin 机制，应优先采用。

第一批支持的操作：

1. 修改单元格值。
2. 修改公式。
3. 批量粘贴。
4. 批量删除。

不得在每次编辑时同步整个工作簿快照。

---

## 第 5 步——添加 WebSocket 协作

只有在本地 Univer ⇄ Yjs 同步正常后，才能执行此步骤。

添加：

- Yjs WebSocket Provider。
- Node.js + TypeScript 协作服务器。

如果合适，初期可以使用 `y-websocket`。

路由示例：

```text
/collaborative-sheet/:documentId
```

房间映射：

```text
sheet:{documentId}
```

示例：

```text
/collaborative-sheet/demo
→ sheet:demo

/collaborative-sheet/demo2
→ sheet:demo2
```

房间之间必须隔离。

测试要求：

- 两个具有相同 documentId 的标签页能够同步。
- 不同 documentId 之间不会同步。

---

## 第 6 步——Awareness 临时状态感知

添加 Yjs Awareness。

用户类型示例：

```ts
interface CollaborationUser {
  id: string
  name: string
  color: string
}
```

同步以下临时在线状态：

- 用户信息 `user`。
- 当前选中的工作表 `selectedSheetId`。
- 选区 `selection`。

后续同步：

- 光标 `cursor`。
- 正在编辑的单元格 `editingCell`。

Awareness 数据不得持久化。

界面显示：

- 在线用户。
- 连接状态。

可选显示：

- 用户 A 正在编辑 A1。
- 用户 B 正在选择 B2:D5。

---

## 第 7 步——可靠性

处理以下状态和场景：

- WebSocket 已连接。
- 已断开。
- 正在重连。
- 临时离线编辑。
- 重连后状态收敛。
- 页面销毁。
- 防止重复监听。
- 重复进入路由。
- 批量操作。

Vue 组件卸载时：

- 释放 Univer 监听器。
- 释放 Yjs Observer。
- 销毁 WebSocket Provider。
- 清理 Awareness 监听器。
- 销毁或解除功能资源。

不能因为页面被重复进入，就让同一项操作发送两次。

---

# 4. Yjs 数据规则

禁止：

```text
编辑单元格
→ 获取整个工作簿快照
→ JSON.stringify
→ 广播整个工作簿
```

必须采用：

- 细粒度更新。
- 稀疏数据。
- 使用 Yjs 事务处理批量操作。
- 依靠 CRDT 收敛。

大范围粘贴时：

```ts
ydoc.transact(() => {
  // 更新所有受影响的单元格
})
```

不要为每个单元格手动发送一条 WebSocket 消息。

---

# 5. 冲突处理要求

## 场景 A

A 编辑 A1。

B 编辑 B1。

两项修改都必须保留。

## 场景 B

A 和 B 同时编辑 A1。

所有客户端最终必须收敛到同一状态。

不得自行实现基于时间戳的最后写入者胜出（LWW）算法。

## 场景 C

A 离线后编辑 A1、A2、A3。

B 保持在线并编辑 B1、B2。

A 重连后，所有相互独立的修改都必须收敛并保留。

---

# 6. 撤销与重做

不要盲目地把 Univer 的本地撤销栈与 Yjs 结合。

需要分析：

- Univer 的撤销/重做机制。
- `Y.UndoManager`。
- 事务 origin。

目标：

一个用户执行撤销时，不应意外撤销另一个用户的操作。

如果推迟完整且正确的实现：

- 记录当前限制。
- 必要时禁用或约束存在问题的行为。
- 给出下一步实现方案。

绝不能隐藏数据不一致问题。

---

# 7. 后端设计

从简单方案开始。

建议未来采用的服务器目录：

```text
server/
├── src/
└── package.json
```

使用 Node.js + TypeScript。

第一版职责：

- WebSocket 连接。
- 文档房间。
- Y.Doc 生命周期。
- Awareness。
- 断开和重连。

为以下能力保留扩展点：

- JWT 鉴权。
- 权限检查。
- 持久化。
- Redis 发布/订阅。

不要让服务器与 Univer 耦合。

服务器只理解协作文档和更新。

---

# 8. 权限模型

预留：

```ts
type CollaborationPermission = 'owner' | 'editor' | 'viewer'
```

未来握手地址：

```text
wss://host/collaboration?documentId=123&token=xxx
```

服务器校验流程：

```text
令牌
↓
用户
↓
文档权限
↓
允许或拒绝
```

不能只通过禁用前端界面来限制 `viewer`（只读用户）。

投入生产前必须实现服务端权限校验。

---

# 9. 持久化

在协作 MVP 正常运行前，不要实现持久化。

先定义抽象：

```ts
interface CollaborationPersistence {
  load(documentId: string): Promise<unknown>
  save(documentId: string, update: Uint8Array): Promise<void>
}
```

未来的数据模型：

```text
内存中的 Y.Doc
↓
增量更新
↓
防抖或批量持久化
↓
数据库
```

后续添加：

- 快照。
- 增量更新。
- 压缩合并。

不得在每次按键时都写入 SQL。

---

# 10. 多实例与 Redis

生产环境可能运行多个协作服务 Pod。

不要假设一个文档始终位于同一个 Node 进程中。

预留：

```ts
interface CollaborationBus {
  publish(...): Promise<void>
  subscribe(...): Promise<() => void>
}
```

初期实现：

`InMemoryCollaborationBus`

未来实现：

`RedisCollaborationBus`

在基本的双浏览器协作测试通过前，不要添加 Redis。

---

# 11. 性能

设计目标：

- 10,000 个以上活跃单元格。
- 大范围粘贴。
- 20～50 名并发用户。
- 高频编辑。
- 临时离线模式。

避免：

- 深度监听整个工作簿。
- 每次编辑都序列化整个工作簿。
- 使用巨大的 Vue 响应式结构保存协作状态。
- 每个单元格使用不必要的嵌套 Y.Map。
- 每次按键都写一次数据库。

评估下面的数据结构：

```text
Y.Map<string, CellData>
```

是否比每个单元格单独使用一个 Y.Map 更合适。

优先选择开销低、增量更新清晰的方案。

---

# 12. 明确禁止事项

不得：

1. 使用 Univer Pro。
2. 使用商业协作 SDK。
3. 使用 Handsontable。
4. 以 Luckysheet 作为新项目的核心。
5. 每次变更都同步整个工作簿。
6. 用时间戳自行实现 CRDT。
7. 把全部 Yjs 代码放进 Vue 组件。
8. 深度监听整个工作簿。
9. 使用 `setInterval` 轮询整个工作簿。
10. 把 SQL 当作实时事件总线。
11. 在 MVP 协作正常运行前添加 Redis 或数据库。
12. 大范围使用 `as any` 来消除类型错误。
13. 为图方便而升级无关软件包。

---

# 13. 验证

每次完成有意义的修改后，运行项目现有的相应命令：

```text
typecheck
lint
build
test
```

协作 MVP 需要手动验证：

1. 标签页 A 打开 `/collaborative-sheet/demo`。
2. 标签页 B 打开 `/collaborative-sheet/demo`。
3. A 中的编辑会更新到 B。
4. B 中的编辑会更新到 A。
5. `/collaborative-sheet/demo2` 保持隔离。
6. 关闭并重新打开其中一个标签页后，状态能够收敛。
7. 临时断开一个客户端，在离线状态编辑后重新连接，并验证状态收敛。

---

# 14. Codex 工作方式

开始实现每个步骤前：

1. 说明接下来准备做什么。
2. 列出预计新增或修改的文件。
3. 简要说明关键设计决策。

然后开始实现。

实现后：

1. 运行验证命令。
2. 修复错误的根本原因。
3. 汇总发生变更的文件。
4. 说明当前已经正常工作的内容。
5. 说明任何已知限制。

如果某项信息可以从仓库中确定，就不要要求用户提供。

---

# 15. 当前指令

现在仅从**第 0 步**开始。

本仓库有意保持几乎为空的状态。

现在执行以下操作：

1. 检查当前目录。
2. 保留 `AGENTS.md` 和 `docs/collaborative-sheet-plan.md`。
3. 在当前仓库中初始化 Vue 3 + TypeScript + Vite 应用。
4. 使用干净、最小化的结构。
5. 此时不要安装 Univer 或 Yjs。
6. 运行项目的类型检查和构建命令。
7. 确认基础 Vue 应用可以正确构建。
8. 汇总创建的内容。

第 0 步成功后，先停止并汇报结果，再继续第 1 步。
