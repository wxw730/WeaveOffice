# 架构与产品决策

[返回项目入口](project-context.md) · 2026-12-29 整理。以下记录已采用的设计及其适用范围。日期指当时的讨论或实现阶段。具体变动见 [开发历程](development-history.md)，暂缓项见 [已知问题](known-issues.md)。

## 1. 技术栈与部署约束

- **2026-08 到 09，选型受私有部署约束。** 使用 Vue 3、TypeScript、Vite、Univer OSS、Yjs 和 Node.js，禁止 Univer Pro 或商业协同 SDK。主项目保留公式能力。9 月 7 日因内网数据库和包源可用性，把 PostgreSQL、Fastify、Drizzle 路线切换为 MySQL 8、Express 5、mysql2 和原生 SQL。旧目录和早期说明不能用作新迁移入口。新增依赖先核实内网可获得版本、许可证和镜像影响。
- **2026-10，数据库去外键。** [迁移 0008](../packages/database/migrations/mysql/0008_remove_foreign_keys.sql) 后，应用事务要维持关联完整性。新增写路径检查父记录、锁顺序、并发删除和失败回滚，不能假设数据库会级联处理。见 [去外键说明](mysql-no-foreign-keys.md) 和 [数据库设计](database-schema.md)。
- **同一编辑器版本与安装补丁配套。** 当前 Univer OSS 1.3.0，Vue 3.5.42，Element Plus 2.14.3。宿主示例的 Vue 2 不改变主工程选型。优先使用原生命令、扩展点和受控适配器。升级时统一核对 `@univerjs/*`、锁文件、能力清单和五组补丁，验证全新安装、重复执行和异常版本拒绝。不要直接修改已安装依赖来交付功能。见 [升级记录](univer-1.3.0-upgrade.md)、[能力矩阵](univer-collaboration-capability-matrix.md)。

## 2. 协同真源与编辑器边界

**新功能先判断数据归属。** Vue 管页面和生命周期，Univer 管交互、渲染与本地计算，项目自研适配器在本地 mutation 和 Yjs 事务间转换。远端回放区分来源、抑制回写并排除本地历史。卸载、重连、切换文档后清理监听和过期异步回调。不要用深监视、轮询或每次编辑发送工作簿来兜底。

| 归属 | 例子 | 设计理由 |
| --- | --- | --- |
| Y.Doc 持久内容 | 值、公式表达式、样式引用、结构、合并、共享筛选、批注、保护、验证和条件格式规则、图片引用 | 按稳定 ID 增量合并，批量操作用事务。跨端共享输入，避免派生结果引发计算回环 |
| Awareness 临时状态 | 用户、当前表、编辑占用、Word 光标等 | 断线清理，不落库。人数按用户去重，同账号不同连接仍单独参与占用和清理 |
| 本地交互 | 活动工作表、个人筛选、查找面板、高亮、输入草稿、公式结果和条件格式派生样式 | 其他人建表不抢当前视图。查找留在本地，替换走普通内容写入。不要把个人筛选写入共享文件 |

- **表格 Schema 13。** [共享结构](../packages/shared/src/spreadsheet-yjs-structure.ts) 统一浏览器与导入器的初始化和幂等自愈。行列顺序使用成员关系和稳定位置的 [共享投影](../packages/shared/src/spreadsheet-dimension-order.ts)，不要用当前屏幕坐标持久定位。v8 曾经出现版本正确但缺 notes。可选结构按规则补齐，核心结构损坏要报错，遇到未来版本拒绝写入，最后才标记版本。迁移要覆盖旧文档、重复加载、动态建表和导出。见 [迁移规则](spreadsheet-schema-migration-rules.md)。
- **Word Schema 5。** 正文使用 Y.Text。段落、行内样式、列表定义、表格与图片锚点、页眉页脚分段需同时检查 [共享定义](../packages/shared/src/collaborative-document-schema.ts)、Word 适配器和 DOCX 双向转换。保留稳定实体 ID 与引用关系，避免全篇替换破坏并发编辑。[列表元数据](document-list-metadata.md) 有独立往返约束。
- **撤销分层。** 单元格或公式栏输入中使用原生文本历史，提交后走本客户端的协同历史，注意个人筛选的原生分支。只读和保存暂停先于撤销。Word 快捷键限定当前可编辑输入，排除预览、外围表单和输入法组合。见 [表格撤销](spreadsheet-cell-editor-undo.md)、[Word 焦点修复](office-aud2-01-03-fixes.md)。

## 3. 占用、显示与离开

1. 进入原生编辑态才发布 `editingCell`。合并格覆盖完整范围。已收到占用的后来者需等待，几乎同时抢占时由较小 Awareness 连接 ID 保留未提交编辑。若双方已经提交，由 Yjs 合并。禁止自制时间戳裁决。结构变更、粘贴、剪切和整格撤销另有保护，见 [软锁规则](spreadsheet-cell-edit-soft-lock.md)。
2. 12 月多人场景使旧远端选区重建成本突出。当前表格只用可复用 Canvas Shape 绘制正在编辑的同伴，普通单击不显示姓名或框。提交、取消、暂停、断线要清除。不要重启旧渐隐或悬停循环。见 [显示策略](spreadsheet-presence-names.md)。
3. 宿主客户端不能依赖本地缓存。按 11 月的选择，[未提交草稿](spreadsheet-pending-edit-guard.md) 只提醒，离开时不自动提交、不保存浏览器草稿。有草稿且闲置到期保留编辑器，等用户决定。权限强制失效另行处理。
4. 首页打开独立文档窗口。退出释放资源后尝试关窗，失败则留在原地址提供重新进入，不跳列表，不关 iframe 的宿主。见 [开窗](home-document-windows.md)、[退出](detail-window-exit.md)。[移动适配](mobile-editor-adaptation.md) 首期集中详情页，横竖屏变化不应重建协作会话。

## 4. 权限分层与宿主对接

| 层次 | 必须保留的边界 |
| --- | --- |
| 会话 | [host-login](host-login.md) 在 host/hybrid 模式下信任调用方声明的身份，不能作为独立身份验证。local 为默认模式。另有 [GDT 登录](gdt-token-decryption.md)，各环境密钥只交 API，K8s 用 Secret。GDT 成功响应包含与 Cookie 相同的 sessionToken，其他接口仍走 Cookie。不要把凭证写入日志或示例 |
| 文档 | owner/editor/viewer 和分享授权由服务端检查。viewer 在 WebSocket 协议层受限，同时应能应用远端变化。成员、角色、删除或会话变动在事务提交后通知协作服务重验，避免每条更新查库。4403 后重新授权并使用新会话状态。见 [权限刷新](collaboration-access-refresh.md) |
| 批量成员 | 同一文档一次最多 3000 人，活动文档所有者调用。11 月 30 日起新增为 `POST /api/v1/documents/members/batch`，正文把 `documentId` 和 `members` 并列。修改和移除仍在路径传文档 ID。见 [接口契约](document-member-batch-api.md) |
| 工作表与范围 | [原生保护](spreadsheet-permissions.md) 由当前所有者管理。编辑名单隐含查看，不能提升 viewer。按工号的 [一键防护](employee-row-protection.md) 复用规则，只遮蔽内容，同工号多行均生效。调整工号、结构或排序前先关闭再重新配置。该层属于正常客户端控制，未实施服务端逐行数据隔离 |
| 文件与版本 | [XLSX 导出](spreadsheet-export-view-permissions.md) 要求全工作簿可查看，含隐藏表和有效空白保护区。部分无权则拒绝整份，只有编辑受限仍可导出。预览允许复制可见内容，遵守版本内规则。图片下载有单独例外，见下节 |

## 5. 保存、归档和文件转换

- **房间保存。** 每房间串行调度，首条立即处理，队列里已有多条才按预算 `Y.mergeUpdates`。默认一批 100 条或 256 KiB，超出批预算的单条单独保存。顺序追加 MySQL 二进制增量，恢复用对象存储快照加之后的增量。原始更新、保存批次、SQL 行和用户编辑次数分开统计。路线图第 3 节的逐条事务与固定时间缓冲是早期基线及设想。
- **自动快照。** 10 月选择 [方案一](collaboration-compaction-plan-a.md)。优先排空待保存增量，每实例默认两个合并名额，合并总预算 30 秒低于积压保护 45 秒。快照发布事务只清理已覆盖增量。提交结果未知时保留可能已引用的对象。保存异常和快照失败处理不同，见 [故障边界](known-issues.md)。
- **2027-01-01 导入初始快照。** 避免转换后的完整 Yjs 更新超过 MySQL 单包限制，三种 Office 导入统一使用修订号 1 的自动快照。API 先上传独立对象，再事务发布文档、所有者和索引。原件、图片和手动历史版本各自沿用原有用途。无增量时直接读取已校验正文，在数据库锁内确认快照仍为最新后跳过合并。旧文档兼容增量起步，无需迁移。见[转换与存储说明](office-conversion-service.md)。
- **手动版本。** 保存按钮或快捷键创建不可变归档。owner/editor 可创建，仅 owner 可恢复或删除。预览只读，不加入在线房间。恢复等待保存队列并切换代际，旧连接收到 4409 后重载，不能把旧代际内容合回。切换前不会自动备份。见 [版本规则](document-versioning.md)。
- **文件转换。** 保留点击后等待的操作方式。API 负责鉴权、限额、对象归属和失败补偿，内部 Conversion 按任务起子进程，限制并发、等待、时间和解压资源。图片走短期签名回调。导出先在原 WebSocket 顺序冻结并等已接收增量保存，通过绑定身份和代际的一次性票据获取状态，失败不能回退到旧库数据。详见 [转换服务](office-conversion-service.md)。
- **图片与文件。** 新图片正文进对象存储，Yjs 留稳定引用与布局，兼容历史数据。不要保存临时域名、分享凭证或新 Base64 正文。10 月 29 日起指定图片用途和格式下载免会话，仍查归属与状态，持有效地址者可能读取。该例外不能推广到其他附件、上传或导出。见 [访问策略](document-image-download-policy.md)、[对象存储](object-storage.md)。

## 6. 多实例与交付

- 10 月确认可停机扩缩，采用 [固定分片](collaboration-fixed-shards.md)。K8s 默认两副本，按规范化的 `roomKey` 让公开 WebSocket 和同房间的内部控制请求经过同一哈希环。会话撤销通知所有实例。单机和 Compose 可用单副本。
- 一个房间由一个实例处理，增加副本只能分散不同房间。不能仅改副本数、开启 HPA 或把错误分片静默转发。扩缩、首切和发布按维护流程同步路由与实例配置。Redis/Valkey 跨实例广播和 BullMQ 均未作为现行依赖。
- 内网常用离线镜像与 K8s 控制台，区分 Web、API、Collaboration、Conversion。诊断优先给出能在对应容器执行的命令、时间范围、关联字段和脱敏方式。发布前核实实际镜像、环境覆盖和宿主代理，避免从源码版本推断运行状态。
