# CebOffice 整体功能回归与代码审计（2026-10-13）

## 1. 结论

本次在 Astra 中断时的结果上继续完成审计，没有从头重复已经确认完成的整套测试。现用的表格、文档编辑、协同、导入导出主链路通过了大部分回归，但不能给出“所有场景无问题”的结论。

新确认 4 个功能/异常处理问题：1 个 P1、3 个 P2。另外记录 2 个性能风险和若干低优先级维护建议。既有 REG-02、AUD-PRESENCE-01、DOCX 空段落往返差异，以及用户接受的原生富文本排版差异，单独列出，不算作新发现。

| 编号 | 严重程度 | 发现 | 证据等级 |
| --- | --- | --- | --- |
| AUD2-01 | P1 | Word 全局撤销/重做会在历史预览或外围输入框获得焦点时修改后台当前文档 | 真实浏览器 + 双端同步反例 |
| AUD2-02 | P2 | Word 初始化失败后，已经创建的协同会话未立即释放 | 真实浏览器故障注入 + 在线人数观察 |
| AUD2-03 | P2 | 普通文件/对象存储操作缺少贯通的超时与取消 | 实际 S3 HTTP 响应体阻塞探针 + 调用链确认 |
| AUD2-04 | P2 | 快照合并过慢会间接触发增量积压暂停，即使 MySQL 保存均成功 | 真实持久化队列实现的受控故障反例 |
| AUD2-05 | P2，性能 | 长 Word 仍存在按字符构造/扫描全篇格式属性的成本 | 代码确认 + 模型微基准 |
| AUD2-06 | P3，性能 | 极端行列排列回放可能出现近似二次复杂度 | 代码确认；没有完成该极端场景容量压测 |

建议先处理 AUD2-01，其次 AUD2-02/03/04。AUD2-05/06 适合另做性能优化，不建议与正确性修复混在一起。

本次未修改应用源码、依赖、数据库结构或部署配置。仅新增本报告和结果摘要。未重置现有数据库/对象存储；测试使用独立临时用户、文档、对象键并清理。用户原有四个服务保持运行。临时生产浏览器验收之后，已重新执行正常构建，恢复不启用 E2E driver 的发布资源。

## 2. 基线、证据与限制

- 基线提交：`8405b18c0c55e8a3701c1cc65bf615b8d0b22e64`，main。
- Univer OSS：1.0.4；Node：24.12.0；本机 Chrome：154.0.8037.98。
- 审计覆盖 4 个应用及全部共享包；生产 TS/Vue 文件索引共 198 个。
- 既有四服务端口：Web 5173、API 3000、协作 1234、转换 3001。真实联调另外使用隔离端口，不替换用户服务。
- 测试等级区分：静态代码证据、模型/队列反例、真实浏览器、真实 API/MySQL/对象存储/转换服务；各问题下标明具体等级。
- [机器可读结果摘要](office-functional-code-audit-2026-10-13-results.json)保存统计、反例值、文件名单、性能原始样本和限制。
- 本机原始输出在 `test-results/audit-2026-10-13/`，该目录被 Git 忽略。临时补测脚本在 `/private/tmp/ceb-audit-*`，不是产品功能或长期测试资产；跨机器复现应保留这些临时脚本/原始产物。已将关键证据值写入结果摘要，避免报告只依赖临时文件。

没有执行 Windows Chrome 125、Firefox/WebKit、真实手机、WPS/Office GUI、实际 K8s/Docker 部署或远端环境验收。没有证明 20/50 人并发的低延迟容量目标。代码和模型一致性通过，不等于每种 Office 文件都像素级还原。

## 3. 中断恢复：完成到哪里、哪些需要补做

| 工作线 | Astra 已确认完成 | 中断时未确认/未覆盖 | 本次续作 |
| --- | --- | --- | --- |
| Browser compatibility audit | 旧问题/产品边界复核；浏览器自有代码扫描；10 组前端模型、结构、生命周期、缓存、只读与版本控制验证 | 真实浏览器反例、生产压缩资源、非安全 HTTP 环境、外围页面的完整结果尚未齐备 | 补齐真实/生产浏览器、非安全 HTTP 图片与 UUID、快捷键/初始化反例、外围页面 |
| Collaboration audit | 初步服务代码阅读；4 个验证命令已启动，但未收到可确认的完成结果 | 协作、持久化、权限刷新、队列优化命令需确认；真实数据库及成员大批量操作尚未完成 | 重新执行这 4 组并通过；补齐指标、恢复、迁移模型、MySQL、认证、3000 人批量权限、版本等 |
| Conversion audit | XLSX/DOCX 导入导出、日期、真实导入/文件/对象存储验证；列表前端验证部分 | 独立转换服务/任务隔离、API admission、导出确认、完整文件语料与资源预算复核未完成 | 完成转换链路、API 校验、完整列表校验、31 文件往返、真实四服务联调、存储超时探针 |
| 主线程浏览器/安装检查 | 全量浏览器及安装/补丁校验已启动 | 额度中断不能视为命令失败，也不能视为完成 | 读取仍在运行的命令结果；回收 120 项浏览器结果及安装/补丁结果，没有全量重跑 |
| 未覆盖区域 | 部分详情页已有覆盖 | 登录/列表等外围页面、真实权限撤销 UI、生产资源、极端异常组合、全仓模块可达性 | 分别补测和静态检查；物理浏览器/设备、部署环境及容量压测仍明确列为未验证 |

Astra 的 5 个前端 `tsx` CLI 命令最初遇到沙箱 IPC EPERM，随后以等价 `node --import tsx` 方式成功，不是产品缺陷。部分旧模型测试有 Yjs 过早读取警告，断言通过；不能把警告当成功能失败，也不宜长期忽略测试噪声。

复用结果的依据是中断前收到的分析和完成通知，并非假定“扫描过就验证完毕”。部分早期原始进程日志无法完整回收；这部分与本次保留原始 JSON/日志的测试区分记录。

## 4. 实际功能回归结果

### 4.1 浏览器与真实链路

| 测试组 | 实际结果 | 环境/覆盖说明 |
| --- | --- | --- |
| 默认浏览器回归 | 120 项：111 通过、1 个预期失败、1 个非预期失败、7 跳过 | 约 14.4 分钟；非预期失败为既有 REG-02；预期失败为 AUD-PRESENCE-01 |
| 真实四服务详情页联调 | 5/5 通过 | API + 协作 + 转换服务 + 真实 MySQL/S3；Excel/Word 导入、编辑、双端、刷新、确认导出、版本及图片 |
| 权限变更 UI | 4/4 通过 | 表格/文档 × 桌面/移动；权限降级/移除影响旧连接，其他用户仍可编辑 |
| 生产压缩资源 | 9/10 通过 | 1 项为既有名称框/渲染初始化就绪边界；其他移动端、只读、查找替换、图片/尺寸通过 |
| 新增浏览器反例探针 | 3/3 反例断言成立 | 确认 AUD2-01 的两个场景和 AUD2-02；不是“3 个正常功能通过” |
| 非安全 HTTP 兼容性 | 1/1 通过 | 实际非安全浏览器 origin，执行项目图片解析/转换和 UUID 代码 |
| 外围页面完整流程 | 1 个综合场景通过 | 独立测试账号：认证、列表、新建、重命名、成员、分享、回收站、恢复、退出/重新登录 |

默认浏览器报告的 `expected=112` 包含 1 个预期失败，所以不能写成“112 项功能通过”。7 个跳过中，5 个真实详情页测试已通过独立配置补跑；另外 2 个旧认证测试依赖固定本地账号，没有原样重跑。其主要链路由新增独立账号流程、认证服务验证和真实 DOCX 联调补覆盖，不能称原来的 2 项也已通过。

生产资源失败发生在测试 driver 过早读取渲染服务时，返回 `[redi]: Cannot find "Ui" registered by any injector`；与先前 1.0.4 报告同类。未据此认定正常初始化后所有名称框定位都不可用。

### 4.2 编辑功能覆盖

| 区域 | 已验证的现用功能/场景 | 结果与边界 |
| --- | --- | --- |
| Excel 工具栏 | 开始、插入、公式、数据、视图可见入口；粗斜体、下划线、删除线、数字格式及增减小数位 | 入口 smoke 和关键结果/协同断言通过；名称框早期定位例外 |
| Excel 文本/公式 | 鼠标键盘输入、双击/F2、真实公式、百分比、错误结果、硬换行、富文本与文本型公式外观 | 现有断言通过；原生普通字符串进入富文本后的排版差异仍保留 |
| Excel 单元格/维度 | 合并、边框、填充、字体、自动/固定行高、列宽、隐藏、冻结、整行整列移动及引用变化 | 本地/远端/刷新与离线冲突基准通过 |
| Excel 工作表 | 重命名、复制、移动、删除、隐藏/取消隐藏、标签颜色、至少一张可见表约束 | 双端与隔离撤销基准通过 |
| Excel 组合操作 | 自动填充多种模式、范围拖动、重叠拖动、跨表复制/剪切、特殊粘贴、2 万格批量/大剪贴板 | 现有专项通过；不等于任意规模都已压测 |
| Excel 数据能力 | 查找/替换、排序、共享/个人筛选、数据验证、条件格式、备注及稳定锚点 | 双端/离线/刷新、只读/保护目标和增量规则编辑通过 |
| Excel 图片 | 浮动与单元格图片、插入/移动/缩放/删除、比例、行列尺寸变化、观察者回放 | 模型/画布和真实联调通过；未出现历史观察者权限误报 |
| Word 工具栏/正文 | 开始、插入可见入口；文本和常用样式、查找替换、标题/左侧大纲、列表 | 关键原生操作、双端、刷新通过；快捷键作用域另有 AUD2-01 |
| Word 表格/页眉页脚 | 单元格持续输入、表格结构、纵横合并、页眉/页脚快速连续输入及导出 | 当前正向基准通过；DOCX 空段落往返仍有既有差异 |
| Word 图片/导航 | 插入、图片存储/尺寸、标题大纲、长文选区/滚动 | 正向基准通过；长文每字符 CPU 成本另列 |
| 详情页通用 | 保存、版本列表/预览/恢复/删除/下载、只读查看、权限变更、移动端按钮/布局 | 真实链路通过；版本预览的全局撤销作用域另有反例 |
| 多端协同 | 2/3 浏览器选区/光标、同账号多个连接、持续/离线编辑、重连、各自工作表/焦点 | 内容汇合与主要 presence 场景通过；静止远端高亮在接收者编辑时消失仍复现 |
| 移动端 | 原生输入、中文 IME、双击/触摸、只读选区、横竖切换、无 padding、保存/版本/导出 | Chrome 触摸/视口模拟通过，不替代物理设备键盘验证 |

入口 smoke 对当时可见且可用的 `data-u-command` 控件执行点击；原生上下文禁用或先前操作后隐藏的入口会记为禁用/隐藏。文件选择器会取消，由真实上传测试补验。不能把 smoke 解释为每一个弹窗选项、菜单二级组合都已逐项结果验收。

### 4.3 文件语料往返

执行现有 `scripts/detail-regression/verify-file-corpus.ts`，31 个文件全部完成转换，没有转换异常：15 个 XLSX、16 个 DOCX。

- XLSX 15/15 在已定义检查项中无差异：包含用户的 `单元格高度问题.xlsx`、`Odeon平台研发部.xlsx`、`Odeon问题报告-workflow-20210405.xlsx`、`测试excel.xlsx`、`王兴闻-.xlsx`，以及硬换行、混合字号、富文本、公式外观、合并边框、图片、2 万格空白样式等样例。
- DOCX 10/16 无检查差异；6/16 各有 `body-text-and-linebreaks` 差异，属于既有表格/空段落序列边界，不是新转换异常。
- 6 个文件：`05-复杂表格与合并单元格.docx`、`08-降级与警告边界.docx`、`09-详情页回归-高亮表格页眉图片.docx`、`AUD-06-长文图文页眉页脚测试.docx`、`数据提取接口使用文档V2.0.docx`、`离线计算重构灰度方案说明.docx`。
- 对应基准的正文、格式、表格跨度、图片、页眉页脚等其他检查项未新增差异。检查器比较模型/ZIP/XML，不等于 WPS 像素截图、所有分页/浮动布局均完全一致。
- XLSX 基准会跳过合并区域被覆盖的非主单元格；因此不能推导每个底层 OOXML 样式记录完全相同。行高/列宽按既有容差比较。
- 文件逐项结果见结果摘要和原始 `corpus/file-corpus.json`。

### 4.4 异常恢复、数据库和转换服务

| 场景 | 证据/结果 |
| --- | --- |
| 真实数据库与认证 | 数据库、文档、分享、版本、无外键应用约束、认证、MySQL 持久化 8 组验证均退出 0 |
| 批量授权 | 3000 人新增/修改/移除、SQL 分组/整批回滚、无效请求、空操作时间戳、通知重试基准通过；页面未新增批量入口 |
| MySQL 保存失败 | 写入暂停、失败增量保留、连接保留、手动恢复、空房间释放等按已商定策略通过 |
| S3 快照失败 | 独立的快照失败恢复、已有数据库增量重建、快照超时与部分响应体取消验证通过；慢合并与积压组合另见 AUD2-04 |
| 权限撤销/降级 | API 事务后通知协作服务重校验旧连接；桌面/移动实际 UI 通过，不进行每次输入数据库权限查询 |
| 导出一致性 | 同一 WebSocket 提交/确认冻结快照、权限检查及转换链路测试通过；不冻结其他人的正常编辑 |
| 导出权限 | 49 个 XLSX 全工作表/单元格查看权限 HTTP 用例通过 |
| 独立转换服务 | 内部认证、忙碌拒绝、资源预算、超时/取消、子进程任务、图片拉取并发 2 等基准通过 |
| 图片上传失败 | 非成功状态不再降级成 Base64 假成功；旧格式读取和正常重试基准通过 |
| 版本异步生命周期 | 关闭抽屉取消下载/旧预览、快速重复保存锁定、失败捕获和快照一致性通过 |
| 普通文件慢 S3 | 实际响应体卡住场景仍缺少端到端取消；见 AUD2-03 |

## 5. 全仓代码走查覆盖

所有生产源文件已建静态索引；主链路和风险点进行了调用路径审查。表中的“覆盖”不意味着每行代码都动态执行过。

| 应用/包 | 走查重点 | 动态覆盖 |
| --- | --- | --- |
| `apps/web` | 4 个编辑器生命周期/预览、UI 模式、原生命令注册、增量捕获/远端回放、权限、图片/缓存、快捷键、页面/API 客户端 | 默认/真实/生产/移动/presence/外围流程、模型验证 |
| `apps/api` | auth、文档/成员/分享/版本/图片路由、导入导出 admission、内部调用、错误处理和冻结确认 | API 验证、49 权限用例、真实详情页及批量成员 |
| `apps/collaboration` | Cookie 会话、房间授权、通知/撤销、持久化状态、WS 断开/空房间、内部导出票据 | 协作/认证/权限/持久化/导出确认和真实双端 |
| `apps/conversion` | 子进程隔离、帧协议、任务数/排队、资源预算、取消、内部图片回调 | 实际转换服务、拒绝/超时/取消、四服务联调 |
| `packages/shared` | 稳定文件引用、协议/预算/权限元数据；禁止把访问令牌持久化进图片源 | 图片模型、非安全 HTTP、全链路协议 |
| `packages/auth` | 会话/用户解析、文档角色、分享替代授权及内部服务边界 | 认证、API/WS、真实权限变更 |
| `packages/database` | 配置、参数化 SQL、事务、迁移/无外键应用约束 | 数据库/无外键验证；没有重置用户库 |
| `packages/documents` | 所有者/成员、3000 人批量操作、文档生命周期与锁 | 文档/批量事务/外围 UI |
| `packages/sharing` | 分享 token/有效期、角色及撤销通知 | 服务验证和创建分享 UI |
| `packages/document-versions` | 快照创建/下载/恢复、生命周期、对象文件清理 | 真实 MySQL/S3 与详情版本操作 |
| `packages/files` | 上传/下载/删除、对象路径、授权与失败回收 | 单元/真实文件、实际 S3 卡顿探针 |
| `packages/object-storage` | S3 适配、abort、响应体处理、配置/连接 | 真实对象验证、快照取消、慢响应体 |
| `packages/collaboration-core` | SQL 增量/快照、顺序队列/预算、恢复、房间指标与回收 | 模型/真实 MySQL/S3、积压组合反例 |
| `packages/office-conversion` | 客户端超时、frame、限制配置、图片拉取、错误映射 | 转换 admission/超时和实际任务 |
| `packages/spreadsheet-import/export` | 稀疏空白样式、图片、公式、日期、行列/合并、扩展特性映射 | 导入导出/日期模型、15 XLSX 往返、实际联调 |
| `packages/document-import/export` | 字体/主题/颜色、列表、表格/合并、段落、图片、页眉页脚映射 | 导入导出模型、16 DOCX 往返、实际联调 |
| `scripts` / 部署 / 文档 | 5 个 Univer 补丁、测试工具、Node 版本、Nginx/K8s、废弃项/文档一致性 | 安装/补丁测试、正常构建；部署仅静态检查 |

## 6. 新问题的证据、影响与建议

### AUD2-01：Word 全局撤销/重做作用域错误（P1）

位置：`apps/web/src/features/collaborative-document/components/StandaloneDocument.vue:102`、`:117`。

`handleKeyboardShortcut` 绑定在 `window` 的捕获阶段，只检查当前 Word 的只读/暂停状态和 Ctrl/Meta；没有确认事件来自当前可编辑编辑器。随后执行 `preventDefault`、`stopImmediatePropagation`，并调用当前后台编辑器的 undo/redo。

真实浏览器复现：

1. 打开可编辑 Word，输入已保存正文，再输入一段新的文本以产生撤销记录。
2. 打开历史版本只读预览，点击预览画布。
3. 按 Ctrl+Z。
4. 预览仍显示，但后台当前协同文档被撤销；另一个浏览器收到这一正文修改。

探针证据：
`before = "已保存正文后来新增\r\n"`，
`after = peerAfter = "已保存正文\r\n"`，
`previewStillVisible = true`。
另一个外围输入框场景：焦点在 `INPUT`，其值保持不变，而正文从 `"外部输入框不该撤销的正文\r\n"` 被撤销为 `"\r\n"`。

影响：用户意图在预览/其他输入框里撤销，却改了正在协同的正式正文。该修改走正常 Yjs 同步/持久化路径，可能在未察觉的情况下保存。已真实验证 Ctrl+Z；Ctrl+Y、Shift+Ctrl/Meta+Z 同分支，代码确认可能受影响，但未独立测试每个物理键盘组合。此处是项目处理器的问题，不能归因于 Univer 原生 bug。

建议：将快捷键限定到当前可编辑编辑器的激活/焦点上下文；排除历史预览、其他编辑器、外围输入和 IME。不能仅通过普通容器 `contains` 判断而忽略 Univer teleported 输入元素。修复较小，涉及 Word 快捷键/焦点和预览回归，无需改 Yjs 数据模型、数据库或转换服务。重点回归正文/表格/页眉页脚、查找替换、中文输入和 Mac Cmd 撤销。

### AUD2-02：Word 初始化失败后协同会话仍存活（P2）

位置：同文件 `:186` 的 catch；`:195` 的卸载清理。

顺序是先创建 WebSocket/Yjs/Awareness，会话初始同步后再创建 Univer 编辑器。编辑器创建失败时，catch 只设置错误展示；直到组件卸载才执行 dispose。编辑器工厂自身清理部分初始化资源，不代表父组件会话也清理了。

真实浏览器用路由替换编辑器工厂为抛错版本，不改项目源码：

- 失败页面出现“文档加载失败”。
- 健康浏览器仍显示“2 人在线”。
- 关闭失败页面后，健康浏览器回到 1 人在线。
- 探针记录总 sockets=2，包含 Vite HMR 和协同连接，不能解释成两个协同连接。

影响：一次失败页面在仍打开时保留连接、Awareness、Y.Doc/房间资源，造成虚假在线人数和额外内存。没有证据表明页面卸载后无限泄漏，也没有发现因此正文损坏。最终还可能受既有空闲退出影响。

建议：失败初始化路径释放已创建的父会话/订阅/编辑器，保证迟到的异步结果不会重新挂载。不要把“正常编辑过程中因持久化/元数据故障暂停并保留未保存稿件”的策略误改成销毁。改动较小至中等，局限 Word 生命周期；可对照现有表格生命周期失败清理。

### AUD2-03：普通文件/对象存储操作缺少端到端 deadline（P2）

位置：`packages/files/src/file-service.ts:265`（download）、`:277`（getObject）、`:304`（delete）、`:344`（putObject）；`packages/object-storage/src/s3-object-storage.ts:61`（S3Client）。

对象存储适配器支持传入 abortSignal，但上述普通文件服务调用没有传；S3Client 没有统一配置 request/socket timeout。本次本地 SDK 的 Node HTTP handler 在未配置时没有有效操作 deadline。API 下载/图片/版本路径和转换内部图片回调会走这条链。

实际探针使用真实 S3 适配器与 FileService，HTTP 端点发送 Content-Length 和部分 body 后不结束：
`stallMs=500`，
`settledAfterStall=false`，
`abortSignalProvided=false`。
有限时间观察只能证明这段时间内仍挂起；结合调用链和 SDK 默认配置确认缺少项目显式超时，不能写成已经测到永久无限等待。

影响：慢对象存储可能使下载/上传/删除/版本文件请求占用连接和任务；转换外层超时结束后，API 图片回调里的 S3 读取也不一定随之取消。下载已实际故障注入，上传/删除等为调用链证据，未逐项执行全部故障。

重要区别：协作快照使用 `collaboration-snapshot-store.ts` 的单操作 30 秒 deadline，且已有中途响应体取消测试通过。不能说快照路径完全没有超时，也不能推翻此前 AUD-10 已完成的保护。

建议：为普通文件操作提供可配置 deadline，并把 API 请求取消传到 FileService/storage；确保读取响应 body 也可中止，及时释放 listener/连接。默认值要容纳合法大版本文件，不能随意给 100 MiB 文件设过短期限。范围为 API + files + storage + 版本/内部回调，较小至中等；没有格式/协同数据迁移需求。

### AUD2-04：慢快照合并阻塞顺序增量队列，间接暂停房间（P2）

2026-10-14 修复进展：已按用户选择实施方案一，详见[实现与验收](./collaboration-compaction-plan-a.md)。
下文保留原审计证据。修复降低慢合并造成的积压风险，不宣称所有 SQL/CPU 卡顿下均不再暂停。

位置：`packages/collaboration-core/src/persistence/collaboration-room-persistence.ts:116`、`:170`；`persistence-limits.ts:14`。

当前 drain 每批 SQL 成功后直接 `await compactRoom(state)`。如果这段时间收到新增量，它们等待合并结束，最老未保存增量达到默认 30 秒会触发 backlog pause。每个 S3 操作有 30 秒期限，不代表整个包含多次顺序 I/O 的合并在 30 秒内结束。

受控反例使用项目真实队列类和 Y.Doc；为快速复现设置积压年龄 30ms、合并阈值 1。save 始终成功；仅 compact 延迟后失败：

1. 第一批保存成功，进入慢 compact；第二批增量排队。
2. age budget 到达：状态 paused，saves=1，pendingUpdates=1，backlogPaused=true。
3. compact 失败后继续保存：saves=2、pendingUpdates=0，房间仍 paused。
4. 手动 recovery 后回到 healthy。

这是队列实现反例，不是实际 MySQL/S3 同时断网压测。没有观察到 SQL 写入失败或数据丢失；是异常分类/体验边界。直接快速失败的合并仍只产生 warning，正常房间照常保存清理。

影响：慢对象存储在有持续输入时可能使整个房间暂停编辑/导出，需要手动恢复，即使数据库本来正常。“S3 合并失败不会暂停编辑”的说明仅覆盖直接错误处理，未覆盖间接积压触发。

建议按改动范围选择：

- 较小方案：为整次合并设置小于积压年龄预算、留有余量的总 deadline；队列有积压时优先增量保存或延后合并。需要评估仍能合理合并大快照，避免长期合并饥饿。
- 更稳健方案：把合并调度与顺序 SQL drain 解耦，仍保持快照序号、代际、锁与原子删除边界。中等改动，必须回归恢复/版本/导出确认/空房间清理，不能并行删除尚未进入安全快照的增量。
- 不建议仅取消背压或不断增大所有上限；那会重新放大内存风险，也不满足此前用户选择的资源策略。

## 7. 性能风险与维护建议

### AUD2-05：长 Word 格式扫描仍是全篇工作（P2，性能）

位置：`local-collaborative-document.ts:128`（每字符属性数组）、`:180`、`:267`、`:916`；远端 `univer-yjs-document-adapter.ts:436` 的全快照 materialize/diff。

此前 AUD-06 A 已减少冗余图片引用整篇快照捕获，相关优化测试通过；本项不是把已修部分重新报成未修。其余文本/格式 reconcile 和远端快照生成仍按文档规模做工作。

四次单字符模型更新的算术平均值：

| 字符数 | apply 平均 | materialize 平均 |
| --- | --- | --- |
| 10,000 | 2.75ms | 1.41ms |
| 100,000 | 20.84ms | 8.79ms |
| 500,000 | 73.57ms | 62.78ms |

仅单进程模型计时，不包括画布排版、网络、数据库；不应用来估算房间人数或低延迟 SLA。结果摘要保留 4 个原始样本；原临时脚本名为 Median 的字段是 4 样本的上中位数，本报告不用该字段，避免统计误导。

影响：长文快速输入、多个远端更新时可能增加主线程成本。建议针对文本增量/格式 span 做局部处理和增量失效；中等至较大改动，富文本、表格、页眉页脚、撤销、IME 都需要回归，不建议作为小补丁匆忙替换。

### AUD2-06：极端行列重排的复杂度风险（P3，性能）

位置：`apps/web/src/features/collaborative-sheet/adapters/univer-yjs-structure-adapter.ts:425`、`:436`、`:446`。

遍历 desired，重复 `current.indexOf` 和 `splice`，任意大量不连续/近似反转排列可能接近 O(n²)，还叠加原生行列 mutation 和公式引用转换。连续块移动已有合并、相同顺序有快速路径，普通输入和当前 SH-05 专项没有失败。

本次仅代码确认，没有运行超大任意排列压测。建议先采样正常/最坏重排，再决定维护索引或块计划；中等改动，稳定行列身份、并发移动/插入、跨表公式与隔离撤销不可破坏。

### 维护项（P3/观察，不是已证实功能故障）

1. **Node 支持范围声明不一致**：package.json 声明 Node >=20.0.0；实际运行/镜像采用 Node 24，启动及内部取消代码使用 `--env-file`、`AbortSignal.any` 等较新 API。建议将最低支持版本与真实测试矩阵对齐。没有证据表明当前 Node 24 出错。
2. **路线图局部过时**：`docs/development-roadmap.md:99` 仍称每个 Yjs update 单独事务，与当前有界批处理不完全一致；早期筛选转换边界与后续已完成描述并存。建议更新当前状态，不删除历史阶段记录。
3. **潜在未使用 barrel**：`apps/web/src/features/collaborative-sheet/index.ts` 不在 4 个入口的静态可达图内，可确认未来对外接入是否保留。不能推导其中 re-export 的实现模块都已废弃。
4. **冷启动资源体积**：生产大 chunk 约 3.2/3.94 MB，gzip 约 0.9/1.0 MB，构建有体积警告；已有懒加载和缓存。这是冷启动/网络优化观察，不是每次编辑全量下载，也不是本次功能失败。
5. **旧测试噪声**：部分模型测试 Yjs 警告可单独清理；不要借此改生产数据结构。

## 8. 图片地址、浏览器兼容与特殊处理复核

### 8.1 历史自定义协议解析 bug 没有回归

稳定引用继续由 `packages/shared/src/document-file-source.ts` 的固定格式正则解析，不用 `new URL()` 解析 `weaveoffice-file://文件ID/image.png`。

真实非安全 HTTP origin 探针执行项目代码，结果：

- `isSecureContext=false`；原生 `crypto.randomUUID` 为 undefined，`crypto.getRandomValues` 可用。
- 项目的 createUuidV4 连续产生 100 个有效且不重复 UUID。
- 大小写文件引用统一为小写 ID/扩展名；非法三斜杠返回无匹配。
- 进入显示前将稳定引用转成同源 `/api/v1/documents/.../files/...`，imageSourceType 为 URL。
- 同步/保存时相对和绝对同源 HTTP 地址均恢复原始 UUID 稳定引用；分享 token 不进入持久化 source。
- 真实导入、另一浏览器、刷新、导出图片链路亦通过。

这里只使用测试分享值，不涉及真实访问凭据。非安全 origin 是浏览器虚拟路由响应，不是内网 Windows 部署；因此结论是解析机制正确和本机 HTTP 环境通过，不是所有浏览器版本都已实机认证。

### 8.2 剩余 new URL 使用逐类确认

| 使用点 | 输入/用途 | 判断 |
| --- | --- | --- |
| `document-image-model.ts:101` | 对已 materialize 的普通 HTTP/相对 API 路径做 origin/path/query 比较 | try/catch；稳定自定义协议仍由正则解析，不同于历史误用 |
| `runtime-config.ts:75` | ws/wss 配置 URL 校验；相对路径另有正则 | 标准协议且限定 credentials/query/hash；不是图片自定义协议 |
| `DocumentSharesDialog.vue:93` | router 生成的分享路径与当前 HTTP origin 组合 | 标准 URL 构造；复制失败有手动选中回退 |
| `spreadsheet-initialization-performance.ts:85` | ResourceTiming 普通 URL 提取文件名 | 只影响性能日志，异常有回退 |
| Node 配置/请求解析 | MySQL/S3/内部 HTTP origin、WS 请求 query、import.meta 文件路径 | 在统一 Node 运行时且有限定；未发现用于浏览器稳定图片协议解析的新路径 |

浏览器自有代码没有直接调用 `URL.parse`、`URL.canParse`、`crypto.randomUUID()`。Node 侧 UUID 调用在服务/转换链路，不能误算为普通 HTTP 浏览器问题。`structuredClone` 在多处使用，本机 Chrome 验证通过；更老浏览器需明确最低版本，而不是假定所有历史浏览器都支持。

### 8.3 特殊兼容处理与补丁

| 处理 | 目的 | 本次判断 |
| --- | --- | --- |
| UUID 稳定文件引用/HTTP materialize | 脱离部署域名、避免 token 持久化、权限文件下载 | 正向/非安全 HTTP/刷新回归通过，应保留 |
| 单元格普通文本/富文本映射、硬换行处理 | 对齐原生编辑数据结构并保留显式换行 | 基准通过；原生排版变化边界仍存在，不做此前用户放弃的修复 |
| 真实公式与文本型公式外观区分 | 不把真正公式永久强制成字符串/文本格式 | 公式输入、双端和文件基准通过，未发现此前那类“清空后公式也不计算”的新回归 |
| 稀疏空白样式、行列默认样式/尺寸、合并边框 | 避免按巨大 used range 密集展开且保留可见格式 | 模型/真实文件样例通过；受转换预算限制，不无限展开 |
| Word 列表元数据预算/错误暂停 | 避免超限静默丢弃/部分文本误保存 | 前端、API、浏览器反例通过 |
| 原生文档只读编辑回放 | 允许远端更新，但禁止本地修改 | 真实/生产桌面及移动通过 |
| 原生菜单隐藏/移动 UI 模式 | 保持已确认菜单，不加入新功能 | 1.0.4 安装清单/可见菜单/移动回归通过 |
| 页眉页脚/表格 segment 模型补丁 | 保证连续输入、焦点和协同回放 | 快速输入和导出基准通过 |

5 个 postinstall 补丁完成了版本/源码保护、重复应用及相关回归校验：context-menu、document-segment-models、icon-ref、sheet-image-size、1.0.4-ui-scope。1.0.4 的图片补丁已收缩为初始化防护，不是继续覆盖已经修好的原生 resize 逻辑。升级时仍应重新验证补丁，不应宣称其跨未来版本自动安全。

## 9. 废弃功能和部署审查

静态 import/export 图：198 个生产 TS/Vue 文件中，193 个从 4 个入口可达。其余 5 个中：

- `apps/api/src/seed-local.ts`、`packages/database/src/check.ts` 是仍使用的 CLI；
- `apps/collaboration/src/types/y-leveldb.d.ts`、`apps/web/src/vite-env.d.ts` 是类型声明；
- 剩下 1 个是上文的表格 barrel 候选。

该图包含 type-only/barrel，不能证明符号级无死代码，也不能把所有非可达文件自动删除。

未发现需要继续清除的独立“浮动复选框组兼容”或取消的“Word 正文目录”实现。`toc:true` 是现用左侧大纲导航配置，不是撤销的正文目录功能。隐藏分隔符/表情菜单后，通用 Unicode、段落/section 序列化仍有导入导出用途，不应误删。旧 Base64 阅读、加法式 schema/迁移、明确开启的 LevelDB 模式各有用途；不视为整块废弃功能。

部署静态检查：Node 24 镜像、协作单副本/Recreate、端口/内部调用配置、API/WS 代理均有对应配置。Nginx 已是 110m 请求体上限，不存在旧 25m 对合法 100 MiB 版本上传的那条假设；API 代理 120 秒、转换任务默认 60 秒、客户端默认 70 秒，WS 代理 3600 秒。代理超时不能代替底层对象存储取消，AUD2-03 仍成立。

没有执行真实容器架构/镜像内容、K8s 重启/OOM、扩缩容、网络策略与多实例房间归属验收。协作多副本不是当前已支持的部署方式，不从静态配置推出高可用已验收。

## 10. 既有未修问题与明确排除范围

| 项目 | 本次结果 | 处理约束 |
| --- | --- | --- |
| REG-02 | 默认浏览器 A50 定位未滚动；生产测试早期 render 读取 DI 报错 | 历史已存在；用户暂缓，不扩修 |
| AUD-PRESENCE-01 | 静止远端选区在接收者编辑时不显示；内容同步正常 | 预期失败保留；用户暂缓 |
| REG-04/文件往返 | 6 个 DOCX 的正文/换行序列差异 | 已知表格空段落/高级转换边界；非本次新增 |
| 原生富文本排版 | 编辑普通字符串后折行位置/间距可能变化 | 用户已决定不修；不伪装为浏览器兼容缺陷 |
| 多个 Excel 浮动复选框/ActiveX | 未恢复自定义兼容 | 用户已取消，不计入回归缺失 |
| Word 正文目录、表情、分隔符入口及新 1.0.4 功能 | 不扩展菜单/新插件 | 按已确认产品范围保留 |
| 高级 Office 文件转换 | 任意复杂版式/多节/高级对象不承诺完全还原 | 只验收现用能力，不临时追加高级适配 |
| 单元格图片导出 | 仍按用户要求导出为定位在单元格内的浮动图片 | 不是 WPS 原生内嵌图片类型的承诺 |
| MySQL 保存故障时清空空房间 | 按用户批准：不主动踢人，暂停自动闲置断开；用户离开/关闭/断网使房间无人后释放 | 已知可能丢失未落库内存稿件，不作为新 bug |
| 服务端每单元格恶意 Yjs 权限隔离 | 不是当前产品强安全边界 | REST 导出全可见权限校验通过，不推导抗恶意自定义客户端 |
| 有效分享作为移除成员后的替代权限 | 明确允许的另一授权渠道 | 不是旧权限撤销失效 |
| 周期孤立对象清扫 | 仍是后续运维能力 | 容量维护边界，不擅自新增后台清扫功能 |

## 11. 后续修复建议与回归要求

| 次序 | 项目 | 修改复杂度 | 主要涉及点 | 修复后的最低回归 |
| --- | --- | --- | --- | --- |
| 1 | AUD2-01 | 小至中 | Word 全局快捷键/激活编辑器/预览焦点 | 当前正文不被预览/外围输入撤销；正常正文/表格/页眉输入及 Ctrl/Cmd 仍可撤销 |
| 2 | AUD2-02 | 小至中 | Word 初始化失败清理/异步取消 | 同步前/后失败都释放；页面切换/预览仍稳定；正常故障暂停不丢稿 |
| 3 | AUD2-03 | 中 | FileService、API/版本/转换图片回调、S3 取消 | 慢连接/慢 body/客户端取消不残留；正常大文件/图片/快照不误超时 |
| 4 | AUD2-04 | 中 | 持久化 drain/合并调度、总预算 | SQL 失败策略不变；慢 S3 不意外拖住 SQL；序号/快照/增量删除/恢复一致 |
| 5 | AUD2-05 | 中至较大 | Word 本地格式 reconcile/远端 diff | 全富文本/表格/segment/列表/IME/撤销 + 10k/100k/500k 基准 |
| 6 | AUD2-06 | 中 | 行列块重排/索引/公式转换 | 同块/交叉/离线冲突、跨表绝对引用、历史与稳定 ID |

以上仅建议，未实施。旧问题是否修复以及性能优化范围，需用户重新选择，不能借本次审计默认改动。

## 12. 执行记录与复跑入口

所有命令应使用已验证 Node 24。在受限环境中，需要允许本地浏览器、端口、MySQL/S3 访问。重复执行会创建新的隔离测试数据；不要执行 reset/migrate 来“准备”现有用户库。

| 分组 | 完成的命令/脚本 | 状态 |
| --- | --- | --- |
| 安装/补丁 | `verify:univer-installation`、`verify:univer-patches` | Astra/主线程结果回收；38 个 OSS 包、327 命令导出、85 事件、5 补丁检查 |
| 前端模型 10 组 | `verify:model`、`verify:document-model`、`verify:worksheet`、`verify:dimension-moves`、`verify:lifecycle`、`verify:spreadsheet-readonly-copy`、`verify:spreadsheet-permission-selection`、`verify:spreadsheet-performance`、`verify:editor-caches`、`verify:version-controls` | 已确认通过，复用 |
| 文件/对象正向 | `verify:spreadsheet-import`、`verify:spreadsheet-export`、`verify:spreadsheet-dates`、`verify:document-import`、`verify:document-export`、`verify:imports`、`verify:files:integration`、`verify:object-storage` | 已确认通过，复用 |
| 协作补完 | `verify:collaboration`、`verify:persistence`、`verify:access-refresh`、`verify:editor-queue-optimization`、`verify:collaboration-metrics`、`verify:snapshot-migration` | 通过；snapshot-migration 使用测试模型，不迁移用户库 |
| API/转换补完 | `verify:conversion`、`verify:api`、`verify:files`、`verify:document-lists` | 通过；转换组含导出确认/API admission |
| 真实数据库补完 | `verify:database`、`verify:documents`、`verify:document-member-batch`、`verify:shares`、`verify:no-foreign-keys`、`verify:document-versions`、`verify:authentication`、`verify:mysql-persistence` | 8/8 退出 0；单独日志保存 |
| 未列入 npm 的前端脚本 | `node --import tsx apps/web/test/verify-editor-ui-mode.ts`、`node --import tsx apps/web/test/verify-spreadsheet-awareness.ts` | 通过 |
| 默认浏览器 | `node_modules/.bin/playwright test --reporter=line,json` | 回收原命令，120 项，详见第 4 节 |
| 真实四服务 | `WEAVE_AUTH_E2E=true node_modules/.bin/playwright test --config playwright.detail-regression.config.ts --reporter=line,json` | 5/5 |
| 权限 UI | `node_modules/.bin/playwright test --config playwright.access.config.ts --reporter=line,json` | 4/4 |
| 生产资源 | 先 `VITE_ENABLE_E2E_DRIVER=true npm run build`，再 `playwright test --config playwright.mobile-production.config.ts` | 9/10，既有早期就绪边界 |
| 文件语料 | `DETAIL_REGRESSION_OUTPUT_DIR=test-results/audit-2026-10-13/corpus node --import tsx scripts/detail-regression/verify-file-corpus.ts` | 31 文件，25 无差异/6 既有 DOCX 差异 |
| 临时补测 | `/private/tmp/ceb-audit-probes-2026-10-13/` 的 audit/http Playwright；platform 独立配置；storage-timeout、compaction-backlog、performance 探针 | 证据值已收录 JSON；脚本临时，不属于源代码更改 |
| 正常发布构建 | 最后重新执行 `npm run build` | 前后端 typecheck、Vite build 通过，未保留 E2E driver 发布配置 |

本机原始 JSON：`browser.json`、`real-stack.json`、`access.json`、`production.json`、`platform.json`、`corpus/file-corpus.json`、`remaining/results.json`、`file-storage-timeout.json`、`compaction-backlog.json`、`word-model-performance.json`、`source-inventory.json`。新增反例/http JSON 因外部配置目录解析保存在临时 probes 目录中，其关键结果已复制入项目结果摘要。

关联历史依据：[2026-10-03 代码审计](editor-code-audit-2026-10-03.md)、[2026-10-07 协同可见性审计](collaboration-visibility-audit-2026-10-07.md)、[Univer 1.0.4 升级验收](univer-1.0.4-upgrade.md)。历史已通过项目并非自动算入本次；本报告明确标识了实际复测、复用和未验证范围。

## 13. 审计后修复进展

2026-10-13：用户选择 AUD2-01 A、AUD2-02 A、AUD2-03 A，实施和验收另见
[修复记录](office-aud2-01-03-fixes.md)。AUD2-01/02 对应反例已修复；AUD2-03 仅增加 SDK
连接/请求超时，响应体总超时与端到端取消仍是边界。AUD2-04/05/06 未修改。
以上审计证据和原始结果摘要保持原基线，不回写为“修复后全部通过”。
