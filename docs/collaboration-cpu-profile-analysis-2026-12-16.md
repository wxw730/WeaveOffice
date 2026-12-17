# 单文档多人协作 CPU Profile 分析（2026-12-16）

结论：这份协作服务主进程 Profile 的主要热点在 WebSocket 广播发送链路，Awareness 是最大来源。
它支持优先减少状态广播和 Socket 写出开销。具体优化收益仍需对照测试，不能据此认定数据库完全没有等待。

## 输入完整性与采样范围

- 输入为用户提供的 `ccc.txt`，内容是 gzip 压缩后的 Profile 的 Base64 文本；未把原附件或原始 Profile 加入仓库。
- Base64 严格解码、gzip CRC/长度校验和完整 JSON 解析通过。
- 还原后 149846 字节，380 个唯一节点、8353 个样本；全部样本引用均有效，调用树可连通。
- `samples` 与 `timeDeltas` 长度相同；持续 30.248808 秒，采样间隔合计 30.248511 秒。
- SHA-256：`b7738209e91ff16ff8a8e2eb0a7d4aeae164662f4873cafb9dfd200376dcdaf0`。
  附件未保留导出时的 FILE/BYTES/SHA256 标头，未与 Pod 原文件的外部哈希值比对。
- 完整样本数组与之前截断的 `bb.txt` 中保留下来的样本数组完全一致，属于同一份采样。
- 先前终端提示为 `collaboration-0`，原 `aaa.txt` 的日志来自 `collaboration-1`；
  这两份材料不能当作同一实例、同一轮的逐毫秒时序。Profile 不包含可直接映射 UTC 的采集起止时间。
- 样本中空闲约 0.7%，大量样本落在真实协作消息处理/发送路径，采到了繁忙阶段。
  采集无需与压测启动同时发生；应与当轮编辑负载重叠。

## 采样点统计

下表为各分支及其子调用的样本数占比，不是函数调用次数或精确 CPU 使用率；前三行互不重叠。
按 `timeDeltas` 对当前样本近似加权时排序也一致（Awareness 约 60.3%、内容路径约 31.0%、GC 约 1.8%）。

| 路径 | 样本数 | 样本占比 |
| --- | ---: | ---: |
| Awareness 状态处理及广播 | 5078 | 60.8% |
| 内容增量处理及广播 | 2561 | 30.7% |
| 垃圾回收 | 126 | 1.5% |
| 其他（含空闲、回调及接收处理） | 588 | 7.0% |

进一步拆分：

- Awareness 广播处理器子树为 4692 个样本（56.2%），其中发送循环为 4586 个（54.9%）。
- 内容广播处理器子树为 2369 个样本（28.4%）；内容处理路径里的大部分采样同样位于发送。
- 两条广播路径下，原生 `writev` 自身分别为 3596 和 1836 个样本，合计 5432 个（65.0%）。
  这已包含在上表前两行中，不能再次累加。
- MySQL 驱动相关调用栈仅覆盖 4 个采样点（约 0.05%）；持久化实现相关栈约 22 个（0.26%），
  二者可能嵌套。这里只代表主线程采样，异步数据库等待不会等价显示成驱动 CPU 热点。
- 本主线程样本未见明显 zlib 调用栈；不能用主线程 Profile 排除所有工作线程的压缩成本。

## 代码与调用链

Awareness 状态处理：

```text
read-only-websocket-connection.ts: handleMessage
  → y-protocols/awareness.js: applyAwarenessUpdate
  → @y/websocket-server/src/utils.js: awarenessChangeHandler
  → 遍历 document.conns，对每个连接 send
  → ws: send → sendFrame
  → Socket._writev → writev
```

内容增量处理：

```text
handleMessage
  → y-protocols/sync.js: readSyncStep2
  → Y.applyUpdate → cleanupTransactions
  → @y/websocket-server/src/utils.js: updateHandler
  → 遍历 document.conns，对每个连接 send
  → ws: send → sendFrame
  → Socket._writev → writev
```

当前 `y-protocols` 的 `readUpdate` 是 `readSyncStep2` 的别名，普通增量也会经过这个函数。
不能看到 `readSyncStep2` 就认定发生了反复全量同步。

代码对应位置：

- `apps/collaboration/src/read-only-websocket-connection.ts`：接收后立即应用内容/状态消息。
- `node_modules/@y/websocket-server/src/utils.js` 第 79 行、123 行：内容和 Awareness 默认广播处理器。
- 同文件第 84 行、137 行：向房间所有连接逐个发送，包含消息发起连接。
- `node_modules/ws/lib/sender.js` 第 563 行：每帧通常 cork、写入帧头/正文、uncork。
  当前合并覆盖单帧的头和正文，尚非跨多条协作消息的批量写出。
- `tools/collaboration-load-test/lib/client.mjs`：每次模拟编辑含开始/结束两次 editingCell 状态发布。

## 与保存积压的关系

`aaa.txt` 中的已知事实是：百人编辑时事件循环秒级延迟、保存批次最高约 14.35 秒，
连接撤离后原始增量队列迅速排空，所有已接收的 2192 条更新得到保存确认；压测期间未执行快照。

这份 Profile 对同类场景补充了明确的函数级证据：服务端主线程大量采样落在协作广播和网络写出。
它与“广播处理挤占事件循环、SQL 响应处理变慢、队列年龄增长”的解释相符。
仍需优化前后同配置的对照测试，并用同轮日志关联具体暂停；不能把所有 SQL 耗时都认作 JS 开销。

`writev` 热点表示写出链路消耗突出，不等于网卡带宽已经跑满；其中可能涉及系统调用、
内核/容器网络开销或调度。CPU Profile 也不能单独排除 GreatDB 内部等待。

## 建议的优化顺序（待开发和验收）

1. 为 Awareness 出站传播设计有界的短窗口合并，保留各 clientID 的协议时钟、最新状态、
   开始编辑/解锁、离线移除及清理语义；必须回归现有编辑软锁的仲裁与最终释放。
2. 为 Socket 写出增加有界的批量与分批调度，减少小消息写出调用，给持久化/控制消息处理留出机会。
   内容增量保持顺序与完整性，不按单元格最后值覆盖原始 Yjs 增量；保持现有消息格式与保存确认语义。
3. 先做单文档 100 人、相同编辑间隔的前后对照，观察 `writev`、事件循环 P99、接收/保存吞吐和最旧积压。
   同时验证浏览器协作、编辑占用/提交/断线释放、权限撤销、导出冻结/保存确认、最终一致与冷恢复。

仅增加 Pod 数不会自动把同一个文档的主线程工作拆分给多个实例；本项目采用固定文档分片。
本次只做分析，未调整广播协议、批处理/积压阈值或内网部署。
