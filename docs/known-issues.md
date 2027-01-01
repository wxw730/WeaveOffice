# 已知问题与回归清单

[项目入口](project-context.md) · 2026-12-29 整理。状态以表中的最后证据为限。旧审计的编号用于定位反例，不能单凭旧报告认定当前版本仍会复现。暂缓项在需求变化或复现影响扩大时重新评估。

## 仍需关注

| 状态 | 问题及依据 | 如何复核 |
| --- | --- | --- |
| 百人达标，120 人待复测 | 12 月 30 日三份报告均无异常关闭记录。两轮百人各 30 分钟通过，120 人传播 P99 为 4411 ms、计划达成率 87.83%，压测进程触发延迟警告 | 见[内网长测记录](performance-history.md)。换独占压测机并补采服务端指标，尚不能确定服务容量上限或历史断线根因 |
| 有数据丢失边界 | 保存异常且最后一人退出会释放房间并丢弃尚未保存的内存增量 | 在隔离环境模拟写失败，验证暂停、告警、手动恢复、重载及异常空房释放。排障时先保留有人的会话并查待保存量，不要直接重启。见 [恢复策略](collaboration-persistence-recovery.md) |
| REG-02，暂缓 | 表格初始化极早阶段名称框定位或读取滚动位置可能缺少渲染依赖。12 月 7 日路线图仍记录生产资源回归失败 | Word 切表格后立即定位 A50，再与就绪后手动操作对照。保留初始化时间、构建类型、滚动结果及异常栈。[时序调查](collaboration-visibility-audit-2026-10-07.md) |
| REG-04，暂缓 | DOCX 表格后的空段落多次往返可能累积，影响分页 | 同一文件连续导出再导入，区分原段落和新增段落，比较 OOXML 与编辑器。见 [10 月反例](detail-editor-regression-2026-10-02.md) |
| 历史暂缓，展示策略已变 | AUD-PRESENCE-01 早期是 F2 编辑期间静止远端选区不可见。12 月已取消普通选区广播 | 按 [新展示规则](spreadsheet-presence-names.md) 验收进入编辑、跨表、隐藏、占用和释放。不要为旧静止选区测试重启全量高亮 |
| 原生排版差异，暂缓 | 导入普通字符串编辑转富文本后，断行位置或行距可能变化。10 月 12 日选择保留 | 同列宽、字体、缩放下比较双击取消、追加提交和重开后的文本与布局。文字真实丢失应单独处理。见 [升级边界](univer-1.3.0-upgrade.md) |
| AUD2-03，部分缓解 | 普通对象存储 SDK 已有网络超时，仍缺部分响应体阻塞和端到端取消保障。自动快照有独立预算 | 分开模拟连接慢、首字节慢、正文停读，确认调用方取消后资源释放。[修复边界](office-aud2-01-03-fixes.md) |
| AUD2-05/06，性能风险 | 长 Word 的字符属性扫描及极端行列顺序回放成本。缺少当前极端规模验收 | 分离编辑捕获、Yjs 变更、远端渲染和公式重算耗时，保留相同测试规模。[审计反例](office-functional-code-audit-2026-10-13.md) |
| 运维缺口 | 对象补偿清理可能中断，尚无周期性孤儿扫描；固定分片发生故障时原房间不会自动切到另一实例 | 对照对象键及引用后再判断，勿直接清理。按 [分片验证记录](collaboration-fixed-shards-verification.md) 验证恢复和错路由拒绝 |

### 转换服务后续事项（2026-12-31，暂缓）

本轮只调整 Excel 数据项的解压限制，以下四项保留现有行为。

- 并发与排队。默认每个转换实例运行 1 个任务、等待 0 个，后续用集中导入导出评估繁忙率。
- 超时。默认转换期限 60 秒，API 等待 70 秒，先按阶段采集大文件耗时。
- 图片往返。DOCX 可以导入 WebP 但无法直接导出，XLSX 对图片格式也有限制。
- 高级格式。条件格式、引用验证、复杂筛选及 Word 复杂布局仍有转换差异。

2027-01-01 本地已用对象快照绕开导入时的 MySQL 单包限制。旧 API 仍可能失败，后续单次超大编辑也仍受限制。
大文档多人集中进入时的完整编码、网络下发、安卓内存与渲染待实测，见[后续计划](development-roadmap.md)。

### 易误判的产品边界

- 表格保护和按工号遮蔽依赖客户端，不能承诺服务端逐行保密。有效图片地址可免登录读取。宿主声明身份入口有信任前提。涉及权限需求先读 [权限分层](architecture-decisions.md)。
- XLS 仅导入，按需加载 `@e965/xlsx@0.20.3`，在隔离任务中转 XLSX 再复用已有链路。加密或伪 XLS、不支持的复杂对象不能承诺无损。Word 主链路为 DOCX。不要把 XLS 导入能力推广到老 DOC 或 XLS 导出。
- WPS 的受支持 DISPIMG 可导入为原生单元格图片。导出 XLSX 使用普通浮动图片并按原格定位，重新导入后不保证仍是单元格图片。见 [导入](wps-cell-image-import.md) 和 [导出](spreadsheet-cell-image-export.md)。
- 10 月确认暂缓的范围包括 XLSX 条件格式双向转换、复杂引用验证、复选框及多选无损导出、高级筛选和批注完整元信息、复杂嵌套 Word 表格及多节独立页眉页脚。原生验证复选框与 Excel 浮动表单控件分开判断。Word 左侧大纲仍保留，正文目录和自制表格单元格底色编辑入口未纳入。详见 [排除项](detail-editor-regression-2026-10-02.md) 与 [转换记录](office-conversion-regression-2026-10-05.md)。
- 移动端首期为详情页查看和基础编辑。浏览器触摸模拟无法覆盖真实键盘、客户端关窗和宿主代理。实验性 AI、任务中心、统计审计、动态扩缩均不能按已经交付处理。

## 已修复过的反例

| 现象 | 经验和复测重点 |
| --- | --- |
| 已收到远端正文，Word 查看者画面仍旧 | REG-01 的实例 disabled 会拦截远端 mutation。用权限限制本地编辑，保留远端回放；双窗口核对可见文字并反测禁止写。REG-03 另需检查 DOCX 高亮导出。[修复记录](detail-editor-regression-reg01-reg03-fix.md) |
| 初始化失败后仍在线，或预览时撤销了当前 Word | AUD2-01/02 已修。检查原生焦点、历史预览、外围输入、失败回收、反复进出及同账号多窗口。[修复记录](office-aud2-01-03-fixes.md) |
| 版本已升级但工作表缺字段 | v8 notes 缺失暴露版本标记问题。先造当前版本缺可选结构文档，再造缺核心结构文档，验证前者幂等修复、后者报错。[迁移规则](spreadsheet-schema-migration-rules.md) |
| 改窗口大小后滚动条消失、闪烁 | 12 月 `845bc2f` 修复筛选刷新导致的反复重算。只有隐藏行集合改变才触发关联重算。不要恢复强制重绘定时器。检查连续缩放、公式筛选、SUBTOTAL、个人模式和同伴回放 |
| 登录偶发 401 | GreatDB 的 last_seen_at 更新曾返回零行。按有效会话和启用用户联查判断，SQL 异常仍抛出，底层行数差异原因未定。[认证记录](session-authentication-row-count-fix.md) |
| 图片跨部署失效、切表缺图、尺寸变化 | 从稳定引用、文档归属、每表 drawing 生命周期、尺寸权限依次查。见 [多表图片](spreadsheet-multisheet-images-fix.md)、[尺寸修复](spreadsheet-floating-image-permission-size-fix.md)、[版本生命周期](editor-image-version-lifecycle-fixes.md) |
| 日期漂移、文件被判无效 | 保留 1900/1904 日期系统与原序号，禁止统一偏移。UTF-16 XML 预检保留字节预算和严格校验。12 月 XLSX 样例已修，未提供的 Word 个案不能推定同因。[日期](spreadsheet-date-system.md)、[转换](office-conversion-service.md) |
| 刚改完就导出旧数据或越权内容 | AUD-11 已在转换阶段处理。核对原连接保存确认、冻结快照、一次性票据、过期与代际、隐藏工作表和完整查看权限。不能从早期报告推断仍取旧库内容 |
| 快照慢引发整房暂停 | AUD2-04 已实施 [方案一](collaboration-compaction-plan-a.md)。识别保存 runner 正在合并、等待 SQL 或保存增量，区分快照失败冷却与写失败暂停，复测超时回滚和关闭 |

## 从根目录选择回归

下列脚本名使用 `npm run <脚本名>`，定义见 [根清单](../package.json)。按变更范围组合，完成后运行 `npm run build`。真实数据库、S3、浏览器和多实例用例先按各专题准备隔离环境，某些测试会创建或清理数据。

| 修改面 | 首选脚本 |
| --- | --- |
| Univer 版本、菜单、插件 | `verify:univer-installation`、`verify:univer-patches`、`verify:browser` |
| 表格、结构、筛选、撤销 | `verify:model`、`verify:worksheet`、`verify:dimension-moves`、`verify:spreadsheet-filter-resize`、`verify:lifecycle` |
| 草稿、退出、占用、权限 | `verify:spreadsheet-edit-lock`、`verify:spreadsheet-pending-edit`、`verify:detail-window-exit`、`verify:employee-row-protection`、`verify:access-refresh` |
| Word、版本、图片 | `verify:document-model`、`verify:document-lists`、`verify:document-session-safety`、`verify:version-controls`、`verify:spreadsheet-drawing-lifecycle` |
| 登录、成员、接口 | `verify:api`、`verify:session-row-count`、`verify:gdt-login`、`verify:host-login`、`verify:document-member-batch` |
| 导入导出 | `verify:conversion`、`verify:xls-import`、`verify:spreadsheet-dates`、`verify:wps-cell-images`、`verify:spreadsheet-export`、`verify:document-import`、`verify:document-export` |
| 协作与恢复 | `verify:collaboration`、`verify:broadcast`、`verify:persistence`、`verify:compaction`、`verify:persistence-diagnostics`、`verify:mysql-persistence`、`verify:fixed-shards` |

编辑器变化另做双端操作，一端编辑另一端只读，交换角色，断开重连，再刷新或加入新端。对比内容、实际画面、权限及撤销栈。需要证明持久化时增加保存确认及关闭房间后冷读。参考 [编辑与队列手测](editor-queue-manual-testing.md)。
