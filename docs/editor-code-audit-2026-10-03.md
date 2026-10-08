# 表格、文档核心链路代码走查报告

日期：2026-10-03。代码基线：`1271556`，Univer OSS `1.0.3`。

本次只检查和验证，**未修改业务源码、依赖、配置、DDL 或已有数据**。新增内容只有本报告；没有提交、推送或部署。

## 1. 结论与范围

当前没有发现项目再次使用 `new URL` 解析 `weaveoffice-file://` 图片引用的情况。稳定图片引用已经统一由共享正则解析器处理；本次纯内存回显、还原验证通过。但这不等于所有浏览器、所有异常路径都已获得保证。

需要优先讨论的实际问题是：

- 单元格查看权限没有进入 XLSX 导出链路，正常导出会带出被隐藏的内容。
- 一次协同增量写入失败后没有补写机制；后续更新还可能依赖该增量，数据库恢复后房间也无法自动恢复正常释放。
- 成员权限只在 WebSocket 建连时检查，撤销或降级权限后，已有连接仍可继续协同。
- Excel 1904 日期系统在导入、编辑器模型、导出之间没有贯通，日期往返会偏移。
- Word 列表元数据的写入、读取长度限制不一致，合法的小 DOCX 也可能在模型回显时丢失编号定义。
- 长文档输入、大范围单元格操作、导入解压及快照压缩存在明确的性能风险。

走查覆盖 `apps/web`、`apps/api`、`apps/collaboration` 和相关 `packages`：编辑器创建/销毁、权限、Yjs 模型及适配器、WebSocket、持久化、图片、版本、XLSX/DOCX 转换。对业务源码进行了全局模式检索和近似依赖可达性分析，对核心链路逐段检查；**不是宣称逐行审完每一个文件**。

本次 TS/Vue 源文件可达性扫描共 172 个文件，另检查了相关补丁脚本、构建配置和 Nginx 配置。登录、首页列表业务不是重点，涉及编辑授权和运行环境时才追踪到这些入口。

### 结论分级

| 标记 | 含义 |
| --- | --- |
| 隔离复现 | 使用当前源码、内存数据或临时 localhost 服务，实际观察到结果；没有访问现有数据库/S3 |
| 代码确认 | 明确存在该控制流或复杂度，未模拟完整生产环境 |
| 待实测风险 | 触发条件依赖浏览器、规模或外部故障；不把它写成已经发生的线上故障 |
| 有意边界 | 用户明确不做或暂缓的能力，不当作缺陷要求补齐 |

优先级：P1 为权限、可靠性或服务资源边界；P2 为功能正确性、生命周期和明显性能风险；P3 为维护与较低优先级优化。优先级不代表已执行修复。

## 2. 本次实际运行的验证

以下 14 组既有检查均通过：

| 命令 | 结果/覆盖 |
| --- | --- |
| `npm run typecheck` | 前端类型检查通过 |
| `npm run typecheck:server` | 服务端类型检查通过 |
| `node --import tsx apps/web/test/verify-collaborative-model.ts` | 表格值、样式、公式、结构、权限及并发模型通过；另有 4 次 Yjs 提前读取警告，见第 6 节 |
| `node --import tsx apps/web/test/verify-collaborative-document-model.ts` | Word 正文、表格、图片、页眉页脚、水平线模型通过 |
| `node --import tsx apps/web/test/verify-spreadsheet-import.ts` | XLSX 常规样式、硬换行、富文本、图片、尺寸等通过 |
| `node --import tsx apps/web/test/verify-spreadsheet-export.ts` | XLSX 往返及单元格图片转浮动图片专项通过 |
| `node --import tsx packages/document-import/test/verify-document-import.ts` | DOCX 文字样式、标题、大纲、列表、表格、图片等通过 |
| `node --import tsx packages/document-export/test/verify-document-export.ts` | DOCX 常规转换及往返通过 |
| `node --import tsx apps/web/test/verify-collaborative-lifecycle.ts` | 主表格生命周期、初始化取消及失败清理通过 |
| `node --import tsx apps/web/test/verify-dimension-moves.ts` | 行列移动、离线插入、导出、撤销与并发收敛通过 |
| `node --import tsx apps/web/test/verify-spreadsheet-readonly-copy.ts` | 可复制的只读权限策略通过 |
| `node --import tsx apps/web/test/verify-spreadsheet-permission-selection.ts` | 编辑/查看选人及版本预览权限策略通过 |
| `node --import tsx apps/web/test/verify-worksheet-adapter.ts` | 远端插表不抢激活、值回放不触发本地编辑检查等策略通过 |
| `npm run verify:univer-installation` | 38 个 OSS 包版本一致，补丁入口一致；327 个命令类导出和 85 个 Facade 事件清单通过，图标 ref 补丁通过 |

额外验证及具体输出记录在下方对应问题中，包含图片引用往返、404 上传降级、受限单元格导出、瞬时持久化失败、旧连接权限撤销、维度监听器回收、Word 模型耗时、1904 日期往返和 DOCX 列表长度。

边界说明：

- 没有重新执行完整 Playwright UI 验收、所有样例语料、真实 MySQL/S3 集成或多人压力测试。
- 没有在 Windows Chrome 125、WPS/Office GUI、Safari 或真实手机上运行本次检查。
- 没有重新构建或导出镜像。安装补丁验证通过不代替最终镜像验收。
- 临时 WebSocket 诊断只监听 `127.0.0.1` 随机端口，使用内存房间，结束后关闭。
- 临时 XLSX/DOCX 均在内存创建和解析，没有向 `excel-demo`、`word-demo` 或现有数据写入内容。

因此，现有测试通过不能覆盖下面新发现的反例，也不能用于声明“核心功能所有场景无问题”。

## 3. 浏览器兼容专项

### 3.1 图片地址：当前写法合理，应保留

主要位置：

- `packages/shared/src/document-file-source.ts:1`：完整匹配 `weaveoffice-file://UUID/image.ext`，规范化文件 ID 和扩展名。
- `apps/web/src/features/documents/document-image-model.ts:23`：持久化图片走 UUID 来源类型；`:55` 把稳定引用回显成同源 API 地址。
- `apps/web/src/features/documents/document-image-service.ts:198`：先识别文件引用，再判断 BASE64 等来源类型，避免私有协议直接进入图片元素。
- DOCX/XLSX 图片导出同样使用共享解析器，没有另写浏览器 URL 拆分逻辑。

本次验证：大写 UUID 的合法双斜杠引用能够解析成小写文件 ID，回显为 `/api/v1/documents/.../files/...`，再还原为原稳定引用。保存在 Yjs 中的引用不含部署域名或分享 token。

目前仍存在的 `new URL` 不应全部删除：

| 位置 | 用途 | 判断 |
| --- | --- | --- |
| `document-image-model.ts:94` | 对比已回显的标准 HTTP/相对 API 地址，恢复已有稳定引用 | 不承担私有图片协议解析；与历史问题不同 |
| `apps/web/src/lib/runtime-config.ts:75` | 验证标准 `ws://`/`wss://` 配置 | 合理 |
| `spreadsheet-initialization-performance.ts:85` | 读取 HTTP 性能资源的文件名 | 非业务解析，异常有兜底 |
| `DocumentSharesDialog.vue:93` | 用当前 HTTP origin 生成分享链接 | 合理 |
| `apps/web/vite.config.ts`、数据库迁移文件 | Node 构建时定位 `file:` 资源 | 不在浏览器运行 |
| 数据库/S3 配置及协作服务请求解析 | Node 解析标准连接/HTTP 地址 | 未发现把私有图片引用送入这些解析器 |

还原逻辑依赖“已有持久化图片引用”。对于跨文档复制、第三方粘贴产生的新 HTTP 图片地址，不能据此保证自动建立新文档内的文件归属；这是后续专项测试点，不是本次已复现的 CORS 根因。

### 3.2 HTTP 环境与现代 API

- 前端 UUID 已统一到 `apps/web/src/lib/random-uuid.ts`：用 `crypto.getRandomValues` 生成 UUID v4，没有再次依赖 HTTP 页面不可用的 `crypto.randomUUID()`。服务端仍有 Node UUID 调用，不能误当成前端兼容缺陷。
- 项目使用 `structuredClone`、`.at()`、`replaceAll`、BigInt、AbortController 等现代能力。没有找到自行使用 `URL.parse`、`URL.canParse`、`toSorted`、`toSpliced` 或 `Promise.withResolvers` 的情况。不能因为存在现代 API 就认定 Chrome 125 必然不支持。
- `structuredClone` 的输入应继续保持普通可序列化数据；直接传 Vue Proxy/DOM/服务实例会失败。本次没确认到这样的核心调用反例。
- 原生剪贴板的限制仍与页面是否为安全上下文有关，不是单纯“Windows 不兼容”：Univer 当前安装源码已有复制的 legacy 兜底，主动 `read()` 则仍可能不支持。分享链接复制失败时项目会选中文本，不会自动完成复制。应在内网 HTTP 下分别验收快捷键、右键菜单、主动读取剪贴板和图片粘贴，不能只测其中一种。
- Vite 未显式记录项目最低浏览器目标；构建降级语法也不等于补齐浏览器 API。建议以后把 Chrome 125/目标移动浏览器纳入发布验收矩阵，而不是到内网后再推断。

依据：[MDN getRandomValues](https://developer.mozilla.org/en-US/docs/Web/API/Crypto/getRandomValues)、[MDN Crypto](https://developer.mozilla.org/en-US/docs/Web/API/Crypto)、[MDN Clipboard API](https://developer.mozilla.org/en-US/docs/Web/API/Clipboard_API)、[MDN structuredClone](https://developer.mozilla.org/en-US/docs/Web/API/Window/structuredClone)。

## 4. 主要发现

| 编号 | 优先级 | 发现 | 证据状态 |
| --- | --- | --- | --- |
| AUD-01 | P1 | XLSX 导出绕过单元格查看权限 | 导出函数隔离复现，HTTP/UI 调用路径代码确认 |
| AUD-02 | P1 | 持久化漏写不可自动恢复，后续 Yjs 更新可能无法落成有效状态 | 隔离复现 |
| AUD-03 | P1 | 撤销/降级权限不影响已经建立的协同连接 | 本机 WebSocket 隔离复现，成员接口代码确认 |
| AUD-04 | P2 | 1904 日期系统没有贯通 | XLSX 导入导出隔离复现 |
| AUD-05 | P2 | Word 列表 JSON 超限后静默丢失 | 真实 DOCX 导入 + 模型回显隔离复现 |
| AUD-06 | P2 | Word 每次输入反复扫描/重建整篇模型 | 代码确认 + 模型微基准 |
| AUD-07 | P2 | 表格维度缓存过度失效，删表监听器不回收 | 代码确认 + 监听器隔离复现 |
| AUD-08 | P2 | 大范围操作先生成密集单元格数组 | 代码确认，极端规模待压力测试 |
| AUD-09 | P1 | 导入缺少解压总预算及转换并发隔离 | 代码确认，未执行资源耗尽测试 |
| AUD-10 | P2 | MySQL 事务持锁期间读写 S3，增量队列无背压 | 代码确认，慢 S3/大房间待压力测试 |
| AUD-11 | P2 | 导出没有等待房间增量持久化完成 | 代码确认，具体时间窗待端到端故障注入 |
| AUD-12 | P2 | 任意图片上传 404 都降级成 BASE64 成功 | 隔离复现 |
| AUD-13 | P2 | 长时间编辑的图片缓存缺少按删除/失败回收 | 代码确认，内存与失败重试影响待实测 |
| AUD-14 | P2 | 版本预览没有取消异步初始化的保护 | 代码路径确认，快速关闭 UI 待实测 |
| AUD-15 | P3 | 单条条件格式修改触发本地全部删除重建 | 代码确认，很多规则时待性能测试 |
| AUD-16 | P2 | 保存版本的锁和异常捕获晚于获取快照 | 代码路径确认，快速保存及提交失败待实测 |

### AUD-01：XLSX 导出没有应用单元格查看权限

位置：`apps/api/src/routes/export-routes.ts:218`、`packages/spreadsheet-export/src/collaborative-workbook-decoder.ts`、`apps/web/src/views/CollaborativeSheetDemoView.vue:124`。

API 只验证整份文档访问权，传入导出器的附加能力只有图片读取；没有传用户身份、单元格规则或裁剪结果。导出按钮也没有限制为仅所有者可用。

反例：A1 保存 `CONFIDENTIAL_AUDIT_VALUE`，规则为仅 owner 可查看；导出后重新用 ExcelJS 读取 A1，仍是该值，且 warnings 为空。这个验证针对导出函数；HTTP 路由继续使用同一未裁剪链路，但本次没有真实登录后点击下载。

影响：查看者通过正常导出操作拿到 UI 中不允许看到的内容，不需要修改客户端或构造恶意 Yjs 更新。

建议方向：先确认导出权限产品规则，然后在服务端统一执行查看权限判断，选择拒绝不具备完整查看权的导出，或生成经过裁剪的副本。裁剪要处理公式、富文本、批注、图片和合并区域，不能仅清空 `v`。不能只隐藏按钮充当服务端权限边界。

另一个既有架构边界：协同和版本预览会向浏览器发完整 Yjs 数据，查看权限主要用于界面隐藏。`document-version-routes.ts:203` 发送原始快照，版本查看器再执行显示权限。它不是服务端“隐秘数据绝不下发”的实现。本次不擅自扩大为服务端逐范围安全设计；但正常导出泄露仍应单独决定并处理。

### AUD-02：瞬时持久化失败后遗漏增量，房间永久带错

位置：`packages/collaboration-core/src/persistence/collaboration-room-persistence.ts:104`、`:145`、`:198`。

`save` 失败后记录 `lastPersistenceError` 并返回，没有保留失败更新用于重试。后续 save 可以继续，但错误不清除；自动压缩被停止，release/close/replace 会继续因旧错误失败。

本次反例：连续写两条同一 Y.Doc 的增量，让第一次 save 失败、第二次成功。内存中有两个值，持久化目标恢复后是空 Map；第二条还依赖未写入的同一客户端前置结构。save 共调用两次，没有重试第一次；release 报原错误，compact 为 0。

影响：在线内存和数据库内容分离；若进程重启且原始客户端也不再保留/重新发送完整状态，会有数据丢失风险。不能把后来 save 成功等同于恢复。当前保留出错房间、防止静默释放是有价值的保护，但不是补写恢复机制。

建议方向：保证失败增量有可恢复队列和有序补写；明确持久化确认、健康状态恢复及无法保存的用户提示。不得通过简单清空错误或释放内存来“消除报错”。

### AUD-03：旧 WebSocket 连接不随权限撤销失效

位置：`apps/collaboration/src/main.ts:566`、`:585`、`:491`；`apps/api/src/routes/document-routes.ts:409`、`:455`。

授权只发生在 upgrade 时，随后固定选择可写/只读连接。成员降级、移除接口只更新数据，没有通知协作节点关闭连接，也没有周期性重新校验。分享撤销、过期和会话失效同样需要沿此生命周期专项检查。

本次本机反例：两个客户端先被允许建连；随后把 authorizer 改为拒绝所有访问，再输入一条更新。对端仍收到 `still-edited`，原连接仍在线，authorize 次数始终是 2。诊断使用可变内存 authorizer，未修改真实账号；真实成员接口不通知连接的结论来自代码检查。

建议方向：权限变更推送失效事件并关闭相关连接，或定期/按写入批次重新授权。必须同时处理 editor 降为 viewer、移除成员、分享撤销/过期；不能指望用户主动刷新或等空闲退出。

### AUD-04：1904 日期系统往返偏移 1462 天

位置：`packages/spreadsheet-import/src/xlsx-importer.ts:573`、`:1922`、`:1974`；`packages/spreadsheet-export/src/xlsx-exporter.ts:950`、`:493`。

导入按源文件 `date1904` 计算数值，但返回的工作簿未设置日期系统，导出也没有恢复源系统。当前 Univer 1.0.3 类型已提供 `dateSystem`，不能直接认为它不支持。

同一个 `2026-10-03` 日期单元格的本次往返结果：

| 源文件 | 导入数值 | 导出日期 | 警告 |
| --- | --- | --- | --- |
| 1900 日期系统 | 46298 | 2026-10-03 | 无 |
| 1904 日期系统 | 44836 | 2022-10-02 | 无 |

建议方向：完整保存并使用原生日期系统，或明确定义统一转换；日期数据验证和相关公式一起验收。不能给所有数字统一加 1462，否则会破坏普通数值。问题是文件日期基准丢失，不是操作系统时区差异。

### AUD-05：列表元数据写得进去，但回显时被长度限制丢弃

位置：`apps/web/src/features/collaborative-document/collaboration/local-collaborative-document.ts:99`、`:878`、`:946`；`packages/document-import/src/docx-importer.ts:1266`；`packages/document-export/src/collaborative-document-decoder.ts:98`、`:374`。

整个 `lists` 字典可以不受 64 KiB 长度限制写入字符串；浏览器模型和导出解码却用默认 64 KiB 上限读取，超限返回 undefined，最终替换为 `{}`，没有明确错误。

本次创建 1974 字节的小 DOCX（包含内容类型及包/编号关系），含一个编号正文及 100 个编号定义。导入成功并生成 100 个 list，序列化长度 70593 字符；经过当前 Word 模型回显，list 数变成 0，warnings 为空。导入器会为每个编号定义生成 9 层数据，文件体积小不代表该字典一定小。

建议方向：对列表使用符合整体文档预算的专门限制或结构化按列表存储，写入/读取/导出限制一致，并明确报告超限。无需更改用户普通编号的原生操作方式。

### AUD-06：Word 输入是增量传输，但本地处理不是增量扫描

后续状态（2026-10-07）：按用户选择落实方案 A，收缩图片引用读取、重复快照与丢弃字段的
全量克隆；没有重写逐字符格式协调算法。见[修复与验收记录](./editor-queue-optimization.md)。

位置：`univer-yjs-document-adapter.ts:294`、`:370`、`:376`；`local-collaborative-document.ts:123`、`:176`、`:263`、`:857`、`:946`（路径均在 `apps/web/src/features/collaborative-document/` 的 adapters/collaboration 下）。

每次正文 mutation 都保存原生快照；配置图片存储时，还把整篇协同模型读回以恢复图片引用。`reconcileFormatting` 为当前和目标正文构建逐字符属性数组，`toDocumentData` 又深拷贝传入文档并重建正文。页眉页脚同步也存在多次整篇 save。

本机模型微基准：初始化后连续追加 10 个字符，每次执行一次 `applyDocumentData` 和一次 `toDocumentData`，不含 DOM、原生渲染或网络：

| 原正文长度 | 单次中位耗时 | 最大耗时 | 10 次更新总字节 |
| --- | --- | --- | --- |
| 1000 字符 | 0.52 ms | 1.89 ms | 270 |
| 10000 字符 | 2.24 ms | 3.45 ms | 270 |
| 100000 字符 | 26.33 ms | 28.03 ms | 300 |

这些数值不是性能承诺，也不用于估计多少用户能同时编辑；但能证明“每次只增加一个字，本地成本仍随整篇长度增长”。网络仍是 Yjs 增量，**不是每个字广播整份快照**。

建议方向：限制扫描到变化区间、缓存图片/列表元数据、减少重复 save 和全量拷贝。不得为了优化直接跳过文本格式、表格锚点或页眉页脚同步。

### AUD-07：维度缓存频繁清空，删表后监听器仍保留

后续状态（2026-10-07）：按用户选择落实方案 B（精确失效、订阅回收），原始检查描述保留；
更深的模型复用/结构协调优化未实施。见[修复与验收记录](./editor-cache-optimization.md)。

位置：`packages/shared/src/spreadsheet-dimension-order.ts:53`、`:80`；`local-collaborative-workbook.ts:1708`；`create-standalone-spreadsheet.ts:795`；`univer-yjs-structure-adapter.ts:375`。

每个工作表缓存都订阅整个 Y.Doc 的 `beforeObserverCalls`，每次事务都清空行/列缓存，而非仅在结构变化时清空。`getSheet` 还运行结构修复事务及位置初始化扫描；远端单元格回放前又对所有原生工作表比较结构。大行数、多个工作表时会放大普通输入的成本。

缓存监听器没有删除工作表对应的解绑。反例：初始一个工作表，再创建并删除 50 个小工作表，最终仍只有一个工作表，但 `beforeObserverCalls` 监听器从 1 增为 51。此处诊断读取 Y.Doc 内部计数仅用于观察，不建议业务代码依赖该私有字段。销毁整个 Y.Doc 后可以回收，不是每次关页面都永久泄露。

建议方向：按结构事务失效缓存、复用 sheet 模型、对实际变动的结构做协调，并给缓存订阅建立销毁机制。保留稳定 ID 和精确排序算法，不能退回按行号或时间戳解决冲突。

### AUD-08：稀疏模型前仍有密集大范围收集

后续状态（2026-10-07）：按用户选择落实方案 A，精确遍历范围并限制前置单元格集合；
保留同步单事务和空白样式，未做异步分片或新行列样式模型。见[修复与验收记录](./editor-queue-optimization.md)。

位置：`apps/web/src/features/collaborative-sheet/adapters/univer-yjs-adapter.ts:218`、`:278`。

普通变化先 `getCellDataGrid()` 并双重循环，生成所有 ChangedCell；数字格式变化同样展开所有目标坐标到 Map。Yjs 最终是稀疏存储，但前置收集不是稀疏或流式处理。

风险：整列格式、超大粘贴/清除、多个重复范围会产生大量中间对象、长事务及大更新。暂未对最大导入行列组合执行压力测试，不把风险说成每次格式操作都会卡死。

建议方向：对重复范围去重、限制峰值中间数组、分批处理并评估原生行列/defaultStyle 表达；不能通过删除空白单元格的有效边框/填充色解决性能问题。

### AUD-09：压缩文件限制不等于解压/转换资源限制

位置：`packages/spreadsheet-import/src/xlsx-importer.ts:1889`、`:1205`；`packages/document-import/src/docx-importer.ts:378`、`:1571`、`:1939`；`apps/api/src/routes/import-routes.ts:338`、`:422`。

XLSX 先让 ExcelJS 解压、解析，再检查工作表数和内容单元格数，随后 JSZip 又读取工作表 XML。DOCX 的 `checkCRC32: true` 会对 ZIP 所有条目执行解压校验；单 XML 限制在完整读取字符串后才检查，而且使用字符长度，不是常量名称宣称的字节数。没有发现统一的解压总字节、条目数和转换并发预算。

大面积带样式空白区域按当前需求不计入“内容单元格”限制，这是合理的功能选择，但仍需要独立的实际内存/样式分配预算。DOCX 表格的 `gridSpan/gridBefore/gridAfter` 还可扩大逻辑列数，进而分配和循环填充整行；当前没有独立表格行列/逻辑单元格上限。

这些转换和 Yjs 编码仍在 API 进程中执行；async 不代表 CPU 工作进入 Worker。多人同时导入/导出可影响 API 的其他请求。没有在本次执行 ZIP bomb 或极端表格资源耗尽实验。

建议方向：先建立解压、XML、媒体及逻辑结构预算和并发限流，再考虑 Worker。保持已有空白样式兼容，超出预算要明确拒绝而不是静默损坏格式；不能仅降低原文件 MB 限制。

### AUD-10：快照 S3 I/O 位于数据库持锁事务内

后续状态（2026-10-07）：按用户选择落实方案 A+B，增加快照请求真实取消期限、有序批量
保存及积压保护；没有实施两阶段快照发布，S3 I/O 仍在一致性事务内，长事务风险只是收敛，
不宣称完全消除。见[修复与验收记录](./editor-queue-optimization.md)。

位置：`packages/collaboration-core/src/persistence/mysql-collaboration-persistence.ts:146`、`:219`、`:246`；`collaboration-room-persistence.ts:145`。

load 在快照行的共享锁/事务中等待 S3；compact 先 `FOR UPDATE` 锁住 documents，再读取旧快照、合并全部增量、上传 S3，最后提交。新增量 save 也要锁同一 document。S3 慢时会延长排队、事务时间和连接占用。

房间采用每条更新串行 save 的 Promise 队列，没有发现长度/字节背压或时间窗口合并。单副本可以保证顺序，但不能保证积压不会增长。

建议方向：以一致性序号设计短事务及两阶段快照发布，保留快照和增量的可恢复性；合并小更新、监测队列和锁等待。禁止简单把 S3 操作移出事务却不设计并发校验，那会引入比性能更严重的数据一致性问题。

### AUD-11：导出未等待当前协作写入落库

位置：`packages/spreadsheet-export/src/xlsx-exporter.ts:1042`、`packages/document-export/src/docx-exporter.ts:1030`、`apps/api/src/routes/export-routes.ts`。

导出直接 `persistence.load()`；协作更新则由另一个服务异步排队保存。两者之间没有“导出应包含到哪个更新”的确认协议。网络/数据库慢时，刚输入就导出可能读取上一个持久化状态。

这是代码可见的竞态窗口，未在本次真实 UI 和 MySQL 延迟环境复现。手动版本保存采用客户端快照，不是同一个读取路径；表格版本保存还会提交正在编辑的单元格，不能把该路径误判为同样漏做提交。

建议方向：定义导出的一致性边界，确认目标更新已落库后读取，或使用经授权验证的指定快照导出。只在前端固定 sleep 不能保证正确。

### AUD-12：404 图片上传被误当作可选存储关闭

位置：`apps/web/src/features/documents/document-image-service.ts:157`。

目前任意 ApiError 404 都返回 BASE64 图片并标记成功，没有区分“轻量环境没有文件路由”、文档不存在、代理转发错误等原因。

反例：mock 上传接口返回 `404 / DOCUMENT_NOT_FOUND`，`saveImage` 仍返回 `imageSourceType: BASE64` 和成功状态。可能出现同一代码在不同部署环境采用不同持久化方式，还会掩盖部署错误。

建议方向：如果仍保留轻量部署，使用明确的服务能力配置/错误码决定降级；正式对象存储模式不应因任意 404 自动内嵌图片。本次没有取消该历史兜底。

### AUD-13：图片缓存的长会话回收及失败重试不足

后续状态（2026-10-07）：按用户选择落实方案 B（有界缓存、失败清理、安全预览释放），
未建立全绘图活跃引用计数，未删除业务文件。见[修复与验收记录](./editor-cache-optimization.md)。

位置：`document-image-service.ts:126`、`:175`、`:206`、`:241`（位于 `apps/web/src/features/documents/`）。

Blob URL 和图片元素缓存在编辑器整个生命周期内保留，主要在 dispose 时清空；删除某张图片没有对应的回收入口。HTTP 图片元素进入缓存后，没有看到失败时移除或重试策略。

风险：长时间反复插图/删图占用内存；首次请求遇到临时授权/网络问题后，可能继续复用坏缓存。当前关闭编辑器有清理，不应把它写成“所有图片始终泄露”。实际内存和原生渲染失败重试效果尚需浏览器验证。

建议方向：明确图片使用计数、删除回收、失败重试和缓存上限；删除业务文件与释放浏览器缓存是不同操作，不能顺便删除仍被历史版本引用的 S3 文件。

### AUD-14：版本预览缺少异步初始化取消

位置：`apps/web/src/features/document-versions/SpreadsheetVersionViewer.vue:33`、`DocumentVersionViewer.vue:35`；`DocumentVersionControls.vue:326`。

两个查看器均在 onMounted 中 await 创建编辑器，但 onBeforeUnmount 只处置当前已赋值的 session，没有 AbortController 或完成后的存活检查。快速关闭、切换版本时，卸载可能发生在 await 期间，随后才赋值的实例无法被先前清理。

主编辑详情页已经有初始化取消机制，不能把通过的主生命周期测试当作版本预览也有同样保护。

建议方向：预览复用主编辑器的取消/资源归属机制，创建完成后检查是否已卸载，必要时立即 dispose。下一轮验收快速打开关闭大版本、切换不同类型预览和内存/监听器计数。

### AUD-15：条件格式单条变化导致本地整组重建

后续状态（2026-10-07）：按用户选择落实方案 A（身份/顺序相同则增量更新，否则原重建兜底）。
见[修复与验收记录](./editor-cache-optimization.md)。

位置：`apps/web/src/features/collaborative-sheet/adapters/univer-yjs-conditional-formatting-adapter.ts:264`。

只要当前规则和目标规则整体不同，就删除全部规则再逆序添加全部规则以恢复优先级。规则同步仍是 Yjs Map 增量，但接收端本地工作量与规则总数有关。

建议方向：根据 cfId 和优先级做增量协调；少量规则时当前写法简单、可预测，没有证据要求立刻改为复杂算法。不能因隐藏了“插入”快捷按钮而删掉数据菜单仍需要的规则功能。

### AUD-16：保存快照期间没有锁定，也不在 try 内

位置：`apps/web/src/features/document-versions/DocumentVersionControls.vue:136`。

先检查 saving，再 await getSnapshot，之后才置 saving=true 且进入 try。表格快照会异步提交当前编辑，期间重复 Ctrl+S/点击可让多个调用一起通过检查；若提交/取快照抛错，也不在现有错误提示的捕获范围。

建议方向：进入流程即锁定，把获取快照、提交编辑和保存统一放入 try/finally；继续保留“提交编辑后取版本快照”的正确顺序。本次未做 UI 故障注入。

## 5. 特殊处理与原生用法检查

特殊处理不等于错误，也不应该全部撤回。当前主要处理及判断如下：

| 处理 | 目的/写法 | 当前判断与边界 |
| --- | --- | --- |
| 稳定图片引用、UUID 来源及 API 回显 | Yjs 存文件 ID，显示时转换到授权 HTTP 地址 | 应保留；统一解析避开历史浏览器差异，另处理 AUD-12/13 |
| 单元格硬换行和富文本 | 转成原生 `ICellData.p`/正文段落模型 | 应保留；不是用 DOM 叠加模拟编辑，既有导入导出断言通过 |
| 公式与公式样文本 | 真公式写 `f`，普通文本写字符串；公式计算结果不当作本地编辑再次广播 | 没有再发现把所有公式转字符串或强制所有 `=` 文本为 `@` 的逻辑；真正公式与手写能力仍需 UI 回归 |
| 大面积空白样式 | 稀疏导入有效边框、填充，结合行列/defaultStyle | 符合用户要求；性能限制需要独立预算，不能丢样式来降规模 |
| 自动行高和纵向合并高度 | 依据字号/字符类型估算换行，向未固定的子行分配缺少的高度 | 是启发式估算，不是 WPS 字体度量；Mac/Windows 字体替换、宽度近似和富文本混合字号会影响精度，不保证像素完全相同 |
| Word 标题/大纲、列表、表格、页眉页脚 | OOXML 映射到原生正文、tableSource 和段落/segment 元数据 | 常规测试通过；列表长度 AUD-05 是实际问题，多节/嵌套高级边界仍保留 |
| 远端 mutation 与 replay guard | 远端内容回放不做接收者“用户编辑”检查，不进入本地撤销，不再次写 Yjs | 是协同必要逻辑，不建议撤回；局部一致性待测点见第 7 节 |
| Word 原生 Edit 只读而非 disabled | 阻止本地输入但允许远端正文回放 | REG-01 的安全修复应保留 |
| 单元格图片导出成浮动图片 | 原单元格位置生成 OOXML 图片锚点，保持可见像素尺寸 | 用户批准的转换方式，不能误当成缺失“Excel 原生单元格图片”的 bug |
| 筛选等 XML 补充处理 | ExcelJS 解析/生成后额外读写 OOXML 元数据 | 有必要，但二次 ZIP 和正则处理增加成本；特殊 XML 实体/变体语料仍需专项，不声明无损 |
| Node 侧枚举字面量和类型断言 | 避免服务端加载浏览器 Univer runtime，使用持久化 JSON 协议的枚举 | 不是随意强转业务数据；应继续固定版本、校验原生枚举与往返，而不是把断言当作运行时验证 |

当前保留 4 类依赖补丁，通过 postinstall 应用，且对版本/源码片段进行校验：

1. `patch-univer-context-menu.mjs`：二级菜单立即开关。
2. `patch-univer-document-segment-models.mjs`：页眉页脚引用模型更新。
3. `patch-univer-icon-ref.mjs`：React 图标 ref 转发。
4. `patch-univer-sheet-image-size.mjs`：未分组 Position 浮动图片不随行列伸缩改变像素尺寸。

本次验证通过，**没有证据把这些补丁判定为废弃**。它们依赖原生打包源码文本，后续升级必须重新核验，不能关闭补丁失败检查继续构建。

## 6. 废弃功能、死代码及维护问题

### 6.1 未发现需要恢复或继续删除的大块废弃功能

- Excel 浮动复选框兼容插件/自定义组已移除；保留控件检测和导入警告是正确的，不应删掉安全提示。
- Word 正文目录开发已撤销。`create-standalone-document.ts` 的 `toc: true` 是已接入的左侧标题导航，不是取消后又偷偷实现的正文目录。
- Word 插入“分隔符”和表情菜单已隐藏；通用 section/文本和 Unicode emoji 并不是独立废弃功能代码，不能为了隐藏菜单就删除通用模型。
- 表格背景图菜单、插入数据条/图标集快捷入口已隐藏；数据菜单仍使用条件格式，应保留底层插件。
- Word 手动表格背景色入口没有新增；导入表格背景色处理仍是有效需求。
- 近似入口可达性扫描没有发现孤立的大型业务功能模块。检查脚本、seed CLI、类型声明不在三服务运行入口图内是正常的；`collaborative-sheet/index.ts` 是当前未由运行入口引用的 barrel，不代表其中功能已废弃。

### 6.2 可以考虑收缩，但不自动删除

| 候选 | 原因 | 删除前必须确认 |
| --- | --- | --- |
| 表格旧 schema 和权限字段迁移 | `local-collaborative-workbook.ts:2013` 后保留多代模型升级及旧选人字段；导出也接受旧 schema | 当前数据、对象存储版本和导入测试快照都只包含新 schema；不仅是清空 MySQL |
| Word v1/旧导出兼容 | Word 初始化和解码仍保留旧模型读取 | 当前账号、文档、手动版本及测试夹具都不再依赖旧数据 |
| 旧 MySQL 二进制快照迁移工具 | `migrate-legacy-collaboration-snapshots.ts` 为历史一次性工具 | 后续部署流程不需要它；它不在普通编辑热路径中，不应当作性能主因 |
| 可选 memory/LevelDB 模式 | 正式内网使用 MySQL + S3，但本地测试和配置仍支持这些模式 | 是否取消轻量部署和现有纯内存测试；目前不是纯死代码 |
| E2E testDriver 与生产会话耦合 | 两个 create-standalone 工厂总会创建大量测试方法；仅 window 暴露受 E2E 开关控制 | Word 快捷键撤销目前实际调用 testDriver.undo/redo，不能直接删除；应先拆正式会话接口和测试能力 |

此外，Word adapter 的 `DOCUMENT_BODY_METADATA_KEYS` 包含 `customRanges` 等预留字段，但正文协同模型没有实现对应完整保存；不能把这些字符串的存在当作已支持批注/正文目录。它们也用于页眉页脚元数据循环，是否收缩需要对已有 segment 数据再确认。

### 6.3 已观察到的写法问题

- 模型验证出现 4 次 `Invalid access: Add Yjs type to a document before reading data.`。本次临时记录调用栈，定位到 `spreadsheet-dimension-order.ts:87` 对尚未接入 Y.Doc 的新位置 Map 调用 `.has()`。验证仍通过；建议按 Yjs 初始化顺序收缩这类读取，不能仅屏蔽警告。当前没有证明它已经造成用户数据丢失。
- DOCX 导入表格 token 注释仍写“当前 0.25 文档模型”，实际运行是 1.0.3。这是过期说明，不是 token 必须改掉的证据。
- 图片 fallback、迁移和 E2E 能力散布在大型工厂/模型中，增加定位难度。建议按正式接口拆分，但不为此次走查做没有收益的大规模重构。
- 财务/公式/日期等转换不能凭 TypeScript 类型断言保证正确；AUD-04 和 AUD-05 说明常规正例需要补上格式基准及元数据预算反例。

## 7. 其他待实测点

以下没有充分证据升级为已复现缺陷，单独记录，避免过度修改：

1. **尺寸适配器本地采集的 guard 一致性。** `univer-yjs-dimension-adapter.ts:256` 主要使用自己的回放计数，没有像单元格适配器那样检查共享 guard/readonly/执行选项。原生远端回放衍生的自动行高是否会被再次写 Yjs，需要统计来源及状态向量；最近尺寸/图片修复不能仅凭这一差异就撤销。
2. **跨文档图片复制。** 新图片对象没有旧 persistedDrawing 时，回显 API URL 未必会被恢复为稳定引用；同时还涉及文件属于哪个文档。需验收浮动图片、单元格图片、Word 图片、分享链接与版本预览之间的复制，不能只测试同文档移动。
3. **导出警告响应头长度。** `export-routes.ts:244` 把完整 warning 数组百分号编码后放进一个响应头，没有大小限制。大量工作表不同警告可能超过代理缓冲；当前 Nginx 未设置特别的 upstream header 缓冲。未复现 502，需结合实际代理验证。
4. **S3/API 调用超时。** 浏览器导入导出调用及 S3 client 创建未配置任务级明确超时/取消；底层可能仍有默认行为，不能断言所有调用无限等待。应模拟慢存储，并验证路由离开、上传完成后资源归属和取消语义。
5. **版本列表和文件删除部分失败。** 版本列表无分页；删除版本先标记 deleted，再删对象。S3 删除失败后会有部分完成状态，需确认重试和后台清理。失败补偿中的 `.catch(() => undefined)` 应检查可观测性，不能据此认定对象已经泄露。
6. **精确行列位置字符串增长。** `createDimensionPositionsBetween` 用 BigInt 分数保证并发插入和移动，无时间戳冲突解决；连续在同一间隙操作可能使分数表示变长。没有大次数反例，不建议贸然改变排序协议。

## 8. 有意排除及原有待修问题

本报告不建议重新引入用户已经取消的功能，也不要求六项高级文件转换达到 Office 无损：

- XLSX 条件格式双向转换。
- 复杂自定义/引用型数据验证。
- 复选框、多选下拉的原生无损导出。
- 高级筛选和批注完整元信息。
- DOCX 复杂嵌套表格无损转换。
- 多节独立页面与页眉页脚无损转换。

**这些边界不能用于豁免日期偏移、编号定义静默丢失、普通导出权限、保存可靠性等基本问题。**

此前已知且用户暂不修复：

| 编号 | 问题 | 本次处理 |
| --- | --- | --- |
| REG-02 | 名称框地址跳转出现依赖注入错误 | 只引用既有结果，本次未重跑 UI，未修改 |
| REG-04 | Word 表格后空段落在 DOCX 往返中累积 | 相关代码仍在，维持暂不修改决定 |

原报告和修复依据：[整体详情页回归](detail-editor-regression-2026-10-02.md)、[REG-01/REG-03 修复](detail-editor-regression-reg01-reg03-fix.md)、[浮动图片权限与尺寸修复](spreadsheet-floating-image-permission-size-fix.md)、[OSS 能力对标](univer-oss-capability-audit.md)。这些历史浏览器验收不算本次重新执行的结果。

## 9. 建议后续选择顺序

1. 先确认查看权限的服务端边界及导出策略，处理 AUD-01；同时处理旧连接权限失效 AUD-03。
2. 处理 AUD-02 的失败增量恢复和保存确认，再讨论 AUD-10/11 的持久化积压及导出一致性。
3. 补齐 AUD-04 日期系统和 AUD-05 列表元数据反例，属于常规文件兼容，不必重开已取消的高级功能。
4. 针对 Word 长文档、表格多行多表、整列样式和多个图片建立可重复性能基准，再优化 AUD-06/07/08/13/15。
5. 完善 AUD-09 转换资源预算与隔离，处理 AUD-12 上传降级和 AUD-14/16 生命周期/保存竞态。
6. 最后经用户确认，选择性删除旧数据兼容或拆分测试驱动；保留仍有效的原生补丁与转换处理。

修复验收应同时包含：桌面/移动主详情页和版本预览，owner/editor/viewer，权限降级/撤销，真正公式和普通文本，普通图片和单元格图片，页眉页脚与表格连续输入，导入后编辑/协同/刷新/导出往返，以及 HTTP Chrome 125 实机验证。**本次只将检查结论写入文件，不实施上述修改。**
