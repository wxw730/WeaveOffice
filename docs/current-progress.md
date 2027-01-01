# 当前进度与开发交接

快照日期 2027-01-01，分支 `main`，本轮开发基线为 `06affed`。**可以在现有工作区直接继续功能开发。** 先用 `git log -1 --oneline`、`git status --short`、`git diff` 和 `git diff --cached` 核实实际状态。本页不证明远端、内网或其他工作副本已经同步。

## 2027 年 1 月 1 日 · 大文档第一阶段

本地工作区已完成三项改动，尚未提交或部署。Office 导入以 MinIO/S3 自动快照作为第 1 版。
无增量时直接加载已校验快照，合并时锁定文档行并核对数据库，已是最新快照就跳过重写。
后续的完整同步编码缓存、缓存与增量衔接、安卓 WebView 专项只记入[路线图](development-roadmap.md)。

- 隔离 MySQL 8 和 MinIO 实测，64 MiB 单包环境导入 9.44 MiB 合成 XLSX，生成 65.74 MiB 快照，
  24 万格核对一致。只读释放无额外对象读写，修改、合并、重新打开通过。详见[性能记录](performance-history.md)。
- Node 24 下 `npm run build` 通过，保留既有大分包警告。导入导出、建档和删除补偿、提交回执丢失、
  增量和快照恢复、合并预算、快照超时、持久化诊断 33 项、版本存档及导出确认通过。
  本机压测工具小规模联调、宿主页 Chrome 16 项、Nginx 实际路由与 2 到 3 分片切换及真实详情页浏览器套件通过。
- 本次更新 API、全部 Collaboration 实例。连同下节解压上限调整一起发布时共更新 API、Collaboration、
  Conversion 三个镜像。无需更新 Web、独立压测工具、宿主或执行数据库迁移。先核对桶和前缀权限，
  按[固定分片维护流程](collaboration-fixed-shards.md)检查积压与排空，内网复测原件和多人集中打开。

## 12 月 31 日 · Excel 单项解压限制

内网反馈 9.5 MB Excel 报“单 ZIP 条目大小”。本地已复现并单独将标准工作表和共享字符串的单项上限调整为
64 MiB。单独发布此项仅需更新 Conversion 镜像，尚未部署。34 份原始文件均通过转换和往返测试，另核对三份合成表格。
待用内网原件复测，并区分转换超限和后续 MySQL 单包超限，见[转换说明](office-conversion-service.md)。
其他四项留在[已知问题](known-issues.md)，暂不改并发、超时、图片或高级格式。

## 12 月 31 日 · 移动表格浮动图片

最新交互为先选中图片，再移动或缩放。拖内部移动，拖四角等比缩放，拖边缘中点单独调整宽高。
未选中时滑动滚动表格。点单元格或原选区边框可取消图片选中。恢复缩放的版本通过本地 Chrome
生产构建回归 15 项，含图片专项 3 项。12 月 31 日 08:34 已将该 Web 构建发布到腾讯云，
公网首页、入口脚本、表格脚本与样式均与本地一致，登录配置接口返回 HTTP 200。切换前已备份上一版。
点右上角图标或轻点已选中的图片可预览，只读用户可直接点图。修复触摸补发点击立即关闭预览的问题。
12 月 30 日发布的上一版仅允许移动和预览，本地 Chrome 生产构建和开发环境共 18 项通过。
运行时配置和后端未变。内网仅需更新 Web，待 Android WebView 实机验证。
详见[移动图片交互与复测](mobile-editor-adaptation.md)。

## 12 月 30 日 · 内网压测进展

用户确认内网 Collaboration 当前为 2 个实例，每个 4 核、14G。仓库 K8s 模板每个实例的 4 CPU、4Gi 仅供参考。400 人分散编辑 10～20 份文档是待验证场景。4 个实例、每个 2 核 8G 是备选方案，尚未切换。扩缩前按[固定分片维护流程](collaboration-fixed-shards.md)核对路由与资源配置。

已核对三份内网报告。单文档 100 人每 3 秒一次，两轮各 30 分钟均达到工具标准，传播 P99 为 510 / 756 ms。120 人完成 30 分钟，P99 为 4411 ms、计划达成率 87.83%，未达标。8,764 次缺口均在提交前，已发 63,236 次全被观察端收到。压测进程事件循环 P99 为 393 ms，触发警告。三轮无异常关闭记录，均缺服务端采样。先排除压测端影响，见[内网长测记录](performance-history.md)。

用户确认缓存命中后打开很快，暂不做 Web 资源预加载、压缩或分包调整。

## 12 月 30 日 · 移动表格工具入口

移动表格详情页隐藏顶部“保存”“更多操作”和右下角蓝色工具按钮，保留顶部输入栏、白色键盘按钮及在线人员列表。
“保存”用于创建历史版本。已确认编辑的自动持久化、协作同步、外接键盘快捷键、桌面表格和 Word 原有入口不变。
已决定不拆分移动包、不裁剪插件，继续保留已有数据的展示与计算能力。见[移动表格适配](mobile-editor-adaptation.md)。
本地 Chrome 生产构建编辑器专项 12 项、角色与顶部按钮专项 2 项通过，含中文输入、公式提交、
只读切表与 Ctrl+S 创建版本。隐藏工具入口时另通过字体专项 3 项。隐藏入口的改动尚未部署或在内网 Android WebView 实机验证。

## 12 月 29 日后续改动 · 移动表格输入

在 `e0b6a18` 基础上匹配移动表格的内嵌 Docs UI 插件，仅需更新 Web。
详见[安卓复测说明](mobile-editor-adaptation.md)。生产构建浏览器专项 4 项及开发环境移动编辑、
软锁和桌面撤销专项 12 项通过，随后普通 `npm run build` 通过。使用 Chrome 模拟触摸、
视口收缩与中文组合输入，未连接真实 Android 手机或宿主。协作压测配置不变。

## 当前基线

| 层次 | 状态 |
| --- | --- |
| 前一基线 | 12 月 24 日 `ec431fa` 含 Collaboration 1.5.8 套接字流水线、背压和 TCP 诊断，API 与 Conversion 日志增强。此前已有 Web、API、Collaboration、Conversion 四应用和固定分片 |
| 已提交 | 12 月 29 日 `ec43d75` 包含 1.5.9 精简协议、Web 与 Collaboration 接入、配置示例、测试及独立压测工具 v1.5.0。内网验收待完成 |
| 本次交接 | 新增六份长期记忆并更新根 AGENTS.md。未构建或发布镜像，未执行数据库迁移 |
| 未确认 | 当前内网实际运行版本、1.5.9 的内网长稳表现、百人场景所有断线的统一原因、最终窗口选择。没有据此作容量承诺 |

## 如果继续 1.5.9

1. **协议入口。** [精简格式定义](../packages/shared/src/compact-awareness.ts) 与 [共享导出](../packages/shared/src/index.ts) 已一起提交。发布时使用同一版本构建 Web 和 Collaboration。不要把本地 Office 样本、截图、诊断副本、旧压测 ZIP 或环境密钥打入交付包。
2. **核对接入面。** [协作服务](../apps/collaboration/src/) 包括广播房间、写队列、握手与配置，测试在 [verify-broadcast.ts](../apps/collaboration/test/verify-broadcast.ts)。Web 改动集中在 [表格连接](../apps/web/src/features/collaborative-sheet/collaboration/websocket-collaboration-session.ts) 和 [本地 Awareness 处理](../apps/web/src/lib/local-awareness.ts)。另有配置示例、[压测工具](../tools/collaboration-load-test/)、[广播说明](collaboration-broadcast.md) 和 [路线图](development-roadmap.md) 的配套修改。
3. **区分配置与建议。** 当前 `COLLABORATION_AWARENESS_COMPACT=true`、`COLLABORATION_AWARENESS_WINDOW_MS=40`。12 月 29 日原会话回复建议优先试精简开启加 20ms。尚未决定更改默认值。精简减少约一半应用字节，两种窗口的消息量相差不足 1%。见 [实验数据和复测方案](performance-history.md)。
4. **若任务是内网验证。** 先查保存积压，按 [分片维护流程](collaboration-fixed-shards.md) 更新全部 Collaboration 副本，再更新 Web、刷新表格页并使用工具 v1.5.0。仅本轮相对 1.5.8 的精简功能不要求改 API、Conversion、数据库或 Nginx。旧工具不会协商新格式。通过 server.env 调窗后重启协作服务，关闭精简并设 20ms 可回到旧状态传输策略。
5. **验收缺口。** 优先换独占压测机复测 120 人，按实例采集服务端指标。另验冷读和真实浏览器体验。原会话的 180 秒回环仅验证内存环境。

新需求可以独立推进。若与以上文件重叠，先阅读原差异，保留既有行为和工作区。暂缓项见 [已知问题](known-issues.md)，功能边界见 [架构决策](architecture-decisions.md)。路线图中的统计、审计、异步任务及动态扩容属于候选工作，实际顺序由后续需求决定。

## 迁移时复核

2026-12-29 在当前工作区使用 Node 24.12.0、npm 10.9.3 复核。以下是本次实跑结果，与 [历次性能实验](performance-history.md) 分开记录。

- `npm run build` 通过，覆盖前后端类型检查和生产构建。保留大分包警告。
- `npm run verify:univer-installation`、`npm run verify:univer-patches` 通过，含能力清单和五组安装补丁校验。
- `npm run verify:broadcast` 通过 15 项广播和 3 项 TCP 测试，`npm test --prefix tools/collaboration-load-test` 通过 29 项工具测试。均使用本机环境。
- 表格与 Word 模型、编辑软锁、未提交草稿、离开守卫、一键防护、筛选缩放测试通过。使用 `node --import tsx` 直接运行 `apps/web/test/` 中相应验证入口，避开本机 tsx CLI 管道限制。表格模型测试打印了 Yjs 的 `Invalid access: Add Yjs type to a document before reading data.` 警告，未定位来源。
- 本次未跑完整浏览器套件、真实 MySQL/S3 集成、内网压测或容器部署。上述通过范围不覆盖这些环境。

## 下一次如何更新本页

更新日期和提交基线，分开记载已提交、工作区、已部署和待核实事项。补上本轮运行的命令、结果、未覆盖场景和下一步。完成的里程碑移入 [开发历程](development-history.md)，可复用结论回填对应专题，删除已失效的交接提示。[返回项目入口](project-context.md)。
