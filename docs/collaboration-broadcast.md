# 协作广播优化与验证

更新于 2026-12-28。前期定位见 [CPU Profile 分析](./collaboration-cpu-profile-analysis-2026-12-16.md)。

## 更新与回退

1. 升级至 1.5.9 时先等待待保存增量清空，按固定分片维护流程更新所有 Collaboration 副本，
   再更新 Web、刷新表格页并使用压测工具 v1.5.0。API、Conversion、数据库和 Nginx 无需调整。
   新旧客户端可在同一房间使用。旧 Web、旧工具仍接收完整格式，新客户端连接旧服务时也使用完整格式。
   默认无需修改 ConfigMap。可在 `server.env` 独立设置下列选项并重启协作服务。

   | 环境变量 | 默认 | 作用 |
   | --- | --- | --- |
   | `COLLABORATION_AWARENESS_COMPACT` | `true` | 开启已声明支持的表格连接下行精简。设为 `false` 恢复完整格式 |
   | `COLLABORATION_AWARENESS_WINDOW_MS` | `40` | 房间合并窗口，整数 1–100 ms。可对照 20、40、60 |

   设为 `false` 和 `20` 可恢复 1.5.8 的状态传输和等待策略。错误配置会阻止启动。
2. 1.5.8 默认开启有限流水线。检查吞吐日志中的 `socketPipeline`。
   在 `server.env` 设置 `COLLABORATION_SOCKET_PIPELINE=false` 并重启，可切回上一批回调全部完成再写下一批的模式，
   保留分级告警、消息统计和 TCP 采样。配置仅影响采用批处理的房间。
3. 服务端批处理默认开启。需要隔离服务端改动时，在 server.env 设置
   `COLLABORATION_BROADCAST_BATCHING=false`，按原流程重启协作副本恢复依赖库的即时广播。
   这会关闭房间广播统计和批量写出背压控制。心跳和关闭日志保留。Web 和工具可保留本地状态过滤。环境启用了依赖库的旧
   YPERSISTENCE 或 CALLBACK_URL 集成时沿用原广播方式。项目自有的 MySQL 持久化不受此限制。

## 消息顺序与边界

- 表格、文档和压测工具的每个 Provider 只发布自己的 clientID，保留心跳和退出。
  这依赖当前 y-websocket 3.1 的事件处理器及 disableBc 配置，升级依赖时复测。
- Web 表格与压测工具通过 `awareness=compact-v1` 声明接收能力。上行统一保持标准格式。
  服务端每批最多编码两种下行帧。类型 6 仅改变单个状态的 JSON 表示，保留 ID、时钟及完整用户信息。
  四项数组依次为用户 ID、姓名、颜色、选中表，空选区隐含。第五项 null 表示明确释放。
  编辑时追加占用 ID、编辑表（null 表示同选中表）、起始行列和结束行列，共十项。
  接收端先还原状态，再交给原 Awareness 协议。首次同步、离线移除、非空选区、未知扩展
  和未声明能力的接收端都使用标准类型 1。无需缓存上一次身份，Word 不请求精简格式。
- 服务端立即应用状态。每个房间从首条事件起默认等待约 40ms，按客户端合并不同人的状态，
  重复 ID、离线、内容、控制消息、新加入、64 个 ID 或约 1000 字节的批次预算均可提前发出。
  保留各次状态的协议时钟和 null 移除。单次较大事件独立发送。
- 每条内容增量仍独立发送，内容前先发已排队的占用。解锁、保存状态和导出确认共用连接的有序队列。
  初始持久化状态在注册连接前直接发送。Yjs 合并规则、保存确认条件和 45 秒保护阈值不变。
- 各连接约 5ms 聚集写出，同一连接每轮最多 32 帧、256 KiB，大帧单独处理。
  多个连接轮转，约 2ms 后让出事件循环。时间均为调度目标，压缩、网络和主线程繁忙会进一步延迟。
- 1.5.8 按连接保持原顺序调用 ws.send，允许上一批还有未完成的写回调。
  每条连接最多在途 64 帧、256 KiB 应用数据。超出软预算的大同步帧必须单独写出。
  Socket 需要 drain 时停止提交，等待 drain 后按剩余在途预算调度，帧上限暂收紧到 8。
  已提交的帧不会被取消。写出完成后逐步增加额度，完全排空后恢复默认上限。
  各连接共享轮转调度器，单个连接等待期间不占用其他连接的发送额度。
- 远端高亮、占用和解锁可能稍晚。并发抢占沿用较小连接 ID 获胜的软锁规则，
  若双方在收到占用前就提交，最终值由 Yjs 合并决定，无法保证保留同一格的两个输入。
- 单连接待发及正在写出的帧超过 2048 条，或待发字节加上在途应用字节和 ws 缓冲量两者中的较大值超过 128 MiB，
  将以 1013 关闭该连接，避免继续累积。重连需重新同步，压测工具按原策略停止。
  暂停、关闭或权限撤销可能中断未确认的输入，不能仅凭客户端一致判定数据已持久化。
  原有异常空房间释放可能丢弃未保存增量的策略仍在，关注 Discarding unsaved increments。

## 如何看日志

每个有活动的房间约每 5 秒输出 `collaboration_broadcast_throughput`，最后一条连接退出时补报。
用 instanceId、pid、documentId 和时间范围对照 persistence 日志。broadcastRoomId 单独标识
广播房间生命周期，与持久化 roomInstanceId 不同。跨窗口合并时按多窗口求和比较。

| 指标 | 口径 |
| --- | --- |
| awarenessWindowMs / awarenessCompact / awarenessCompactPeers | 配置窗口、开关和采样时实际使用精简协议的连接数。最后退出时连接数为零 |
| awarenessFlushes | 按批计数。timer 到期、content 内容提交、ordered 同步或控制、join 加入、duplicate 重复 ID、removal 移除、bytes 字节、clients 数量、format 格式切换。一次只记首个触发原因 |
| awarenessWaitMsMean / awarenessWaitMsTotal | 从首条状态到发出批次的平均和总等待毫秒，独立于后续写出队列 |
| awarenessBatchClientsMean / awarenessBatchClientsMax / awarenessFlushedClients | 每批平均、最大和已发批次累计的状态记录数。跨窗口按发出时计 |
| awarenessCompactDeliveries / awarenessBytesSaved | 类型 6 目标投递数，以及与相同批次完整格式相比节省的应用字节。按入队目标计算，不含首次同步、传输压缩和 TCP 开销 |
| awarenessIncoming / awarenessEvents / awarenessClients | 收到的状态帧、应用后的更新事件和涉及的客户端记录数。事件还可能来自本地断线清理 |
| awarenessBroadcasts / contentBroadcasts | 合并后的状态广播次数、内容增量广播次数，均未乘连接数 |
| awarenessDeliveries / contentDeliveries | 广播目标连接次数，含发送方，未扣除随后断开的连接 |
| framesSubmitted / bytesSubmitted | 调用 ws.send 提交的帧和应用层字节，含同步与控制帧，不代表对端已处理 |
| framesPerSecond / bytesPerSecond | 上述提交数按实际窗口长度换算 |
| submittedByType / submittedBytesByType / completedByType | 每类提交帧数、提交应用字节、成功写回调帧数。提交和回调可能跨窗口 |
| inFlightFramesMax / inFlightBytesMax / writeCallbackMsMax | 本窗口新提交时单连接最大在途帧数、应用字节数，以及成功回调的最长等待毫秒数 |
| slowEpisodes / slowRecoveries | 本窗口首次检测到停滞和重新出现写出进展的次数 |
| writeBatches / multiFrameBatches | 写出轮数、其中包含多帧的轮数。受压缩影响，不能当作系统调用次数 |
| queueFramesMax / queueBytesMax | 单连接待发及写出中帧峰值、按 128 MiB 保护线口径计算的字节峰值 |
| queuePeakConnectionId | 本窗口首次达到最高帧数的连接标识。不同窗口可能对应不同连接 |
| drainWaits / pressureRecoveries | 等待底层 drain 次数、积压达到 128 帧后完全清空的次数 |
| queueWaitMsMax / awarenessWaitMsMax | 最长写出排队时间、状态合并等待时间，单位为毫秒 |
| schedulerYields / sendErrors / slowDisconnects | 主动让出次数、写出错误、超限断开次数 |

分类包括 `awareness` 在线状态、`content` 文档增量广播、`sync` 协议初始同步与回复、
`control` 保存状态等应用控制消息。只统计进入 BroadcastWriter 的帧。WebSocket Ping/Pong、
连接注册前直接写出的消息不在其中。单连接日志的 `queuedByType` 和 `inFlightByType` 分别统计待发和在途帧，
两者之和对应连接积压，不能把提交次数当成客户端确认。四类消息都保留原有顺序，不额外合并和丢弃状态帧。

## 单连接排查

在同一实例按文档 ID 定位 `collaboration_broadcast_throughput`，再用
`queuePeakConnectionId` 找同一 `connectionId` 的事件。每次建立连接生成新 ID。
日志时间为 UTC。日志不写入工号、Cookie、单元格内容或对端提供的关闭文本。

| 事件 | 触发与判断 |
| --- | --- |
| `collaboration_socket_backpressure` | 同一次积压首次到达 128、512、1024、1536、2048 帧时记录 `high`。排空后记录 `recovered` 并重新计数。拒绝下一帧时记录 `disconnect` 和触发项 `frames` 或 `bytes` |
| `collaboration_socket_slow` | 有待发或在途帧时，每 500 ms 检查一次。3、5、10 秒无成功写回调分别收紧在途帧上限到 16、4、1，此后每 10 秒记录一次。恢复成功写出时记录 recovered。无新增断开定时器 |
| `collaboration_socket_tcp` | 停滞、心跳延迟或积压超限时按需异步采样。按 connectionId 和 requestedAt 对齐，可能晚于关闭日志 |
| `collaboration_socket_heartbeat_delayed` | 30 秒检查时首次缺少有效 Pong，保留连接并发出第二个 Ping |
| `collaboration_socket_heartbeat_recovered` | 第二次检查前收到原探测或重试的匹配 Pong，清零连续超时。用 `recoveredSequence`、`recoveredRttMs` 定位回复，`recoveryElapsedMs` 从首次发起探测算起 |
| `collaboration_socket_heartbeat_timeout` | 连续两次超时，按 4008 发起关闭。查看 `probes` 中两次探测的序号、已过时间、写回调耗时和 RTT |
| `collaboration_socket_closed` | 每条已加入的连接关闭时记录一次。按 `initiatedBy`、`closeReason`、`serverCloseCode`、`closeCode` 和 `closeDelayMs` 区分关闭请求与实际结果。服务端发起关闭前的状态保留在 `atServerClose` |

`queuedFrames` 为应用层尚未写出的帧数，`inFlightFrames` 为已提交、尚未完成回调的帧数。
`oldestQueuedMs` 是仍在排队的最早一帧的年龄，`lastSendCompletedAgoMs` 是距最近一次批量写出中
成功发送回调的时间。结合 `wsBufferedAmount`、`socketWritableLength` 和 `socketWritableNeedDrain`
区分应用排队和底层写缓冲。写回调只能证明本地写出进度，客户端是否应用内容仍需观察端核对。

例如 `serverCloseCode=1013`、`closeCode=1006` 表示本端因队列超限请求关闭，最终未收到有效关闭帧。
`closeCode` 是服务端本地观察值，对端报告的数字可能不同。没有本端关闭意图且异常断线时，
`initiatedBy=unknown`，需要关联代理和客户端日志。排查时先看批量退出前的第一条异常。

### 如何判断写出停在哪里

1. 对照 `noProgressMs`、`lastWriteStartedAgoMs`、`oldestInFlightMs`、`inFlightBytes`、`waitingDrain`、
   `socketWritableCorked` 和 `wsSenderBufferedBytes`。最后一项根据 ws 8 的 bufferedAmount 减去 Socket writableLength 估算。
   `socketBytesWritten`、`socketBytesRead` 是本端累计计数，不能证明远端收到。慢连接 recovered 表示重新出现写回调，
   backpressure 的 recovered 才表示达到过 128 帧的积压已经排空。
2. Linux 按本地与远端地址及端口精确匹配 /proc/net/tcp 或 tcp6。进程内共享扫描，每种表最多每秒一次，
   每次最多读取 4 MiB，读取超时 2 秒。不记录地址、端口和原始系统行。最新已完成采样保存在
   `lastTcpSample`，注意 sampledAt 与当前事件的时间差。只有 tcpStatus=ok 才能解释数值。
   unsupported 表示非 Linux，no_endpoint 表示地址不可用，not_found 表示连接已消失或没有匹配行，
   unavailable 表示不可读取或读取超时，scan_limit 表示达到扫描预算，malformed 表示字段不匹配。
3. `tcpState` 为内核十六进制状态，01 表示 ESTABLISHED。`tcpSendQueueBytes` 包括未确认数据，
   `tcpReceiveQueueBytes` 表示接收队列。对照连续样本检查发送队列是否增长。
   `tcpTimerActive=1` 表示重传计时器活动，4 表示零窗口探测计时器活动。
   `tcpUnrecoveredRto` 是当前未恢复的重传超时计数，不代表累计丢包量。
   `tcpZeroWindowProbes` 源自内核 probes_out，只在零窗口探测上下文解释，不能由单个样本判定故障。
   详见 [Linux 内核字段说明](https://docs.kernel.org/networking/proc_net_tcp.html)。
4. 这些数据只反映 Collaboration 到直接 TCP 对端的一段。代理转发时，对端接收窗口受限也可能由下游停读引起。
   定位 Nginx 内部、代理到客户端一段仍需代理记录和压测心跳明细。采样失败不会中断发送。

### 双端心跳核对

服务端每 30 秒发一个 WebSocket 控制帧 Ping。首次约在建连 30 秒时发出，持续无回复约在
建连 90 秒时发起关闭，较之前多保留一个周期。计时取决于事件循环的实际调度。
仅本轮原探测和重试的原样回显有效。旧轮次、重复回复和普通业务消息不刷新心跳。
关闭开始后到达的 Pong 只补充关闭日志。网络错误、写失败、权限变化及队列超限仍按原逻辑处理。
重试后两次探测只需一条有效回复，不能用累计 `pingSent - pongReceived` 判定连续超时。

1. 正常心跳不逐条打印。按 `connectionId` 查异常事件和关闭记录。`pingWritten`、`pingWriteMs`
   和 `pingRttMs` 对应最近发出的探测。原探测迟到时以 `probes[].sequence` 对应的 RTT 为准。
2. 在同一档位的 `heartbeat.jsonl` 按 `connectionId` 和 `sequence` 查 `ping_received` 和
   `pong_written` 或 `pong_error`。脚本记录 UTC 收包时间、服务端发起时间、客户端缓冲字节数及
   `pongWriteMs`。跨机器比较绝对时间前先校时。写回调完成不保证对端收到。
3. 若服务端写出慢，检查该连接排队和 `socketWritableNeedDrain`。若客户端写出慢，检查压测机事件循环和缓冲。
   双端写出快而服务端收包晚时，结合代理、链路及两端调度排查。先核对工具的 `logError` 和 `droppedRecords`。
   客户端从未收到带标识的 Ping 时没有连接 ID，不能靠日志缺行推断丢包。

工具 v1.5.0 会在 `heartbeat.jsonl` 的 `unexpected_close` 附上 `socket` 和最近约一分钟的
`history`。先看 `firstUnexpectedClose.source`。若为 `provider_watchdog`，代码 0 表示
y-websocket 3.1 本地超时。对照 `providerSilenceMs`、`lastMessageAgoMs`、Ping/Pong 和各次
`bytesRead` 判断是否仍有底层收包。原生关闭为 `websocket_close`，其他本地关闭为 `provider_local`。
Node 流缓冲区和本地端口仅作辅助，不能证明 TCP 零窗口或确定代理责任。

## 验证范围

1.5.9 使用真实协作进程、内存房间、模拟登录和独立压测进程，在本机回环比较同一代码的三组配置。
100 编辑端和 1 观察端，每人每 3 秒发起一次，编辑停留 800ms。每组预热 3 秒后采样 30 秒，
各发送并观察到 1000 次写入。应用接收量取压测工具的 `payloadTraffic`，含最后在途传播。

| 精简开关 | 窗口 | 接收字节 | 接收消息数 |
| --- | --- | ---: | ---: |
| 关 | 20ms | 48,554,134 | 204,727 |
| 开 | 20ms | 24,334,637 | 204,929 |
| 开 | 40ms | 24,379,885 | 203,414 |

默认设置比第一组少约 49.8% 应用字节。40ms 组稳态多由内容提交提前发出，消息数降幅不足 1%。
另跑默认配置 180 秒，6000 次编辑全部观察到，超时为零，所有客户端、新连接及保存确认均通过。
这些结果未验证内网代理、真实持久化或长时间断线率。


1.5.8 本机回环验证使用 100 个编辑端、两个观察端，每人每 3 秒编辑一次，共 20 轮。
对一个观察端的服务端 Socket 额外 cork 约 6.2 秒，另一观察端期间收到 207 次写入。
慢连接峰值 421 帧，检测到 3 秒、5 秒停滞后恢复并清空。所有原连接和一个新加入端的 2000 个值一致。
本次只验证内存文档和发送恢复，未经过 Nginx、外部数据库或 K8s。

运行 `npm run verify:broadcast` 检查快速编辑、心跳、同一时钟移除、队列隔离、轮转、
新加入和断线。运行 `npm test --prefix tools/collaboration-load-test` 检查独立工具。

本机 Node 24 回环实验使用真实服务和压测客户端，同一进程运行，保存适配器延迟约 5ms
后应用到内存 Y.Doc。100 个编辑端错开 30ms，各自每 3 秒启动一次，停留 800ms。
180 秒共 6000 条内容和 12000 条编辑状态上行。编辑端、观察端、新加入端与内存保存结果
的 2600 个单元格均与期望值一致。去除首尾窗口后，11672 次状态事件合为 6051 次广播。
另以本机真实 MySQL 和对象存储验证六份新文档、每文档四个用户的保存确认和关闭服务后冷读。

加入背压控制后的独立本机回环验证沿用 100 人、3 秒间隔、800ms 停留和 180 秒时长。
除正常观察端外，额外加入一条观察连接，在服务端将这条连接的 Socket 写出暂停 6 秒。
正常观察端在暂停期间收到 200 次修改，慢连接积压峰值 414 帧，恢复后清空。
正常观察端累计收到 6000 次修改，内存保存适配器确认 6000 条增量，所有编辑端、两个观察端、
新连接及内存保存层的 2600 个最终值通过核对。另用暂停读取的回环 TCP 客户端验证真实
`drain` 后 400 帧按序到达。2026-12-18 本机回环复测中，原探测约 30.9 秒后回复的连接恢复，
始终无回复的连接约在建连 90 秒后收到 4008。

内网对照时使用相同版本的客户端、相同人数与编辑频率，分别关闭和开启服务器批处理。
观察脚本计划达成率、传播延迟、最终值、新连接和保存确认，结合每个分片的事件循环延迟、
最老积压和已确认增量。检查 1013、权限撤销、同格抢占及重连。单独核对真实存储冷读。
本机实验没有覆盖内网 GreatDB、代理、浏览器渲染及多 Pod 环境。
