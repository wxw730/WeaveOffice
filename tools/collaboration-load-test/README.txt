WeaveOffice 独立协同压测工具 v1.1.0
适用：Node.js 20.9.0 及以上。只使用自带模块及随包携带的 6 个纯 JavaScript npm 组件。

一、离线使用（不需要项目源码、不需要重新打镜像）
1. 将整个 collaboration-load-test 目录（含 node_modules、lib 和配置文件）拷入内网。
   不能只拷 node_modules 后单独运行；也不需要拷主项目的巨大 node_modules。
2. 进入此目录，执行 node --version，确认不低于 v20.9.0。
3. config.json 已按指定地址预配置；若只有源码，复制 config.example.json 为 config.json。
4. 编辑 users.txt：每行一个已存在、状态正常且已拥有目标文档编辑权限的真实测试工号。
   不需要密码。注释以 # 开头。不能重复工号，不自动注册、授权或修改用户表。
5. 先执行只检查模式：
   node cli.mjs --check --clients=10
   通过后可以检查全部 100 人：
   node cli.mjs --check --clients=100
6. 先做 10 人短测（真实写入）：
   node cli.mjs --run --clients=10 --duration=30 --confirm-document=55cff738-89ff-4861-a66e-672494690bea
7. 再逐档正式测试（默认每档 5 分钟，预热 10 秒）：
   node cli.mjs --run --stages=10,20,50,100 --confirm-document=55cff738-89ff-4861-a66e-672494690bea
   单独测试 120 人也可以：
   node cli.mjs --run --clients=120 --confirm-document=55cff738-89ff-4861-a66e-672494690bea

直接执行 node cli.mjs 或 npm start 也只是只检查模式，不会自动开始压测。
Ctrl+C 停止新写入，尽量输出结果、关闭连接并退出本程序创建的会话。
强制杀进程、断电或服务不可用时，清理可能失败，残留 Session 按服务端固定有效期过期；
本工具不读取或退出用户浏览器的已有 Session，不把 Cookie 写入文件。

二、已配置的目标和写入规则
详情地址：
http://15.65.1.109:8080/collaborative-sheet/55cff738-89ff-4861-a66e-672494690bea
工作表名称：工作表1（精确匹配，不存在则停止，不自动创建工作表）
候选范围：A2:Z501；每名用户占一行，只在本行的 A～Z 列随机选格。
例如第 1 人使用第 2 行，第 100 人使用第 101 行；不争抢同一个单元格。
默认每人每 2 秒提交一个数值；候选列按固定随机种子抽取，数值包含本轮标识及递增序号。
每次先广播 editingCell 开始编辑，默认停留 800ms，再提交数值并释放；浏览器会显示高亮和姓名。
可增加 --edit-hold=800（毫秒），或在 JSON 中指定 editHoldMs；必须小于 intervalMs，最大 10000。
未指定时为 min(800, intervalMs/2)。--edit-hold=0 可做无停留对照，但仍发送开始/结束状态。
普通选择位置不再广播；姓名和颜色沿用测试用户身份。提交、取消、暂停和结束时清理编辑占用。
采样期限前已经开始的编辑允许完成停留和提交；传播延迟从提交起算，不计模拟输入时间。
每次开始前及提交前检查已收到的他人 editingCell，占用时跳过，不主动覆盖对方正在编辑的格子。
这是前端提示协议模拟，不是服务端互斥锁；并发网络竞态仍可能存在，请避免真人编辑目标区域。
会覆盖目标单元格原有值、公式、富文本；保留样式引用，不上传图片、不增删行列，不自动恢复原值。
只能使用专用测试文档。测试结束后结果保留在文档中，必要时由所有者自行恢复已存档版本。
如果工作表不足 501 行或 26 列，请缩小 range；脚本不会自动扩表。
至少需要与最大人数一样多的目标行、真实工号；最多 500 人。
保护/一键防护、合并、数据验证规则存在时，本版保守拒绝整个工作表，避免绕过前端规则。
测试期间不要由其他人改结构、排序、保护或目标区域内容，不要并行运行多份同文档压测。

三、登录、代理及安全
HTTP：POST /api/v1/auth/host-login，正文 {"userId":"工号"}。
读取响应 Set-Cookie 中的 weaveoffice_session，并携带到 HTTP 和 WebSocket。
每个账号只在预备阶段登录、检查权限；同一次运行的多个档位复用各自会话。
独立 WS 参数包含 roomKey、generation、role，使用现有固定分片路由。
不通过宿主 JS 桥、不依赖浏览器 Cookie、数据库密码或内部服务 Token。
使用现有 host/hybrid 登录入口，不修改服务端认证模式，不开放额外接口。
默认 API 和 WS 均走详情地址同一主机/端口；代理必须转发 /api/v1/ 与 /collaboration/。
HTTP 重定向不自动跟随，避免将 Cookie 发送到错误目标；HTTPS 不降级，不能关闭证书校验。
如有内网 CA，请通过 Node 的 NODE_EXTRA_CA_CERTS 提供可信证书，不使用全局跳过校验。
检查模式也会创建少量临时 Session 并在完成后退出，不是数据库零交互。

四、结果与指标
每次运行在 results/时间-随机标识/ 生成 report.json。
正式测试每档还生成 clients-N/report.json、operations.csv；配置健康检查后生成 health.jsonl。
report.json 不含 Cookie、Session、导出票据、真实工号列表或单元格原文。
可将 report.json 和 health.jsonl 发来分析；不要发送 users.txt 或认证响应。

propagationMs：写入方提交 Yjs 事务，到独立观察客户端收到对应值的耗时，含本机处理和网络。
不是 WebSocket.send 回调、不是首次 synced、不是逐笔 SQL 落库耗时，更不是浏览器输入/渲染时间。
counts.planned：按人数、频率、正式时长和错峰时间计算的计划数；不是只统计成功发出的请求。
sent / observed / timedOut：实际发出、在观察端按时匹配、等待观察超时的修改数。
skippedPending：上一条尚未完成，跳过新编辑；避免无限堆积在客户端。
skippedScheduler：压测机错过计划时间，不集中补发；仍记入计划数分母。
skippedBackpressure：本地 WebSocket 缓冲超过上限，不无限向慢连接堆积。
skippedOccupied：候选单元格被已知远端编辑占用，本次不写入；仍计入计划数分母。
unattempted：停止、异常或过了采样期限，未尝试的计划编辑；同样不从分母扣除。
deliveryRateOfPlanned：observed/planned（0～1），包括上述未达成项。
P50/P95/P99：只对按时观察到的修改统计，必须结合达成率看，不能隐藏超时/跳过的修改。
吞吐 observedDuringWindowPerSecond：正式采样时间窗内观察到的本轮修改数/配置时长。
采样结束后允许已有请求等待到超时；晚到的成功可计达成率和延迟，但不计时间窗内吞吐。
generator：压测进程 CPU（单核满载为 100%）、RSS 峰值和事件循环延迟。
压测机统计限正式写入窗口；服务端健康为写入窗口及最后在途传播等待的近似采样，不含末尾保存/新连接核对。
事件循环 P99 >100ms 会标记压测机可能成为瓶颈，本轮不能直接归因协作服务。
payloadTraffic：应用层 WS 消息字节，含在线状态，不是压缩后的实际 TCP 传输量。

只新增 1 个无在线用户展示的观察连接，不计入编辑人数；最终核对时暂增 1 个新观察连接。
因此 100 人编辑时 connectedClients 通常是 101，末尾核对时短暂为 102。
所有用户仍有独立 Y.Doc/连接并接收更新，不是共享一份客户端文档冒充多人。
每阶段只在末尾请求一次现有保存确认，不在每次编辑时冻结快照，也不真正导出或创建存档版本。
该确认会在服务端暂留一个冻结快照/票据，按现有规则约 30 秒过期；采样窗之外有额外核验开销。
只有协作服务启用了持久化，保存确认才意味着此前增量已保存。
freshClientConsistent 是全新客户端重新首次同步后核对目标值；房间可能仍在服务端内存，
不能当作重启后的数据库/对象存储冷恢复测试。工具不重启服务、不关闭房间、不清理业务数据。

clientCriteriaPassed：参考 P99<1000ms、计划达成率>=99%、最终一致、保存确认和压测机无高延迟警告。
某档不达标即停止升档；completed 不代表生产容量认证，更不代表浏览器打字流畅。
正式采样前登录/权限/建连、预热、阶段末保存确认/最终核对及退出不混入编辑延迟统计。
Node 客户端不执行 Univer、公式、图片或完整 UI 权限/软锁逻辑；会模拟编辑占用并跳过已知冲突。
editingPresence 记录本轮停留时间和协议范围；需要浏览器打开同一文档、同一工作表才能观察绘制。
本版新增了两次编辑状态消息及停留，不能和旧版完全按相同消息负载比较；仍须观察压测机瓶颈。
真实用户体验仍需少量实际浏览器同时参与观察；大文档的客户端 Y.Doc 内存也可能压垮压测机。

五、可选的服务端指标
修改 config.json 的 healthUrls，例如填写两个实例分别可访问的 /health 完整地址。
不要填会在两个实例之间轮询的统一 Service 地址，否则 CPU/计数差值不可比。
程序不自动发现 Pod、不使用 kubectl、不要求服务器权限、不向健康接口发送 Session Cookie。
默认 []，没有健康地址也可测试，但不能据此判断完整服务端容量或快照是否长期积压。
health.jsonl 记录允许列表内的 CPU/内存、连接、保存队列和合并积压指标，不保存任意响应字段。
同时观察 K8s CPU 限流/重启、GreatDB/MySQL 负载、网络及对象存储；这些不在客户端脚本中自动采集。
同一文档固定命中一个协作实例；两个实例不会让一个房间自动获得双倍算力。

六、依赖与重新安装
随包包含以下固定版本（均为纯 JavaScript；许可证详见各包 LICENSE 文件）：
yjs 13.6.32
y-websocket 3.1.0
ws 8.21.3
lib0 0.2.117
y-protocols 1.0.7
isomorphic.js 0.2.5
没有安装 bufferutil、utf-8-validate 等可选原生扩展，不需要 C++ 编译工具。
不包含 Node 运行时，Windows/Linux/macOS 均使用内网机器自己安装的 Node。
已带 node_modules 时无需 npm install。需要联网重建时，在此独立目录执行：
npm ci --workspaces=false --ignore-scripts --omit=optional --no-audit --no-fund
不应在主项目根目录安装本工具，不修改主项目 package.json/package-lock.json。
本工具不 import 主项目源码，可直接删掉独立目录弃用，不影响四个业务服务。

七、自测
node --test test/tool.test.mjs
仅启动临时 127.0.0.1 测试服务，不连接 config.json 中的内网目标。
测试夹具验证协议、故障处理和 120 个连接，但不是内网硬件性能结果。
本地实测记录和真实 MySQL/S3 小规模验证说明见随包 VERIFICATION.txt。
