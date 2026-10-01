# Univer OSS 1.0.2 协同功能补齐与专项验收

日期：2026-10-01。对应冻结基线：
[功能对标记录](./univer-oss-capability-audit.md) 中的 SH-05、SH-06、SH-09、DOC-04。

本次仅补齐用户选择的四项，不启用目录、背景图等已主动关闭的功能，不增加 Univer Pro、
第三方编辑器插件或特殊 Excel 控件。其他候选仍按原基线保留。

## 1. 功能与操作入口

| 项目 | 本次实现 | 使用方式 |
| --- | --- | --- |
| SH-05 | 原生整行、整列移动协同 | 继续使用 Univer 原生行列拖动和操作；不是范围排序，也不是复制后删除 |
| SH-06 | 工作表隐藏、取消隐藏和标签颜色协同 | 工作表标签的原生右键菜单；隐藏当前表时切换到可见表 |
| SH-09 | 自动填充、范围拖动、复制/剪切、选择性粘贴和工作表复制的专项补齐 | 原生填充柄、范围拖动、剪贴板和工作表复制入口 |
| DOC-04 | Word 远端光标和文字选区 | 在线同房间用户的光标用用户颜色描边、文字选区用对应半透明色显示 |

工作表活动标签、滚动、缩放、剪贴板内容仍是本地状态。不会为了协同而共享整个工作簿或
覆盖接收端的当前选区。远端光标不进入文件内容、历史版本、MySQL 快照或对象存储快照。

## 2. 实现方式

### 表格结构

- 协同 Schema 从 v12 升至 **v13**。`rowOrder`、`columnOrder` 保存稳定 ID 的成员关系；
  新增 `rowPositions`、`columnPositions` 保存按 ID 拆分的位置。
- 移动只修改被移动行列的位置，不用 Y.Array “删除再插入”模拟移动。因此并发移动同一行
  不会生成两份身份；同一位置键冲突由 Yjs 确定性合并，不使用业务时间戳裁决。
- 位置采用精确分数及 UUID 区间分配；浏览器、导入编码、导出解码使用同一套顺序投影。
  批量插入在一次区间分配中完成，避免每插入一行就增加一次分数长度。
- 初始化/自愈仍走共享 Schema 入口，保留已有稳定 ID 和已有位置，不覆盖文档内容。
- 接收端先回放工作簿中待处理的结构，再回放单元格。原生结构变化后，及时更新本地顺序
  影子，避免同一事务的单元格观察器又执行一次删除。
- 纯移动时按原生公式投影与稳定 ID 校正引用，覆盖同表及跨表引用、绝对引用；规则、批注、
  合并、冻结、尺寸和隐藏状态的适配器同时使用新顺序。
- 回放使用原生 mutation、`fromCollab/onlyLocal`、transaction origin 和 guard，远端回放
  不作为新的用户操作反复写回。

### 工作表配置与复制

- 捕获原生显隐和标签颜色 mutation，写入已有 `sheet.config`，纳入本客户端 Yjs 撤销历史。
- 两端分别隐藏不同工作表时，即使合并后的请求都是隐藏，也确定性保留一个可见表。
  这是视图/导出投影，不通过反复“修复写入”制造协同冲突。
- 回放显隐时先显示兜底表，再隐藏其他表，避免原生布局监听器短暂面对零个可见工作表。
- 数据验证的 `patched` 来源不能整体忽略：原生粘贴和填充也使用该来源；远端回放通过已有
  guard 隔离，从而保留真实用户复制产生的规则。

### Word 光标和选区

- 使用已有 WebSocket Awareness，正文、表格内容、页眉和页脚分别绑定对应 Y.Text 的
  RelativePosition。远端插入/删除后从相对位置重新解析偏移，不直接广播固定文字坐标。
- 使用 OSS 原生 `TextRange` 与文档骨架绘制独立远端范围；不把远端选区写入本地选区管理器。
- 远端编辑导致本地光标锚点变化时，更新本地原生逻辑选区但不强制聚焦；之后用户主动点击
  回原位置仍会正确更新 Awareness。
- 支持只读参与者选择文字和显示选区；不因此获得编辑权限。退出、断线或销毁后清理范围、
  监听器与绘制任务。对超量选区、无效字节和已删除段落的锚点执行过滤。
- 未修改已有正文/页眉页脚内容协议，也没有新增 Univer 依赖补丁。

## 3. 专项验收标准与用例

“专项验收”按下表的明确组合执行，不代表支持所有 Excel 功能或所有无限规模组合。

| 功能 | 验收组合 |
| --- | --- |
| SH-05 | 整行、整列移动后值、公式、批注、数据验证、行高、列宽、合并同步；本地撤销重做不撤掉他人编辑；刷新恢复 |
| SH-05 并发 | 离线两端移动同一行、移动不同的行/列、移动加插入；模型额外覆盖移动加删除；ID 不重复且状态向量收敛 |
| SH-05 公式 | 同表公式、跨表绝对引用随离线不同维度移动保持引用身份；列移动后刷新仍正确 |
| SH-06 | 显隐、颜色双端同步；隐藏当前表后落到可见表；并发隐藏保留可见表；颜色撤销重做不影响他人内容；刷新与 XLSX 状态/颜色 |
| SH-09 填充 | COPY、SERIES、ONLY_FORMAT、NO_FORMAT；数字序列、公式相对引用、保留/不复制格式的实际结果 |
| SH-09 范围操作 | 公式范围拖动、重叠范围拖动、跨表复制/剪切、仅格式/仅值/仅公式粘贴；源和目标实际内容、规则与刷新 |
| SH-09 工作表复制 | 合并、图片、批注、筛选、数据验证、条件格式及公式；复制表在另一个浏览器显示，并刷新恢复 |
| SH-09 权限 | 受保护目标及整工作簿只读时，填充、拖动、复制/剪切不改变源/目标，也不生成内容 Yjs 写入 |
| DOC-04 | 正文光标、文字选区、表格内容、页眉页脚选区；远端插入后跟随；主动再定位；只读参与者、刷新恢复在线选区及退出清理 |
| 防回环/非持久化 | 双端状态向量收敛；仅改变文档选区不改变 Yjs 快照；远端绘制不抢夺本地输入框焦点 |

## 4. 原生边界：不强行模拟

- **单元格范围复制不会额外复制 Note 批注**：Univer OSS 1.0.2 的这条原生链路不携带批注，
  本次保留其行为；整个工作表复制已验证批注保留。不能把这两种复制混为一谈。
- 原生剪贴板有时在权限拒绝写入时仍返回 `true`。验收检查实际源/目标内容及 Yjs 状态不变，
  不把这个返回值当作编辑已成功。
- 工作簿只读权限和单元格范围权限是两层；单元格权限点本身可返回可编辑，但工作簿只读
  仍会阻止操作。继续保留既有前端/服务端文档角色边界；不新增服务端单元格细粒度校验。
- 表格条件格式的 XLSX 规则往返、复选框/多选的 Excel 转换等仍保留原来的明确边界，
  不因为复制协同通过而宣称文件格式已全面无损。
- 本次的剪贴板专项通过原生复制内容缓存和粘贴钩子执行，覆盖原生命令结果；系统剪贴板
  的真实交互另由现有浏览器大范围粘贴用例回归。
- 未做真实 20 人容量压测、内网 Chrome 125 或内网容器验证；当前记录是本地测试证据。

## 5. 验证命令

```bash
npm run verify:dimension-moves
node_modules/.bin/playwright test e2e/collaboration-completion.spec.ts e2e/document-presence.spec.ts --workers=1
npm run verify:browser
npm run inventory:univer:verify
npm run build
```

模型与转换补充验证：

```bash
node --import tsx apps/web/test/verify-collaborative-model.ts
node --import tsx apps/web/test/verify-worksheet-adapter.ts
node --import tsx apps/web/test/verify-collaborative-document-model.ts
node --import tsx apps/web/test/verify-spreadsheet-import.ts
node --import tsx apps/web/test/verify-spreadsheet-export.ts
node --import tsx packages/document-import/test/verify-document-import.ts
node --import tsx packages/document-export/test/verify-document-export.ts
node --import tsx apps/web/test/verify-spreadsheet-readonly-copy.ts
node --import tsx apps/web/test/verify-spreadsheet-permission-selection.ts
node --import tsx apps/web/test/verify-collaborative-lifecycle.ts
```

最终测试结果记录在[功能对标记录第 10 节](./univer-oss-capability-audit.md#10-最终复查与比较记录)。

本轮结果：完整浏览器回归 **40 项通过、2 项认证数据库用例跳过**；11 个模型/转换/生命周期脚本、
前端和服务端类型检查、生产构建及公开 API 清单校验均通过。新增 11 项专项全部包含在浏览器回归中。

## 6. 部署影响

- 没有新增 MySQL 表、DDL、服务端端口或外挂配置。
- **推荐 Web、API、Collaboration 三个镜像一起更新**：本次除了 Web 协同适配，还修改了共享
  Schema 及 API 使用的 XLSX 编码/解码，不应只更新 Web。Collaboration 镜像也带共享协议代码，
  统一版本可以避免部署包不一致。
- 不执行自动清库。已有测试文档由共享初始化补齐位置 Map，保留原值；v12 页面不能写 v13 文档，
  部署后需要刷新/重开旧页面，避免同一房间混用新旧结构语义。
- 代码及验收记录一起提交，提交号以 Git 历史为准；本轮未构建或导出容器镜像，也未执行内网部署。
