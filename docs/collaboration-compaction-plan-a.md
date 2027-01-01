# AUD2-04：快照合并方案一与验收

日期：2026-10-14。按用户确认实施保守方案一；保留顺序保存和现有快照事务，不实现后台并行发布方案 B。

## 行为

1. 每房间仍只有一个增量保存 runner；第一条编辑立即调度，只有排队中的更新才合批。
2. 达到合并阈值后，先保存所有已排队增量。队列清空、状态健康、冷却结束后才考虑合并。
3. 服务内默认最多两个房间同时合并；没有名额只登记一个房间引用，不读取快照或等待名额，
   保存队列继续运行。名额释放后重新进入同一 runner，先检查并保存新积压，再尝试合并。
4. MySQL 合并从获取连接开始计时，读数据库、下载、计算、上传和发布共享总预算。存储请求
   同时接受单次请求和整次合并取消信号，较早取消者生效，取消贯通响应体读取。
5. 仍持锁确定截止序号，上传成功后在同一事务发布新快照，并且仅删除已覆盖增量。
   未提交的超时/失败等待回滚和归还连接后返回；不使用 Promise.race 假装任务已经结束。
6. 成功提交后不等待旧对象删除；失败且确定尚未尝试提交的已上传对象也交给相同清理队列。
   提交结果不明确时不删除可能已经被数据库引用的新对象。
7. 失败仍沿用 60 秒冷却，只在正常触发点重试。MySQL 保存失败、积压暂停、手动恢复、导出
   received/saved 确认、版本代际及异常空房间丢弃未保存增量策略保持原有规则。
8. 2027-01-01 起，在文档行锁内确认最新快照修订号等于当前序号且没有后续增量时，直接提交只读检查。
   不下载、重编码、上传或清理快照。诊断 `last.skipped=snapshot_current`，房间合并计数包含这类成功检查。
   未生成快照的旧文档、上次遗留的增量仍走正常合并。跳过合并不检查对象内容，冷读时仍核对大小和摘要。

## 配置与部署

| 配置 | 默认值 | 含义 |
| --- | --- | --- |
| `COLLABORATION_COMPACTION_TIMEOUT_MS` | 30000 | MySQL 整次合并预算，毫秒 |
| `COLLABORATION_PERSISTENCE_PENDING_MAX_AGE_MS` | 45000 | 最老待确认增量暂停期限，从 30000 调整为 45000 |
| `COLLABORATION_COMPACTION_MAX_CONCURRENCY` | 2 | 每个协作服务实例的房间合并并发数 |
| `COLLABORATION_SNAPSHOT_REQUEST_TIMEOUT_MS` | 30000 | 单次快照存储请求取消期限，含正文读取，保留 |

启动校验要求合并预算小于积压期限。部署若显式配置了旧值 `PENDING_MAX_AGE_MS=30000`，
需要同步改为 `45000`，否则默认合并预算也是 30000，启动将明确拒绝这种没有收尾余量的配置。
四份 env 示例均已更新中文注释。本地 `.env` 没有覆盖积压期限，将自动使用新默认值。

本次更新 Collaboration 镜像/服务及其环境配置即可；不修改 Web/API/Conversion 业务逻辑、
数据库结构、Yjs Schema 或 Univer 补丁。不需要清库。本次验收没有部署或重启用户原有服务。
整次合并预算仅作用于 MySQL 快照适配器；LevelDB 不涉及 S3，沿用自身 flush 行为。

## 清理与生命周期

- 每个 MySQL 持久化实例一个清理队列，最多 1 个执行中任务及 256 个等待对象键；去重、只保存键，
  不引用文档正文或在线房间。队列满或删除失败只保留孤立旧对象，不阻塞保存，不自动重试。
- 关闭时清空等待键并取消在途删除，等待其结束后再关闭存储客户端。进程中断、取消、失败、
  队列满可能留下未引用对象；本次没有引入持久化清理任务、对象全量扫描或重试服务。
- 空房间如果没有合并名额，可以保留已落库增量并释放房间；下次从快照加增量恢复。
  这不是丢弃持久化数据。当前会话的未合并计数随房间释放结束。
- 版本恢复和关闭仍等待同一保存队列及在途合并完成；延期名额登记在 detach/close 时清除，
  不允许旧房间的延期任务在恢复后继续执行。

## 日志与健康状态

不写数据库或对象存储日志。合并失败或耗时达到 5 秒输出结构化 warning，含文档标识、结果、
总耗时、失败阶段、分阶段耗时、增量条数/字节和快照字节数；不含正文、图片数据、凭证或 SQL 错误正文。
正常快速合并仅维护内存中的最近一次结果，没有逐次编辑日志。

现有 `/health` 和 `/ready` 的 `persistence` 增加：

- `activeCompactions`、`deferredCompactions`、`compactionMaxConcurrency`。
- `trackedUncompactedUpdates`、`trackedUncompactedBytes`、`oldestTrackedUncompactedMs`：
  **仅本进程当前房间加载后观察到的、已保存尚未合并的原始更新**，不是数据库全量积压统计，
  不包含加载前已有增量，不能据此宣称数据库没有积压。
- `compactionDiagnostics`：MySQL 总预算、最近一次合并的结果与阶段耗时，以及清理队列
  `cleanupPending/cleanupActive/cleanupFailed/cleanupDropped`；其他适配器为 null。

原有待保存 `pendingUpdates/pendingBytes/oldestPendingMs` 保留。存储合并告警为 warning，
真实保存暂停为 degraded，不通过合并成功自动解除暂停。

## 明确边界

- 合并开始后收到的新编辑仍需等其结束才能写 MySQL，仍持有原文档行锁；不是方案 B。
- 30 秒是协作式预算，不是强制终止所有操作的硬墙钟上限。已发出的 SQL、获取连接、提交/回滚
  需要等真实结果；单次同步 Yjs 运算不能被定时器抢占，阶段边界和应用增量之间会再检查预算。
  已发出的 COMMIT 成功，即使返回时超预算，也按成功处理，不删除已发布对象。
- 45 秒只留出余量，不保证数据库收尾一定能在 15 秒内结束。数量/字节/年龄保护仍可能触发。
- 导出确认仍默认等待 15 秒；慢合并期间立即导出仍可能超时，本次不改变导出等待策略。
- 持续编辑可能推迟合并，增加已落库增量与冷加载回放成本；没有新增后台定时强制合并或数据库全表扫描。
- 并发限制作用于同一协作服务实例，不构成多实例房间归属/分布式锁方案，也不保证 CPU 计算无卡顿。

## 2026-12-14：保存积压诊断日志

本轮仅增加观察信息，不改变 SQL、事务边界、批处理大小、积压阈值、快照预算、暂停/手动恢复、
异常空房间清理规则。不增加查询、重试、外部日志服务、第三方依赖或数据库字段。

### 输出时机

- `collaboration_persistence_backlog`：每次健康房间触发积压暂停时输出一条 JSON 日志。
- `collaboration_persistence_operation`：MySQL 单次保存失败，或保存完成耗时达到 **1000ms**
  时输出；保存/快照操作仍在执行时，每 **5000ms** 输出一条 `outcome=in_progress`。
  正常快速保存不输出。进度定时器不延长进程存活，操作结束即清理，不取消或重试 SQL。
- 原 `Collaboration snapshot compaction slow or failed.`：继续在快照失败或总耗时达到 5 秒时
  输出，新增 `operationId`、`failedSubstage`、`detailStageMs` 和有界错误分类。

`documentId` 沿用持久化接口的协作标识，即 `collaborationKey`，不保证等于业务表主键。
`operationId` 为每个保存批次/合并操作的临时 UUID，可关联进度、最终结果和积压时的在途操作；
重试是新的操作 ID，不是每个单元格操作的 ID。时间戳为 UTC，内网北京时间需加 8 小时。

### 积压日志重点字段

| 字段 | 含义 |
| --- | --- |
| `trigger` | `pendingMaxUpdates` / `pendingMaxBytes` / `pendingMaxAgeMs`，实际进入暂停的触发入口 |
| `limits` | 此房间实际生效的批次及积压限制，不需要猜测 ConfigMap 是否覆盖默认值 |
| `pendingUpdates` / `pendingBytes` / `oldestPendingMs` | 本房间待确认队列，包含正在提交且尚未确认的批次 |
| `receivedUpdates` / `savedUpdates` | 本次房间生命周期收到/确认保存的原始 Yjs 更新数，不是单元格数或 SQL 行数 |
| `connections` / `runnerActive` | 当前房间连接数及顺序保存 runner 是否运行 |
| `activeOperation` | 本房间当前保存或快照操作的 ID、耗时、阶段和原始批次大小；尚未开始时为 null |
| `storageOperation` | 同一个操作 ID 在 MySQL 适配器中的实时阶段和耗时；非 MySQL/无在途操作时为 null |
| `activeCompactions` / `deferredCompactions` | 当前实例合并执行/延期数，不是此文档或整个集群的数量 |

### 阶段与判断

保存阶段为 `connection`、`beginTransaction`、`lockDocument`、`updateDocument`、`insertUpdate`、
`commit`，失败后还有 `rollback`。获取连接慢可能涉及连接池等待/建连；`lockDocument` 是
`SELECT ... FOR UPDATE`，其耗时包含 SQL 执行/网络/锁等待，**仅凭日志不能证明就是锁竞争**。

快照保留原 `readDatabase` 汇总，同时在 `detailStageMs` 细分 `beginTransaction`、`lockDocument`、
`readSnapshotMetadata`、`readUpdates`；发布阶段细分 `publishSnapshot`、`deleteUpdates`、
`deleteSnapshotMetadata`。下载、合并编码、上传、提交及回滚仍单独记录。
`readDatabase` 与其子阶段重叠，不能全部累加为总耗时。

进度日志中 `stage` 是此刻未完成的阶段，`stageElapsedMs` 为已等待时长，`stageMs` 是已结束阶段。
操作失败后看 `failedStage`（快照原日志另有 `failedSubstage`）和各阶段耗时；完成时 `stage=null`
属正常。SQL 未返回也能输出进度和积压快照，但同步 JS 阻塞时定时器同样会延迟，不能当作独立 CPU 监控。

错误仅允许类别、标准错误码、数字 errno 和五位 SQLSTATE，不输出错误正文、SQL/参数、文档正文、
图片、对象键、Cookie、Token 或数据库凭据。诊断仅保留在途操作的少量数字，不缓存历史或内容。
日志输出故障不会把成功提交改为失败；依然有少量计时/定时器开销，不宣称零性能成本。

### 内网部署与取日志

仅重新构建并更新 **Collaboration 镜像的两个副本**，无需修改 Web/API/Conversion、ConfigMap
或数据库。按既有固定分片维护发布流程操作，不在未备份的异常房间仍有未保存内容时直接重启。

在监控平台查看两个协作实例相同时间段的完整日志，搜索以上两个 `collaboration_persistence_*`
事件和原快照/丢弃日志；优先按压测报告的文档标识筛选，再用 `operationId` 串联。
不要把其他文档的慢快照直接当作当前文档积压原因。也可分别导出两个 Pod 的日志：

```bash
kubectl logs -n <命名空间> <协作Pod名称> --since=15m --timestamps > collaboration.log
```

发生后提供：积压 JSON 整行、同文档同 operationId 的进度/完成日志，以及同时间段快照与
`Discarding unsaved increments...` 记录。保留完整导出，避免仅截错误标题而丢失字段。
这些信息用于定位池等待、SQL、提交或存储阶段；数据库锁归因仍需结合 GreatDB 慢 SQL/锁等待。

**这不是数据安全修复**：暂停后无人房间仍可能按原策略丢弃待保存队列，日志不能保证保存成功。
排障时建议保留真实浏览器连接并备份，避免把压测脚本退出后自动清理误认为数据均已落库。

验证入口：`npm run verify:persistence-diagnostics`。覆盖快速保存静默、每个 SQL 子阶段、
慢保存、进行中进度/定时器清理、快照细分、数量/字节/年龄触发、同批次关联和诊断故障隔离；
另需执行现有 `verify:persistence`、`verify:compaction`、预算/导出确认回归及类型检查/构建。

本轮结果：25 项诊断专项、既有协同/持久化/预算/快照超时/导出确认回归及生产构建通过，
构建保留既有第三方 PURE / use client / 大分包警告。真实本机 MySQL/S3 回归通过，另在本次
临时文档上主动持有行锁，准确捕获相同 operationId 的 `lockDocument` 等待，释放后排空、
手动恢复和重新读取通过；测试使用专用 150ms 积压期限，不改变生产默认 45000ms。
30 客户端慢上传/300 增量故障回归通过，但不代表内网 GreatDB 原因已确认或 100 人容量已验收。
仅创建并清理测试专属账号、文档和对象，没有连接内网环境或重启原服务。

## 2026-12-15：连续吞吐、快照计数与事件循环采样

继续只增加诊断，不改变任何保存/快照 SQL、执行顺序、阈值、超时、恢复或清理规则。
不增加依赖、DDL、ConfigMap 或压测脚本参数。新日志仍为一行 JSON，不记录正文或认证信息。

### 新日志及输出频率

| event | 时机与用途 |
| --- | --- |
| `collaboration_persistence_throughput` | 每 5 秒汇总有活动、待保存或在途操作的文档；暂停触发时补采，释放前补最后窗口。完全空闲房间不输出 |
| `collaboration_persistence_compaction` | MySQL 快照实际开始和结束各一条，分别为 `phase=start/end`；快速成功也记录，仍保留原慢/失败日志 |
| `collaboration_persistence_runtime` | 与吞吐共用采样周期，每实例一条；本窗口无文档活动则不输出。积压暂停时补采 |

保留原 `collaboration_persistence_operation` 慢操作进度/失败日志和
`collaboration_persistence_backlog` 暂停现场。正常快速保存仍不逐次打印。
实例只增加一个汇总定时器和一个 Node 原生事件循环监测器；房间只保存数字累计值，不保留历史。
关闭时停止采样并释放监测器，日志输出失败不改变已提交或暂停的结果。

### 关联与吞吐字段

`instanceId` 为固定分片 ID，未配置分片时为主机名；`processInstanceId` 区分本次服务诊断实例，
`pid` 为进程 ID；`roomInstanceId` 区分同一文档的重新建房。
相同 `processInstanceId + sampleId` 关联一次周期/暂停采样的吞吐和实例指标。
释放末段为 `sampleReason=detach, sampleId=null`，不额外采实例指标。
`operationId` 关联具体保存/快照与原有分阶段进度。

| 吞吐字段 | 含义 |
| --- | --- |
| `windowMs` | 此文档实际采样窗口毫秒；定时器延迟时窗口增长，速率仍除以实际时长 |
| `receivedRawUpdates / receivedRawBytes` | 本窗口收到的原始 Yjs 更新事件数/字节；初始加载的历史不计入 |
| `committedRawUpdates / committedBatches` | 本窗口适配器确认成功的原始更新数/保存批次数；MySQL 每批插入一条增量记录 |
| `committedRawBytes / committedMergedBytes` | 成功批次的合并前/合并后字节，不是网络压缩后流量 |
| `receivedRawUpdatesPerSecond / committedRawUpdatesPerSecond / committedBatchesPerSecond` | 对应数量除以实际窗口秒数，可比较输入与保存速度 |
| `batchRawUpdatesMean/Max / batchMergedBytesMean/Max` | 成功保存批次的平均/最大原始更新数及合并后字节；无成功批次时均值为 null |
| `mergeMsTotal/Max / saveMsMean/Max` | 成功批次合并耗时，以及调用保存适配器至确认返回的平均/最大耗时 |
| `failedBatches` | 本窗口合并或保存失败的次数，不计作成功提交 |
| `totals` | 本房间生命周期累计收到原始更新、确认提交原始更新和成功批次；重建房间后归零 |
| `acknowledgedRawUpdates` | 原有房间队列确认序号；房间开始销毁后迟到的成功提交可计入 committed，但原逻辑不再推进此序号 |
| `pendingUpdates / pendingBytes / oldestPendingMs` | 队列现状，包含等待提交确认的批次；并非 SQL 表剩余行数 |
| `activeOperation / storageOperation` | 此刻 runner 的保存/合并状态，以及同一操作在适配器中的具体在途阶段 |

`saveMsMean/Max` 仅包含**已结束且成功**的保存；卡住未返回时重点看 `storageOperation.stage`
和 `stageElapsedMs`，不能把空均值或低成功均值理解成当前 SQL 正常。
快照的开始/完成/失败次数及完成耗时另以 `compactionsStarted/Completed/Failed`、
`compactionMsTotal` 汇总；跨窗口的操作按开始和完成分别归入对应窗口。

### 快照触发原因与计数口径

`trigger` 为 `threshold`（原始更新累计达到阈值且队列已排空）、`room_release`（空房间释放）
或 `shutdown`（原策略允许关闭时合并）；直接调用适配器而无房间上下文时为 `direct`。
延期后重新获得名额的阈值合并仍为 `threshold`，没有实际执行则不输出开始日志。

`compaction.thresholdRawUpdates` 明确阈值的单位；`trackedRawUpdates / trackedRawBytes /
trackedSaveBatches` 是本次建房以来、上次成功快照之后观察到的成功保存增量数/字节/批次，
不包含加载前的历史。失败不重置，成功才重置。无需把 500 条原始更新误认为 500 条 SQL 记录。

`sqlUpdateRows / sqlUpdateBytes` 是本次快照**实际从数据库读出**的增量行数/字节，
`snapshotBytes` 为本次编码生成的快照字节；尚未完成对应阶段时为 null，实际没有增量行为 0。
读取后即同步到在途诊断，下载/上传卡住时也能看到。
原慢快照日志的 `updateCount` 沿用旧含义（SQL 行数），新增明确命名的别名。
原保存日志 `updateCount` 则是原始更新数；新日志优先使用明确的 raw/batch/sql 字段。

例如 501 条原始更新合并为 6 个成功保存批次，只新增 6 条 SQL 记录；随后快照可能删除
已覆盖的增量行。**不能只看表里剩余的行数判断吞吐或数据是否丢失。**

### 实例指标与排查方法

`eventLoopDelayP99Ms / eventLoopDelayMaxMs` 单位均为毫秒，由 Node 原生 20ms 分辨率监测器采样；
无样本为 null。正常值也可能接近 20ms，不能见到非零就认定阻塞。
`eventLoopUtilization` 为本采样窗口事件循环活跃比例（0～1），不是 Kubernetes 多核 CPU 百分比。
`timerDelayMs` 为周期采样的额外延迟，暂停补采时为 null；同步 JS 阻塞时日志本身也会晚到。
这些是**实例**指标，不能单独归因到某个文档。

排查顺序：

1. 对比同一文档的接收/提交速率与 `oldestPendingMs`，确认真实输入量及积压是否持续增长。
2. 若 `activeOperation.operation=compact`，按同一 operationId 查看快照开始/进度/结束，
   区分 `readDatabase` 子阶段、`download`、`mergeEncode`、`upload` 和提交；同房间新保存会等待合并完成。
3. 若 `storageOperation.stage` 长时间为 `connection`、`lockDocument`、`insertUpdate`、`commit` 等，
   且同窗口实例事件循环延迟较低，优先核查连接池、数据库/网络及事务等待。
4. 若事件循环延迟、利用率或采样延迟明显升高，同时多个阶段/房间变慢，优先检查 JS 计算、广播、
   GC 和 Pod CPU 调度。应用测得的 SQL 耗时也包含回调等待，此时不能直接归因数据库。

三类瓶颈可以重叠；日志帮助定位等待环节，数据库锁的最终归因仍需 GreatDB 锁等待/慢 SQL 证据。
这次没有改变导致暂停的阈值，也不代表内网 100 人问题已修复或复现。

### 部署和收集

只重新构建并更新 **Collaboration 镜像的两个副本**，压测工具和其他三个镜像无需更新。
沿用前述固定分片维护发布方式。开始压测前收集两个副本日志，覆盖开始至暂停后至少 30 秒，
保留原有错误和新 JSON 行，可在已导出的日志文件中筛选：

```bash
rg 'collaboration_persistence_|Collaboration persistence|Collaboration snapshot|Discarding unsaved' collaboration.log
```

需保留对应 runtime 行；只筛选 documentId 会丢失实例指标。

如果事件循环已明显延迟，下一步用 [CPU Profile 采集](./collaboration-cpu-profile.md)
定位现有服务进程的耗时函数；单文件采集工具可复制到当前 Pod，无需重新构建镜像。

本轮验证：`verify:persistence-diagnostics` **33/33** 通过，覆盖实际采样时长、空闲静默、
延迟窗口、事件循环阻塞、快照起止/SQL 计数、501 条增量与 6 批保存、房间重建计数重置、
失败不计成功、销毁期间迟到提交及诊断故障隔离。现有持久化、协作连接、预算/恢复、
快照超时和导出确认回归通过；本机真实 MySQL/S3（含主动行锁积压）及生产构建通过，
只保留原有第三方打包提示。未连接内网、未更新镜像，也未调整性能限制。

## 验收

| 验证 | 结果 |
| --- | --- |
| `verify:compaction` 专项 | 共享预算而非每步重新计时、上传真实收到取消、超时不发布/删增量、迟到连接归还、提交超时成功不误删、旧对象清理不阻塞新保存、清理容量/取消、排队增量优先、并发名额不阻塞其他房间、延期房间释放、恢复/关闭排序、配置校验通过 |
| `verify-snapshot-timeout.ts` | 真实 S3 HTTP 下载/上传/删除取消，含停滞响应体；回滚、连接释放、提交不明确保护通过 |
| `verify-persistence-budgets.ts` | 批量/字节/年龄保护、确认序号、手动恢复与空房间清理通过 |
| `verify-persistence-recovery.ts`、`verify-export-confirmation.ts` | SQL 错误暂停、不自动重试、连接保留、恢复与导出冻结/代际/权限通过 |
| `verify:persistence` 中 LevelDB 生命周期和 resilience | 空文档、房间隔离、回收重进、重启恢复、版本替换、失败可见性通过 |
| `verify:mysql-persistence` | 真实 MySQL/MinIO 顺序、回滚、刷新恢复、版本替换通过；新增 30 个 WebSocket 客户端在慢上传期间产生 300 个更新，合并总预算取消后全部落库，所有客户端保持正常连接/持久化状态，后续编辑与新的成功快照重载完整 |
| `verify:document-versions` | 真实版本上传、元数据、下载与删除通过 |
| `playwright.detail-regression.config.ts` | 真实四服务、MySQL/S3 的 5/5 浏览器用例通过：表格/Word 导入图片、编辑、双端协同、刷新、导出、只读图片回放、版本保存/预览/恢复/删除 |
| 类型检查、生产构建 | 通过；仅保留已有打包指令/大 chunk 提示 |

故障测试使用缩短预算以稳定、快速验证处理顺序；真实存储测试中的慢上传为可取消的注入等待，
其余 MySQL、基准快照下载和成功快照上传均真实执行。另有独立真实 HTTP/S3 取消测试。
30 客户端测试是正确性回归，不是持续容量、P95 延迟或正式生产性能承诺。
测试使用唯一夹具并清理自己创建的账号、文档与对象，没有清空用户数据。
