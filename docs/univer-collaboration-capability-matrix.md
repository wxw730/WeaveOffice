# Univer 表格协同能力矩阵

## 1. 范围与维护规则

本文档对应项目锁定的 Univer OSS `1.3.0`，覆盖当前实际安装的表格相关包：

- `@univerjs/core`
- `@univerjs/sheets`
- `@univerjs/sheets-ui`
- `@univerjs/sheets-filter`
- `@univerjs/sheets-filter-ui`
- `@univerjs/sheets-formula`
- `@univerjs/sheets-formula-ui`
- `@univerjs/sheets-note`
- `@univerjs/sheets-note-ui`
- `@univerjs/sheets-numfmt`
- `@univerjs/sheets-numfmt-ui`
- `@univerjs/sheets-sort`
- `@univerjs/sheets-sort-ui`
- `@univerjs/data-validation`
- `@univerjs/sheets-data-validation`
- `@univerjs/sheets-data-validation-ui`
- `@univerjs/sheets-conditional-formatting`
- `@univerjs/sheets-conditional-formatting-ui`

文末原始 API 清单由 `scripts/verify-univer-capability-inventory.mjs` 从已安装包的公开类型入口和 Facade 事件声明中提取。升级 Univer 后必须重新生成并人工评审能力矩阵，不能只更新版本号。

状态含义：

- `已支持`：已有 Univer ⇄ Yjs 双向适配器和至少模型级验证。
- `部分支持`：主要数据路径已接入，但存在未覆盖的命令变体或自动化验证缺口。
- `未支持`：当前仍是单客户端本地状态。
- `保持本地`：产品设计上不应进入持久化 Yjs 数据。
- `Awareness`：只同步在线临时状态，不持久化。

## 2. 事件和命令的接入原则

1. UI Command 不是协同协议。工具栏、快捷键、右键菜单和 Facade API 最终可能落到同一个底层 mutation，适配器优先监听 mutation 或归一化后的 Facade 事件。
2. `SheetValueChanged` 负责捕获值、公式、粘贴和大部分单元格样式的最终数据；Univer 1.x 的数字格式不会触发该事件，因此额外监听 `SetNumfmtMutation` / `RemoveNumfmtMutation`，并仍将最终结果归一化到完整单元格数据。
3. `CommandExecuted` 负责捕获行列、合并、尺寸、工作表和配置等非单元格 mutation。
4. 远端落地使用 Univer mutation，并带 `onlyLocal`；适配器同时使用 Yjs transaction origin 和应用计数阻断事件回环。
5. 公式只同步表达式，计算结果、错误值和结果类型由各客户端本地派生。
6. 选区、当前工作表和以后增加的编辑光标使用 Awareness；滚动、缩放、悬停和菜单状态保持本地。
7. 权限不能只依靠 `Before*` 事件取消操作，生产环境必须在服务端校验 WebSocket 写入权限。
8. 远端新增工作表使用 `fromCollab` 落地，只增加标签而不改变接收端当前工作表；活动工作表属于各客户端自己的 Awareness 状态。
9. Schema 版本号只作为迁移完成标记；每次加载仍需幂等校验当前附加结构。新增结构必须复用
   `packages/shared` 的初始化/自愈入口，并遵循 `docs/spreadsheet-schema-migration-rules.md`。

### 1.1.0 / 1.2.0 新增能力的产品范围

- `SetWorkbookCalculationSettingsCommand` / `SetWorkbookCalculationSettingsMutation` 是上游新增导出，
  **未接入协同/文件转换**；“公式 → 计算选项”使用官方菜单配置隐藏，迭代计算保持原生默认关闭。
- `textLineGap` 是表格插件初始化选项，不是单元格样式；本项目不设置，保持原生默认 `0`。
- Word 原生“视图 → 缩放 / 全屏”已开放；两者是当前浏览器的视图状态，不同步给其他编辑者，
  不写入 Yjs 或导出文档。其余既有功能范围和主动隐藏的入口不变。
- 1.2.0 继续使用 Traditional 文档模式，不新增 Modern 标题折叠及相关菜单；
  现有大纲侧栏继续保留。表格公开命令/Facade 事件清单与 1.1.0 相同，
  上游公式、填充和图片布局内部修复仍需专项回归，不能据此直接判定兼容。

### 1.3.0 条件格式与界面范围

- 开放原生“数据 → 条件格式 → 管理条件格式 → 点击规则”编辑器的“如果为真则停止”；
  新建高亮、排名、公式规则也可配置。数据条、色阶、图标集不提供此选项，遵循原生范围。
- 沿用既有 `stopIfTrue` 字段、规则优先级和稳定行列锚点；只同步规则配置，
  各客户端本地计算显示结果，不把条件格式生成的样式写入共享单元格。
- 规则按优先级处理；命中的规则勾选后，不再叠加后续规则，即使该命中规则的样式为空。
  没有命中时不停止。设置支持协同、撤销/重做、刷新及完整 Yjs 版本存档。
- XLSX 条件格式导入/导出仍未映射，不因 UI 开关可用而宣称规则能随 XLSX 无损往返。
- 保持原有功能入口范围；窄桌面工具栏原生“更多”收纳属于上游布局优化，不开放此前隐藏功能。
  Traditional、大纲、Word 缩放/全屏、行间距默认 0、关闭迭代计算等原产品选择不变。

## 3. Facade 事件路由

| 事件组 | 用途 | 协同策略 | 当前状态 |
|---|---|---|---|
| `BeforeCommandExecute` | 识别命令来源、公式派生结果及单元格软锁预检 | 不直接写 Yjs，不替代服务端鉴权 | 已用于来源过滤及前端占用拦截 |
| `CommandExecuted` | 捕获底层 mutation | 按 mutation 路由到对应适配器 | 已支持部分持久化操作 |
| `SheetValueChanged` | 值、公式、清空、粘贴及大部分单元格样式最终结果 | 写入稀疏 `cells`；数字格式由专用 mutation 补充捕获 | 已支持 |
| `SheetBeforeRangeSort`、`SheetRangeSorted` | 排序生命周期通知 | UI/业务监听；协同源使用底层 `ReorderRangeMutation` | 已支持 |
| `SheetBeforeRangeFilter*`、`SheetRangeFilter*` | 筛选生命周期通知 | UI/业务监听；协同源使用底层 filter mutations | 已支持 |
| `BeforeSheetNote*`、`SheetNote*` | 批注增删改及弹层显示通知 | 内容变更写入 `sheet.notes`；弹层显示状态保持本地 | 已支持 |
| `SheetDataValidationChanged` 及 `BeforeSheetDataValidation*` | 数据验证规则增删改与前置通知 | 协同源使用底层 data-validation mutations；前置事件保留给 UI | 已支持 |
| Conditional Formatting rule model | 条件格式规则增删改和优先级变化 | 监听原生规则模型；远端使用 conditional-formatting mutations 回放 | 已支持 |
| `ActiveSheetChanged` | 当前工作表 | Awareness | 已支持 |
| `SelectionChanged` | 当前选区 | Awareness | 已支持 |
| `SheetCreated/Deleted/Moved/NameChanged` | 工作表生命周期通知 | 当前使用底层 mutation，事件仅用于业务 UI | mutation 已支持 |
| `SheetTabColorChanged/SheetHideChanged` | 工作表颜色与显隐通知 | 捕获底层 mutation，写入 `sheet.config` | 已支持 |
| `GridlineChanged` | 网格线配置通知 | 共享/本地边界另行确认 | 未支持 |
| `BeforeSheet*`、`BeforeGridline*` | 可取消的前置钩子 | 未来本地体验和权限提示 | 未支持服务端权限 |
| `BeforeUndo/Undo/BeforeRedo/Redo` | 本地撤销生命周期 | 未提交草稿走原生历史；已提交内容走当前客户端 Yjs 历史；远端存在编辑占用时保守等待；个人筛选仍保留原生历史路由 | 已支持 |
| `WorkbookCreated/Disposed`、`LifeCycleChanged` | 实例生命周期 | 由独立生命周期服务统一初始化、取消和逆序释放，不作为文档内容 | 已支持 |
| `BeforeSheetEditStart/End`、`SheetEditStarted/Ended` | 编辑占用及本地软锁 | Awareness 的 `editingCell`；不共享逐字符草稿 | 已支持前端软锁，非服务端强锁 |
| Clipboard 事件 | 剪贴板交互 | 不同步剪贴板，只同步粘贴后的单元格 | 已按最终单元格处理 |
| Cell/Header/Drag/Drop 事件 | 指针和拖放交互 | 保持本地；业务上传另行处理 | 保持本地 |
| Scroll/Zoom 事件 | 视口状态 | 保持本地 | 保持本地 |
| `SheetSkeletonChanged` | 渲染骨架失效通知 | 不作为协同源 | 保持本地 |

## 4. 持久化能力矩阵

| 能力 | 主要 Univer API | Yjs 落点 | 当前状态 | 后续工作 |
|---|---|---|---|---|
| 单元格值、公式、清空、批量粘贴 | `SetRangeValuesMutation`、`SheetValueChanged` | `sheet.cells` | 已支持 | 已覆盖双客户端值、键盘编辑、公式及 `#VALUE!` 错误恢复浏览器回归；继续增加粘贴回归 |
| 查找与替换 | find-replace 原生面板、快捷键、`SheetReplaceCommand` / `SetRangeValuesCommand` | 查找条件、匹配高亮和面板状态保持本地；替换后的最终单元格进入 `sheet.cells` | 已支持 | `Ctrl/Command+F` 查找、`Ctrl+H` 替换，支持当前工作表/工作簿、按值/公式、大小写和整格匹配；替换复用原生权限校验、撤销批处理及现有单元格协同链路 |
| 公式计算结果和错误值 | formula calculation result | 不持久化 | 已支持 | 已覆盖两端公式计算；继续增加 `#VALUE!` 等回归 |
| 字体、颜色、边框、对齐、换行 | `SetStyleCommand` 及样式命令 | `cell.s` 内联样式 | 已支持 | 增加真实浏览器视觉回归 |
| 数字、货币、百分比格式 | `SetNumfmtMutation`、`RemoveNumfmtMutation`、数字格式命令 | `cell.s.n` | 已支持 | 已覆盖格式下拉、百分比、货币、增加/减少小数位的双客户端同步、撤销重做及刷新恢复 |
| 自动填充、范围拖动、复杂复制 | 原生 fill/copy/move commands 与 clipboard hooks | 最终 `sheet.cells` 与附带原生规则 | 本次专项已支持 | 已验收 COPY/SERIES/ONLY_FORMAT/NO_FORMAT、重叠拖动、跨表复制/剪切、选择性粘贴及保护/只读；具体原生边界见专项验收文档 |
| 区域和整行排序 | sheets-sort commands / `ReorderRangeMutation` | 一个事务内的最终 `sheet.cells` | 已支持 | 已覆盖升降序、标题行、公式相对引用校正、货币格式、刷新、协同安全撤销重做及离线并发收敛；首版不对 `rowOrder` 做 CRDT move |
| 共享筛选 | sheets-filter model / filter mutations | `sheet.sharedFilter`：稳定范围锚点及按 columnId 拆分的条件 Map | 已支持 | 已覆盖同步、刷新、撤销重做、远端值重算、结构变化、离线不同列条件合并和手动隐藏隔离；派生隐藏行不持久化；XLSX 支持可表达条件并对降级返回警告 |
| 个人筛选视图 | sheets-filter sync switch / Univer 本地 FilterModel | 不进入公共 Y.Doc | 已支持（会话级） | 原生开关默认共享；关闭后范围与条件仅在本客户端生效、支持本地撤销重做，重新共享或刷新时恢复最新共享状态；跨刷新/跨设备持久化仍预留 |
| 单元格批注 | sheets-note model / mutations | 稳定行列 ID 锚定的 `sheet.notes` | 已支持 | 原生右键菜单和批注弹层负责交互；同步正文、尺寸、作者及创建/更新时间，显示/隐藏弹层保持本地；已预留稳定 noteId，回复、提及、解决状态和附件后续扩展；XLSX 保留正文并警告不能无损保留的元数据 |
| 数据验证（数字、整数、文本长度、日期、复选框、固定单选/多选） | data-validation model / add-update-remove mutations | `sheet.dataValidations`：rule uid 与稳定行列 ID 范围 | 已支持 | Schema v11；使用原生面板和控件，规则与值分离同步；插入删除行列后稳定重定位。XLSX 标准规则可映射，复选框与多选按保留值优先降级并警告 |
| 条件格式（值/文本/日期/重复值/公式高亮、色阶、数据条、图标集） | conditional-formatting rule model / add-set-delete-move mutations | `sheet.conditionalFormats`：cfId、优先级、原生规则配置与稳定行列 ID 范围 | 已支持 | Schema v12；只同步规则，不逐格同步派生样式；插入删除行列后稳定重定位，规则优先级随文档协同。手动版本快照完整保留；XLSX 导入导出映射待后续专项实现 |
| 插入、删除行列 | `InsertRowMutation`、`RemoveRowMutation`、`InsertColMutation`、`RemoveColMutation` | `rowOrder`、`columnOrder` | 已支持 | 已覆盖双客户端离线同位置行列插入、删除、重连收敛及公式引用浏览器回归 |
| 移动行列 | `MoveRowsMutation`、`MoveColsMutation` | Schema v13 稳定 ID 成员及 `rowPositions/columnPositions` | 已支持 | 同 ID 并发移动不重复；已覆盖不同维度并发、插入/删除组合、同表/跨表公式、元数据、撤销和刷新 |
| 行高、列宽 | row-height / row-auto-height / col-width mutations | `rows`、`columns` | 已支持 | `h + ia=0` 保存固定行高，`ah + ia` 保存文字换行、富文本和单元格图片产生的自动行高；已覆盖自动换行双客户端同步与刷新恢复，以及鼠标缩放列宽不改变固定行高的回归；继续增加自动列宽回归 |
| 隐藏、取消隐藏行列 | hidden / visible mutations | `rows[rowId].hd`、`columns[columnId].hd` | 已支持 | 已覆盖隐藏、显示及结构变化后的双客户端浏览器回归 |
| 合并、取消合并 | merge mutations | `sheet.merges` | 已支持 | 已覆盖结构变化后的合并、取消合并双客户端浏览器回归；继续增加并发交叉合并策略测试 |
| 新增、删除、重命名、排序工作表 | sheet mutations | `sheets`、`sheetOrder`、`sheet.meta` | 已支持 | 已覆盖双客户端新增、删除、重命名、排序、独立当前表焦点及刷新恢复浏览器回归 |
| 工作表复制 | `CopySheetCommand` | 新工作表及稀疏内容/附带规则 | 本次专项已支持 | 已验证图片、合并、批注、筛选、验证、条件格式和公式；超大整工作簿复制容量另验 |
| 工作表隐藏、Tab 颜色 | hide/tab-color mutations | `sheet.config` | 已支持 | 并发隐藏保证可见表，先显示再隐藏回放；配置撤销重做、刷新及 XLSX 映射已验证 |
| 冻结、取消冻结行列 | `SetFrozenMutation` | `sheet.freeze` 稳定行列 ID 锚点 | 已支持 | 已覆盖结构变化、取消冻结和刷新恢复的双客户端浏览器回归 |
| 网格线、默认样式、RTL、表头尺寸 | worksheet config mutations | `sheet.config` | 未支持 | 明确共享配置与本地视图边界 |
| 工作簿名称 | `SetWorkbookNameMutation` | `workbookMeta` | 未支持 | 接入文档业务层后实现 |
| 定义名称 | defined-name commands | 独立 Yjs map | 未支持 | 公式阶段扩展 |
| 范围自定义元数据、主题样式 | metadata/theme mutations | 独立 map 或 `sheet.config` | 未支持 | 按业务需要实现 |
| 工作表/范围保护 | Univer 原生 protection commands/models | `sheet.permissionRules` 稳定范围、独立查看/编辑主体与查看模式 | 已支持（客户端协同） | 原生面板、规则与高亮保持不变，仅用官方扩展点接入自定义分组选人；编辑自动包含查看且名单互斥。工作表与范围规则可协同并刷新恢复，服务端范围校验仍是后续安全增强 |
| Checkbox、文本分列 | checkbox/text-to-column commands | 最终单元格 | 部分支持 | 增加专项回归 |
| Undo/Redo | `UndoCommand`、`RedoCommand` | 当前客户端 origin 的 `Y.UndoManager` | 已支持 | 增加真实浏览器长序列回归 |

## 5. Awareness 与本地能力矩阵

| 能力 | 主要 API / 事件 | 策略 | 当前状态 |
|---|---|---|---|
| 在线用户 | y-websocket Awareness | 每个窗口保留独立 Awareness 连接，展示人数按登录用户 `userId` 去重 | 已支持 |
| 当前工作表 | `ActiveSheetChanged` | Awareness | 已支持 |
| 选区 | `SelectionChanged` | Awareness；渲染时按当前工作表边界裁剪过期范围 | 已支持 |
| 正在编辑的单元格 | edit lifecycle events / command / clipboard hooks | Awareness 临时占用；正常在线入口阻挡重叠写入，结构和整格历史保守等待；断线不保证互斥 | 已支持前端软锁，详见[实现边界](./spreadsheet-cell-edit-soft-lock.md) |
| 剪贴板内容 | clipboard events | 保持本地 | 符合设计 |
| 滚动位置和缩放比例 | scroll/zoom events | 保持本地 | 符合设计 |
| Hover、pointer、菜单、侧边栏 | UI events/operations | 保持本地 | 符合设计 |
| 本地编辑器显示状态 | edit operations | 保持本地 | 符合设计 |

## 6. 当前适配器覆盖

| 适配器 | 负责范围 |
|---|---|
| `UniverYjsAdapter` | 单元格值、公式、清空、批量范围和内联样式；原生替换命令产生的最终单元格结果也复用该链路，不为查找面板新增共享状态 |
| `UniverYjsDimensionAdapter` | 固定行高、内容/图片自动撑高状态和列宽 |
| `UniverYjsStructureAdapter` | 插入、删除和移动行列；结构先于单元格回放，移动公式引用校正 |
| `UniverYjsSortAdapter` | 捕获成功的范围排序、校正随行移动的相对公式，并将最终单元格状态作为一个 Yjs 事务提交 |
| `UniverYjsFilterAdapter` | 同步共享筛选范围和列条件；个人模式阻断双向 Yjs 筛选回放；切回共享时恢复最新公共状态；触发远端值变化后的本地重算，并保持手动隐藏独立 |
| `UniverYjsNoteAdapter` | 捕获 Univer 原生批注增删改，按稳定行列 ID 同步正文、尺寸与作者时间；结构变化后重定位，并保持弹层显示状态仅在本地 |
| `UniverYjsDataValidationAdapter` | 监听 Univer 原生规则模型，将规则增删改写入稳定 ID Yjs Map；远端通过原生 mutation 增量回放，结构变化后重定位且阻断回环 |
| `UniverYjsConditionalFormattingAdapter` | 监听 Univer 原生条件格式规则模型，将规则配置、优先级和稳定范围写入 Yjs；远端使用原生 mutation 重建规则顺序，由各客户端本地计算派生样式 |
| `UniverYjsPermissionAdapter` | 双向镜像 Yjs 稳定规则与 Univer 原生工作表/范围保护模型；不拦截、不替换原生管理面板，只为官方用户选择扩展点提供应用成员与权限数据 |
| `UniverYjsVisibilityAdapter` | 隐藏和取消隐藏行列 |
| `UniverYjsFreezeAdapter` | 冻结和取消冻结行列；结构变化后按稳定 ID 还原坐标 |
| `UniverYjsMergeAdapter` | 合并和取消合并 |
| `UniverYjsWorksheetAdapter` | 工作表新增、删除、重命名、顺序、显隐与标签颜色 |
| `UniverYjsUndoRedoAdapter` | 将协同操作的撤销重做路由到当前客户端的 Yjs 历史；个人筛选模式保留 Univer 本地撤销重做，并隔离两种历史栈 |
| `UniverAwarenessAdapter` | 当前工作表、选区和远端选区显示；右下角同色用户名短暂显示并渐隐，重绘不重启；悬停选区可恢复并保持，移开渐隐；随原生绘制组重建/清理；结构变化后裁剪越界的过期远端选区 |
| `UniverCellEditLockAdapter` | Awareness 临时单元格/合并范围占用；正常编辑及批量入口预检，同时抢占取消、退出释放与重连检查；不是服务端权限或强锁 |
| `WebsocketCollaborationSession` | 自动重连、可控断开与重连、离线 `Y.Doc` 修改补同步和会话销毁 |
| `CollaborativeSpreadsheetLifecycle` | 原子化创建 WebSocket/Y.Doc 与 Univer，会话取消、刷新/路由退出和幂等清理 |

## 7. 实施优先级

1. P0：服务端文档持久化设计与实现；本地协作 MVP 的持续批量写入、循环写入检测、工作表生命周期、合并、冻结、隐藏、尺寸、Canvas 鼠标、键盘、公式错误值及行列离线并发均已覆盖。
2. P0：补充持久化后的服务重启、文档恢复与数据损坏保护测试。
3. P1：排序、共享/个人筛选、批注、验证、条件格式、查找替换及移动行列、显隐/Tab 颜色已接入；填充/范围拖动/复制完成本次专项。
4. P1：网格线和其他共享配置继续按用户选择开发；本次记录见 [协同补齐专项验收](./collaboration-completion-acceptance.md)。
5. P1：定义名称、范围元数据和大工作表复制。
6. P2：保护与权限；必须和服务端鉴权一起实施。
7. Local/Awareness：滚动和缩放保持本地；编辑单元格占用已进入 Awareness，不持久化，不同步未提交草稿。

## 8. 公开 API 原始清单

下面的区块是机器校验区，不要手工调整排序。

<!-- generated-univer-api-inventory:start -->
Inventory version: Univer OSS 1.3.0; 329 public command-like exports; 85 facade events.

### @univerjs/core

Commands / mutations / operations (3):

```text
NilCommand
RedoCommand
UndoCommand
```

Facade events (9):

```text
BeforeCommandExecute
BeforeRedo
BeforeUndo
CommandExecuted
DocCreated
DocDisposed
LifeCycleChanged
Redo
Undo
```

### @univerjs/data-validation

Commands / mutations / operations (3):

```text
AddDataValidationMutation
RemoveDataValidationMutation
UpdateDataValidationMutation
```

Facade events (0):

```text
(none)
```

### @univerjs/find-replace

Commands / mutations / operations (7):

```text
CloseFindDialogOperation
GoToNextMatchOperation
GoToPreviousMatchOperation
OpenFindDialogOperation
OpenReplaceDialogOperation
ReplaceAllMatchesCommand
ReplaceCurrentMatchCommand
```

Facade events (0):

```text
(none)
```

### @univerjs/sheets

Commands / mutations / operations (172):

```text
AddRangeProtectionCommand
AddRangeProtectionMutation
AddRangeThemeMutation
AddWorksheetMergeAllCommand
AddWorksheetMergeCommand
AddWorksheetMergeHorizontalCommand
AddWorksheetMergeMutation
AddWorksheetMergeVerticalCommand
AddWorksheetProtectionCommand
AddWorksheetProtectionMutation
AppendRowCommand
AutoClearContentCommand
AutoFillCommand
CancelFrozenCommand
CancelMarkDirtyRowAutoHeightOperation
ClearSelectionAllCommand
ClearSelectionContentCommand
ClearSelectionFormatCommand
CopySheetCommand
CopyWorksheetEndMutation
DeleteRangeMoveLeftCommand
DeleteRangeMoveUpCommand
DeleteRangeProtectionCommand
DeleteRangeProtectionMutation
DeleteWorksheetProtectionCommand
DeleteWorksheetProtectionMutation
DeleteWorksheetRangeThemeStyleCommand
DeleteWorksheetRangeThemeStyleMutation
DeltaColumnWidthCommand
DeltaRowHeightCommand
EmptyMutation
InsertColAfterCommand
InsertColBeforeCommand
InsertColByRangeCommand
InsertColCommand
InsertColMutation
InsertDefinedNameCommand
InsertMultiColsLeftCommand
InsertMultiColsRightCommand
InsertMultiRowsAboveCommand
InsertMultiRowsAfterCommand
InsertRangeMoveDownCommand
InsertRangeMoveRightCommand
InsertRowAfterCommand
InsertRowBeforeCommand
InsertRowByRangeCommand
InsertRowCommand
InsertRowMutation
InsertSheetCommand
InsertSheetMutation
MarkDirtyFilterChangeMutation
MarkDirtyRowAutoHeightOperation
MoveColsCommand
MoveColsMutation
MoveRangeCommand
MoveRangeMutation
MoveRowsCommand
MoveRowsMutation
RefillCommand
RegisterWorksheetRangeThemeStyleCommand
RegisterWorksheetRangeThemeStyleMutation
RemoveColByRangeCommand
RemoveColCommand
RemoveColMutation
RemoveDefinedNameCommand
RemoveNumfmtMutation
RemoveRangeThemeMutation
RemoveRowByRangeCommand
RemoveRowCommand
RemoveRowMutation
RemoveSheetCommand
RemoveSheetMutation
RemoveWorksheetMergeCommand
RemoveWorksheetMergeMutation
ReorderRangeCommand
ReorderRangeMutation
ResetBackgroundColorCommand
ResetTextColorCommand
ScrollToCellOperation
SelectRangeCommand
SetBackgroundColorCommand
SetBoldCommand
SetBorderBasicCommand
SetBorderColorCommand
SetBorderCommand
SetBorderPositionCommand
SetBorderStyleCommand
SetColDataCommand
SetColDataMutation
SetColHiddenCommand
SetColHiddenMutation
SetColVisibleMutation
SetColWidthCommand
SetDefinedNameCommand
SetFontFamilyCommand
SetFontSizeCommand
SetFrozenCommand
SetFrozenMutation
SetGridlinesColorCommand
SetGridlinesColorMutation
SetHorizontalTextAlignCommand
SetItalicCommand
SetNumfmtMutation
SetOverlineCommand
SetProtectionCommand
SetRangeCustomMetadataCommand
SetRangeProtectionMutation
SetRangeThemeMutation
SetRangeValuesCommand
SetRangeValuesMutation
SetRowDataCommand
SetRowDataMutation
SetRowHeightCommand
SetRowHiddenCommand
SetRowHiddenMutation
SetRowVisibleMutation
SetSelectedColsVisibleCommand
SetSelectedRowsVisibleCommand
SetSelectionsOperation
SetShrinkToFitCommand
SetSpecificColsVisibleCommand
SetSpecificRowsVisibleCommand
SetStrikeThroughCommand
SetStyleCommand
SetTabColorCommand
SetTabColorMutation
SetTextColorCommand
SetTextRotationCommand
SetTextWrapCommand
SetUnderlineCommand
SetVerticalTextAlignCommand
SetWorkbookCalculationSettingsCommand
SetWorkbookCalculationSettingsMutation
SetWorkbookNameCommand
SetWorkbookNameMutation
SetWorksheetActivateCommand
SetWorksheetActiveOperation
SetWorksheetColWidthMutation
SetWorksheetColumnCountCommand
SetWorksheetColumnCountMutation
SetWorksheetDefaultStyleCommand
SetWorksheetDefaultStyleMutation
SetWorksheetHideCommand
SetWorksheetHideMutation
SetWorksheetNameCommand
SetWorksheetNameMutation
SetWorksheetOrderCommand
SetWorksheetOrderMutation
SetWorksheetPermissionPointsCommand
SetWorksheetPermissionPointsMutation
SetWorksheetProtectionCommand
SetWorksheetProtectionMutation
SetWorksheetRangeThemeStyleCommand
SetWorksheetRangeThemeStyleMutation
SetWorksheetRightToLeftCommand
SetWorksheetRightToLeftMutation
SetWorksheetRowAutoHeightMutation
SetWorksheetRowCountCommand
SetWorksheetRowCountMutation
SetWorksheetRowHeightMutation
SetWorksheetRowIsAutoHeightCommand
SetWorksheetRowIsAutoHeightMutation
SetWorksheetShowCommand
SheetCopyDownCommand
SheetCopyRightCommand
SplitTextToColumnsCommand
TextToNumberCommand
ToggleCellCheckboxCommand
ToggleGridlinesCommand
ToggleGridlinesMutation
UnregisterWorksheetRangeThemeStyleCommand
UnregisterWorksheetRangeThemeStyleMutation
```

Facade events (20):

```text
ActiveSheetChanged
BeforeActiveSheetChange
BeforeGridlineColorChange
BeforeGridlineEnableChange
BeforeSheetCreate
BeforeSheetDelete
BeforeSheetHideChange
BeforeSheetMove
BeforeSheetNameChange
BeforeSheetTabColorChange
GridlineChanged
SheetCreated
SheetDeleted
SheetHideChanged
SheetMoved
SheetNameChanged
SheetTabColorChanged
SheetValueChanged
WorkbookCreated
WorkbookDisposed
```

### @univerjs/sheets-data-validation

Commands / mutations / operations (7):

```text
AddSheetDataValidationCommand
ClearRangeDataValidationCommand
RemoveSheetAllDataValidationCommand
RemoveSheetDataValidationCommand
UpdateSheetDataValidationOptionsCommand
UpdateSheetDataValidationRangeCommand
UpdateSheetDataValidationSettingCommand
```

Facade events (8):

```text
BeforeSheetDataValidationAdd
BeforeSheetDataValidationCriteriaUpdate
BeforeSheetDataValidationDelete
BeforeSheetDataValidationDeleteAll
BeforeSheetDataValidationOptionsUpdate
BeforeSheetDataValidationRangeUpdate
SheetDataValidationChanged
SheetDataValidatorStatusChanged
```

### @univerjs/sheets-data-validation-ui

Commands / mutations / operations (0):

```text
(none)
```

Facade events (0):

```text
(none)
```

### @univerjs/sheets-conditional-formatting

Commands / mutations / operations (10):

```text
AddCfCommand
AddConditionalRuleMutation
ClearRangeCfCommand
ClearWorksheetCfCommand
DeleteCfCommand
DeleteConditionalRuleMutation
MoveCfCommand
MoveConditionalRuleMutation
SetCfCommand
SetConditionalRuleMutation
```

Facade events (0):

```text
(none)
```

### @univerjs/sheets-conditional-formatting-ui

Commands / mutations / operations (10):

```text
AddAverageCfCommand
AddColorScaleConditionalRuleCommand
AddDataBarConditionalRuleCommand
AddDuplicateValuesCfCommand
AddIconSetConditionalRuleCommand
AddNumberCfCommand
AddRankCfCommand
AddTextCfCommand
AddTimePeriodCfCommand
AddUniqueValuesCfCommand
```

Facade events (0):

```text
(none)
```

### @univerjs/sheets-ui

Commands / mutations / operations (72):

```text
AddRangeProtectionFromContextMenuCommand
AddRangeProtectionFromSheetBarCommand
AddRangeProtectionFromToolbarCommand
ApplyFormatPainterCommand
ChangeSheetProtectionFromSheetBarCommand
ChangeZoomRatioCommand
DeleteRangeMoveLeftConfirmCommand
DeleteRangeMoveUpConfirmCommand
DeleteRangeProtectionFromContextMenuCommand
DeleteWorksheetProtectionFormSheetBarCommand
ExpandSelectionCommand
HideColConfirmCommand
HideRowConfirmCommand
InsertRangeMoveDownConfirmCommand
InsertRangeMoveRightConfirmCommand
MoveSelectionCommand
MoveSelectionEnterAndTabCommand
RemoveColConfirmCommand
RemoveRowConfirmCommand
RemoveSheetConfirmCommand
RenameSheetOperation
ResetRangeTextColorCommand
ResetScrollCommand
ScrollCommand
ScrollToCellCommand
ScrollToRangeOperation
SelectAllCommand
SetActivateCellEditOperation
SetCellEditVisibleArrowOperation
SetCellEditVisibleOperation
SetCellEditVisibleWithF2Operation
SetColumnFrozenCommand
SetColumnHeaderHeightCommand
SetFirstColumnFrozenCommand
SetFirstRowFrozenCommand
SetFormatPainterOperation
SetInfiniteFormatPainterCommand
SetOnceFormatPainterCommand
SetRangeBoldCommand
SetRangeFontDecreaseCommand
SetRangeFontFamilyCommand
SetRangeFontIncreaseCommand
SetRangeFontSizeCommand
SetRangeItalicCommand
SetRangeProtectionFromContextMenuCommand
SetRangeStrickThroughCommand
SetRangeSubscriptCommand
SetRangeSuperscriptCommand
SetRangeTextColorCommand
SetRangeUnderlineCommand
SetRowFrozenCommand
SetRowHeaderWidthCommand
SetScrollOperation
SetScrollRelativeCommand
SetSelectionFrozenCommand
SetWorksheetColAutoWidthCommand
SetZoomRatioCommand
SetZoomRatioOperation
SheetCopyCommand
SheetCutCommand
SheetPasteBesidesBorderCommand
SheetPasteColWidthCommand
SheetPasteCommand
SheetPasteFormatCommand
SheetPasteShortKeyCommand
SheetPasteValueCommand
SheetPermissionOpenDialogOperation
SheetPermissionOpenPanelOperation
ShowMenuListCommand
SidebarDefinedNameOperation
ViewSheetPermissionFromContextMenuCommand
ViewSheetPermissionFromSheetBarCommand
```

Facade events (32):

```text
BeforeClipboardChange
BeforeClipboardPaste
BeforeSheetEditEnd
BeforeSheetEditStart
BeforeSheetZoomChange
CellClicked
CellHover
CellPointerDown
CellPointerMove
CellPointerUp
ClipboardChanged
ClipboardPasted
ColumnHeaderClick
ColumnHeaderHover
ColumnHeaderPointerDown
ColumnHeaderPointerUp
DragOver
Drop
RowHeaderClick
RowHeaderHover
RowHeaderPointerDown
RowHeaderPointerUp
Scroll
SelectionChanged
SelectionMoveEnd
SelectionMoveStart
SelectionMoving
SheetEditChanging
SheetEditEnded
SheetEditStarted
SheetSkeletonChanged
SheetZoomChanged
```

### @univerjs/sheets-filter

Commands / mutations / operations (10):

```text
ClearSheetsFilterCriteriaCommand
ReCalcSheetsFilterCommand
ReCalcSheetsFilterMutation
RemoveSheetFilterCommand
RemoveSheetsFilterMutation
SetSheetFilterRangeCommand
SetSheetsFilterCriteriaCommand
SetSheetsFilterCriteriaMutation
SetSheetsFilterRangeMutation
SmartToggleSheetsFilterCommand
```

Facade events (4):

```text
SheetBeforeRangeFilter
SheetBeforeRangeFilterClear
SheetRangeFilterCleared
SheetRangeFiltered
```

### @univerjs/sheets-filter-ui

Commands / mutations / operations (3):

```text
ChangeFilterByOperation
CloseFilterPanelOperation
OpenFilterPanelOperation
```

Facade events (0):

```text
(none)
```

### @univerjs/sheets-find-replace

Commands / mutations / operations (1):

```text
SheetReplaceCommand
```

Facade events (0):

```text
(none)
```

### @univerjs/sheets-formula

Commands / mutations / operations (1):

```text
InsertFunctionCommand
```

Facade events (0):

```text
(none)
```

### @univerjs/sheets-formula-ui

Commands / mutations / operations (7):

```text
HelpFunctionOperation
InsertFunctionOperation
MoreFunctionsOperation
ReferenceAbsoluteOperation
SearchFunctionOperation
SheetCopyFormulaOnlyCommand
SheetOnlyPasteFormulaCommand
```

Facade events (0):

```text
(none)
```

### @univerjs/sheets-note

Commands / mutations / operations (7):

```text
RemoveNoteMutation
SheetDeleteNoteCommand
SheetToggleNotePopupCommand
SheetUpdateNoteCommand
ToggleNotePopupMutation
UpdateNoteMutation
UpdateNotePositionMutation
```

Facade events (10):

```text
BeforeSheetNoteAdd
BeforeSheetNoteDelete
BeforeSheetNoteHide
BeforeSheetNoteShow
BeforeSheetNoteUpdate
SheetNoteAdd
SheetNoteDelete
SheetNoteHide
SheetNoteShow
SheetNoteUpdate
```

### @univerjs/sheets-note-ui

Commands / mutations / operations (0):

```text
(none)
```

Facade events (0):

```text
(none)
```

### @univerjs/sheets-numfmt

Commands / mutations / operations (5):

```text
AddDecimalCommand
SetCurrencyCommand
SetNumfmtCommand
SetPercentCommand
SubtractDecimalCommand
```

Facade events (0):

```text
(none)
```

### @univerjs/sheets-numfmt-ui

Commands / mutations / operations (0):

```text
(none)
```

Facade events (0):

```text
(none)
```

### @univerjs/sheets-sort

Commands / mutations / operations (1):

```text
SortRangeCommand
```

Facade events (2):

```text
SheetBeforeRangeSort
SheetRangeSorted
```

### @univerjs/sheets-sort-ui

Commands / mutations / operations (10):

```text
SortRangeAscCommand
SortRangeAscExtCommand
SortRangeAscExtInCtxMenuCommand
SortRangeAscInCtxMenuCommand
SortRangeCustomCommand
SortRangeCustomInCtxMenuCommand
SortRangeDescCommand
SortRangeDescExtCommand
SortRangeDescExtInCtxMenuCommand
SortRangeDescInCtxMenuCommand
```

Facade events (0):

```text
(none)
```
<!-- generated-univer-api-inventory:end -->
