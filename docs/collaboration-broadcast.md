# 协作广播优化与验证

更新于 2026-12-18。前期定位见 [CPU Profile 分析](./collaboration-cpu-profile-analysis-2026-12-16.md)。

## 更新与回退

1. 确认房间没有待保存增量，按原有固定分片运维流程更新所有 Collaboration 副本。
   更新 Web 后刷新已有页面。旧页面仍可连接，但会继续回传收到的状态。
2. 使用独立工具 v1.4.0，复制原有的 users.txt 和自定义配置。命令行参数不变。
   已部署上一版广播优化时，本次心跳改动只需更新 Collaboration 和压测工具。浏览器自动回显 Ping 载荷。
   单独更新服务端不会消除旧客户端的上行回传。无需更新 API、Conversion、DDL 或分片表。
3. 服务端批处理默认开启。需要隔离服务端改动时，在 server.env 设置
   `COLLABORATION_BROADCAST_BATCHING=false`，按原流程重启协作副本恢复依赖库的即时广播。
   这会关闭房间广播统计和批量写出背压控制。心跳和关闭日志保留。Web 和工具可保留本地状态过滤。环境启用了依赖库的旧
   YPERSISTENCE 或 CALLBACK_URL 集成时沿用原广播方式。项目自有的 MySQL 持久化不受此限制。

## 消息顺序与边界

- 表格、文档和压测工具的每个 Provider 只发布自己的 clientID，保留心跳和退出。
  这依赖当前 y-websocket 3.1 的事件处理器及 disableBc 配置，升级依赖时复测。
- 服务端立即应用状态。每个房间从首条事件起等待约 20ms，按客户端合并不同人的状态，
  重复 ID、离线、内容、控制消息、新加入、64 个 ID 或约 1000 字节的批次预算均可提前发出。
  保留各次状态的协议时钟和 null 移除。单次较大事件独立发送。
- 每条内容增量仍独立发送，内容前先发已排队的占用。解锁、保存状态和导出确认共用连接的有序队列。
  初始持久化状态在注册连接前直接发送。Yjs 合并规则、保存确认条件和 45 秒保护阈值不变。
- 各连接约 5ms 聚集写出，同一连接每轮最多 32 帧、256 KiB，大帧单独处理。
  多个连接轮转，约 2ms 后让出事件循环。时间均为调度目标，压缩、网络和主线程繁忙会进一步延迟。
- 每条连接只允许一批广播帧在写出。当前批次的发送回调全部完成、底层 Socket 可写后，
  再将这条连接放回调度队列。遇到 `writableNeedDrain` 时等待 `drain`，
  两个条件到达的先后顺序不影响恢复。其间新帧按顺序排队，其他连接继续发送。
  这可以减少交给 ws 库的未完成写入。长期无法恢复的连接仍会触发保护。
- 远端高亮、占用和解锁可能稍晚。并发抢占沿用较小连接 ID 获胜的软锁规则，
  若双方在收到占用前就提交，最终值由 Yjs 合并决定，无法保证保留同一格的两个输入。
- 单连接待发及正在写出的帧超过 2048 条，或待发数据加 ws 缓冲量超过 128 MiB，
  将以 1013 关闭该连接，避免继续累积。重连需重新同步，压测工具按原策略停止。
  暂停、关闭或权限撤销可能中断未确认的输入，不能仅凭客户端一致判定数据已持久化。
  原有异常空房间释放可能丢弃未保存增量的策略仍在，关注 Discarding unsaved increments。

## 如何看日志

每个有活动的房间约每 5 秒输出 `collaboration_broadcast_throughput`，最后一条连接退出时补报。
用 instanceId、pid、documentId 和时间范围对照 persistence 日志。broadcastRoomId 单独标识
广播房间生命周期，与持久化 roomInstanceId 不同。跨窗口合并时按多窗口求和比较。

| 指标 | 口径 |
| --- | --- |
| awarenessIncoming / awarenessEvents / awarenessClients | 收到的状态帧、应用后的更新事件和涉及的客户端记录数。事件还可能来自本地断线清理 |
| awarenessBroadcasts / contentBroadcasts | 合并后的状态广播次数、内容增量广播次数，均未乘连接数 |
| awarenessDeliveries / contentDeliveries | 广播目标连接次数，含发送方，未扣除随后断开的连接 |
| framesSubmitted / bytesSubmitted | 调用 ws.send 提交的帧和应用层字节，含同步与控制帧，不代表对端已处理 |
| framesPerSecond / bytesPerSecond | 上述提交数按实际窗口长度换算 |
| writeBatches / multiFrameBatches | 写出轮数、其中包含多帧的轮数。受压缩影响，不能当作系统调用次数 |
| queueFramesMax / queueBytesMax | 单连接待发及写出中帧峰值、排队和 ws 缓冲合计字节峰值 |
| queuePeakConnectionId | 本窗口首次达到最高帧数的连接标识。不同窗口可能对应不同连接 |
| drainWaits / pressureRecoveries | 等待底层 drain 次数、积压达到 128 帧后完全清空的次数 |
| queueWaitMsMax / awarenessWaitMsMax | 最长写出排队时间、状态合并等待时间，单位为毫秒 |
| schedulerYields / sendErrors / slowDisconnects | 主动让出次数、写出错误、超限断开次数 |

## 单连接排查

在同一实例按文档 ID 定位 `collaboration_broadcast_throughput`，再用
`queuePeakConnectionId` 找同一 `connectionId` 的事件。每次建立连接生成新 ID。
日志时间为 UTC。日志不写入工号、Cookie、单元格内容或对端提供的关闭文本。

| 事件 | 触发与判断 |
| --- | --- |
| `collaboration_socket_backpressure` | 同一次积压首次到达 128、512、1024、1536、2048 帧时记录 `high`。排空后记录 `recovered` 并重新计数。拒绝下一帧时记录 `disconnect` 和触发项 `frames` 或 `bytes` |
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

## 验证范围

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
