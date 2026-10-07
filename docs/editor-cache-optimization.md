# AUD-07 / AUD-13 / AUD-15 缓存与回放优化

日期：2026-10-07。基线：`8a58c4b`，Univer OSS 1.0.3。
按用户选择实施 AUD-07 B、AUD-13 B、AUD-15 A；其他审计问题不在本轮修改范围。

## 1. AUD-07 B：精确失效与订阅回收

`packages/shared/src/spreadsheet-dimension-order.ts` 仍使用稳定行列 ID、精确分数位置和原排序算法。

- 普通值、公式、样式、图片、行高列宽、工作表名称等事务不再清空行列顺序缓存。
- 只检查当前工作表的 `rowOrder/rowPositions` 或 `columnOrder/columnPositions`，对应的数组、
  位置 Map 或根字段被修改/替换时，只使相应轴失效。
- 继续在 Yjs `beforeObserverCalls` 中失效，避免其他适配器先读取到陈旧行列坐标。
- 缓存记录工作表根的所属 Map/key；本地或远端删除、同 ID 替换会解除旧根订阅；撤销恢复后
  首次读取重新建立订阅；销毁 Y.Doc 时回收所有活动订阅。不读取 Yjs 私有观察者字段。
- 保留本地结构操作中的显式失效，以及远端单元格回放前的工作簿结构协调兜底。

本轮**没有**复用/重构 `getSheet()` 模型，也没有删除结构修复扫描或改成完整结构增量协调。
这些更深的优化仍属后续方案，不能把本轮描述成普通输入已经完全没有全表扫描。

模型回归：1 万行、100 列，100 次普通编辑没有重建行列排序缓存；创建再删除 50 个工作表，
新增顺序缓存订阅逐次回收，没有随删表累积。另覆盖原始 Yjs 修改、同事务结构+内容观察、
根字段替换、远端删表、行删除撤销重做、删表撤销恢复、Y.Doc 销毁。
这些是工作量/资源归属验证，不是多人容量或延迟承诺。

## 2. AUD-13 B：有界图片缓存与安全预览清理

新增 `apps/web/src/features/documents/document-image-cache.ts`，由已有 `DocumentImageIoService`
持有，表格与 Word 共用。服务接口和图片持久化格式不变。

### 缓存边界

| 每个编辑器会话 | 默认上限 | 到达上限时 |
| --- | --- | --- |
| 图片元素缓存 | 128 条 | 按最近使用顺序淘汰旧缓存引用 |
| 已加载图片的估算解码数据 | 64 MiB，按宽×高×4 估算 | 淘汰旧缓存；单张超限不缓存，仍允许原生渲染 |
| 尚未消费的上传预览/上传预约 | 128 项 | 新的上传返回原生图片失败状态，不挤掉正在使用的预览 |
| 上述预览的文件字节总量 | 64 MiB | 同上；在上传请求开始前预约预算 |

默认值集中在 `DOCUMENT_IMAGE_CACHE_LIMITS`，属于 Web 源码配置，不是 `server.env` 或
`runtime-config.json` 新字段。原有单张上传 10 MiB 上限保持不变。

### 生命周期

- 缓存命中更新 LRU；淘汰只释放本服务引用和本服务监听器，**不清空原生图片 src、不强制中断
  加载、不删除对象存储文件**。原生仍在显示的图片可以继续持有自己的图片元素。
- 失败事件移除相应缓存；读取已完成但损坏的元素也会移除；旧请求不会误删同 key 的新缓存。
  后续读取可以重新请求，不增加后台计时重试或每帧自动重试。
- Univer 原生完成 `getImageSize()`、注册已加载预览后，释放相应 Blob URL；已解码元素仍可绘制。
  尚未加载的预览不会因 LRU 淘汰提前 revoke，加载/失败的清理监听由预览预约独立持有。
- Word 粘贴钩子只消费稳定图片源、不消费预览，因此立即释放这条未使用的预览。
- 上传请求失败释放预约；退出编辑器释放剩余 URL/缓存；上传完成晚于退出时不再创建 Blob URL。
- 若原生插图流程没有消费/注册返回的预览，它占用的预约保留到会话销毁，上限仍生效；没有用
  固定超时强行 revoke，以免大批量插图尚未轮到的预览被提前破坏。

不增加所有 drawing 的活跃引用计数，也不承诺删图瞬间回收全部原生渲染内存。缓存上限不是
浏览器总内存硬上限，也不包含原生渲染器、浏览器内部解码缓存或历史 Base64 文档正文。
已显示为错误占位的原生 drawing 不保证自行立即重绘，后续读取/重新打开才会走新的请求。

保留既有安全规则：自定义文件标识仍由共享正则解析，不引入 `new URL()` 解析私有协议；
稳定标识优先于 `imageSourceType` 分支；文件仍经受保护的同源 API 获取；上传失败不恢复 Base64 兜底。
上传已经成功但编辑器关闭时，不顺便删除业务文件，以免误删其他引用或历史内容。

## 3. AUD-15 A：普通规则修改增量回放

`univer-yjs-conditional-formatting-adapter.ts` 增加小型快速路径：

- 当前与目标规则完全相同：不执行命令。
- 规则 ID 数量及顺序相同：仅对内容不同的规则执行原生 `SetConditionalRuleMutation`。
- 新增、删除、优先级顺序变化、初始化：保留原来的删除+逆序新增兜底。

保留 `remoteApplyGuard`、`onlyLocal`、`fromCollab` 和现有 Yjs origin/撤销管理；
不增加第二套条件格式计算，不改变协同数据结构、优先级协议或 XLSX 转换边界。

隔离回放测试：100 条规则中只修改 1 条，由 100 次删除+100 次新增降为 1 次更新；
范围/`stopIfTrue` 修改也是更新；新增、删除、排序仍走重建。
真实双浏览器专项同时检查原生派生背景色、更新次数、优先级、撤销重做、重新进入和状态向量稳定。

## 4. 回归验证

已通过的专项：

- `npm run verify:editor-caches`：维度缓存及图片 LRU/预算/失败/预览清理模型验证。
- `verify:dimension-moves` 及表格/Word 模型验证：稳定身份、并发移动、离线合并、导出、撤销重做。
- XLSX/DOCX 导入导出模型验证；XLSX 查看权限 49 个 HTTP 用例。
- `npm run verify:conversion`：29 份 Office 样本、29 次往返、空白样式 500/322 条保留；
  权限、资源预算、过载、取消、超时恢复、导出冻结快照及 API 准入测试通过。
- 结构、条件格式、浮动图片及远端选区浏览器专项 14/14 通过。
- 新增图片浏览器测试：临时 HTTP 失败后的下一次读取、UUID/历史类型、Blob 释放后 Canvas 绘制、
  粘贴预览、LRU、销毁和迟到上传；新增原生条件格式双浏览器专项通过。
- Web/服务端类型检查、新增测试严格类型检查、生产构建通过；原有第三方打包提示仍存在。

真实 API/MySQL/S3/转换服务详情页回归 **5/5 通过**：Excel/Word 导入图片直接入对象存储、
编辑、对端接收、刷新、确认快照导出；浮动图片查看者回放/固定尺寸；版本保存、只读预览、
恢复、删除及文件下载。首轮执行中有一项因页面重载导致上下文销毁（当时同时有源码变更），
保持源码稳定后的整组复跑通过，没有为此修改业务代码或放宽断言。

扩大详情页浏览器回归 **54/54 通过**：普通输入、公式和百分数编辑、数字格式、查找替换、
范围保护、排序/筛选、数据验证/条件格式、行列移动及离线并发、隐藏/标签颜色、填充/拖动/复制、
固定与自动行高、两万单元格写入、批量样式、工作表生命周期、图片、批注、Word 页眉页脚和
移动端编辑/只读/版本预览。范围仅为详情页；没有借此恢复用户明确不需要的功能。

测试过程没有扩大修复以下已知范围：

- 图片只读 Facade 返回值用例首轮仍出现预期 `false`、实际 `true` 的既有差异，14 项专项复跑
  通过；不据一次复跑宣称已经修复该差异，权限逻辑没有修改。
- 用户暂缓的 F2 远端高亮、REG-02 早期名称框定位等问题没有修改。
- 本地 Chrome/移动视口验证不能替代内网 Chrome 125、Windows 和真实手机最终验收。

复测入口：

```bash
npm run verify:editor-caches
npm run verify:dimension-moves
node_modules/.bin/playwright test e2e/editor-cache-regressions.spec.ts
node_modules/.bin/playwright test e2e/collaborative-sheet.spec.ts e2e/collaboration-completion.spec.ts \
  e2e/document-image-storage.spec.ts e2e/document-header-footer.spec.ts e2e/mobile-editors.spec.ts
WEAVE_AUTH_E2E=true node_modules/.bin/playwright test --config playwright.detail-regression.config.ts
npm run verify:conversion
npm run build
```

## 5. 部署范围

当前四服务架构中建议更新 **Web + Conversion**：Web 使用三项优化，Conversion 的 XLSX 解码
使用共享行列缓存工具。API/Collaboration 生产入口的业务逻辑没有修改，无新 DDL、Yjs Schema、
Univer 补丁、依赖或 ConfigMap 字段；不需要清空数据。

若自定义启动方式仍把 XLSX 导出器注入 API、没有使用独立转换服务，则这条兼容路径也需要更新 API。
这里仅描述本轮改动，不包含此前尚未部署的其他提交。
