# 独立 Office 转换服务

实施日期：2026-10-05。第一版保持“点击 → 等待结果 → 下载/显示错误”，不增加任务中心、轮询、
Redis、BullMQ 或数据库任务表。沿用 Univer OSS 1.0.3 和既有转换包，不恢复已取消的高级功能。

## 职责与流程

| 服务 | 职责 | 新端口/配置 |
| --- | --- | --- |
| Web | 保持现有导入/导出交互；导出前提交编辑并申请保存确认 | 无新公开端口 |
| API | 会话/文档鉴权、业务事务、图片和原文件保存、失败补偿、下载响应 | `CONVERSION_INTERNAL_URL` |
| Collaboration | 现有增量协同/持久化；按当前保存队列位置签发一次性导出确认 | 原有 1234 |
| Conversion | ZIP/XML 预算检查、XLSX/DOCX 转换、初始 Yjs 编码、导出 Yjs 解码 | 内部 3001 |

导入时，浏览器上传原始二进制，API 先占用接收名额，转换服务接收受限大小的二进制帧，独立子进程检查并转换。
API 保存自动快照、创建文档，再保存图片和原件，全部完成才返回成功。

导出（AUD-11）：

1. 表格提交正在编辑的单元格；Word 等原生命令微任务完成，输入法组合态未结束时拒绝导出。
2. 沿同一个 WebSocket，在前面的 Yjs 更新之后发送保存确认请求。
3. 协作服务记录已接收更新序号，并同步冻结当前 Yjs 快照；等这些增量全部保存到 MySQL。
   删除型更新也参与确认。后续输入不会改变该快照，也不延长该次确认等待。
4. 重新验证该连接权限和文档代际，签发绑定文档、用户、代际的确认票据。
5. API 再按当前会话/分享鉴权，从协作服务一次性取走已确认快照，交给转换服务。
6. XLSX 在同一份快照上执行已有的所有工作表/单元格完整查看权限校验（AUD-01），之后才读图片。
   完成转换后返回文件。无确认、离线、保存失败、超时、代际变化均拒绝，不回退读取旧数据库内容。

保存确认最长等待 15 秒，浏览器最长等 20 秒；票据有效期 30 秒、只消费一次。协作服务最多保留
8 个确认中/待取走快照，合计 128 MiB；过期票据定期清理。普通编辑没有新增网络消息或逐按键
鉴权，只在既有保存队列维护两个计数器。确认不等待对象存储快照合并；MySQL 增量已经保存即可。
仍然执行 AUD-02 的暂停房间/用户手动恢复/空房间释放规则，不修改其正常流程。

## 2027-01-01 导入直接发布初始快照

1. XLS、XLSX、DOCX 复用协作服务的快照格式。API 在数据库事务外将转换结果上传到唯一的
   `documents/{documentId}/collaboration-snapshots/1-{uuid}.yjs`。对象存储失败返回 503，停止创建文档。
2. 在同一事务创建文档、所有者和 `yjs_document_snapshots` 记录，写入对象键、大小、SHA-256、ETag。
   `collaboration_sequence` 和 `revision_no` 同为 1，`yjs_document_updates` 为空，首批编辑写第 2 版。
   空白文档仍从 0 开始，已有文档保留原有快照和增量。
3. 事务失败时清理未发布对象。若提交回执丢失，先用新事务锁定读确认新文档是否存在。
   确认提交成功后继续原件和图片流程，确认未提交才删除。无法确认时保留对象并报错。
   原件或图片失败时执行既有补偿。永久删除在数据库提交后清理自动快照，回收站内仍保留。
   上传结果未知、清理失败或进程中断可能留下孤立对象，清理前应核对数据库引用。数据库与桶需配套备份。
4. 冷读仍验证对象长度和 SHA-256，后续无增量时直接交给房间应用一次。有增量时沿用按序回放。
   无法读取的基准快照会导致加载失败。快照已覆盖当前序号时，合并跳过下载、重编码及上传。
   WebSocket 初始同步、编辑广播、手动版本和导出协议不变。

发布需更新 API 与全部 Collaboration 实例，并确认两端指向同一桶且具备自动快照前缀的读写、删除权限。
结合下节 Excel 限制修复一并发布时还需更新 Conversion。无新增表、必填配置或历史数据迁移。
仍受转换输出、内存、存储超时和后续单次超大编辑的限制。见[本地验证](performance-history.md)。

## 2026-12-31 小体积 Excel 导入报单 ZIP 条目超限

旧版在 `archiveCheck` 先按 ZIP 目录检查每个条目的解压大小，再流式计数。即使上传文件小于
20 MiB，任何单项超过 32 MiB 仍会被拒绝，单个 XML 超过 12 MiB 也会被拒绝。扩大上传上限无效。

新版仅对 XLSX 中的标准工作表 `xl/worksheets/sheet数字.xml` 和共享字符串 `xl/sharedStrings.xml`
采用独立的单项上限 `CONVERSION_MAX_SPREADSHEET_XML_BYTES=67108864`（64 MiB），覆盖目录和真实解压字节两次检查。
XLS 规范化后的中间 XLSX 同样检查。普通 ZIP 条目、其他 XML、图片、Word 仍使用原配置。
XML 累计 128 MiB、累计解压 256 MiB、内容格 50 万、物理记录 200 万、超时和内存上限均未提高。
不会裁剪单元格或样式。超出单项上限时，错误消息包含类型、检查到的字节数和上限，不包含文件路径。

单独发布这项解压限制调整只需更新 Conversion 镜像。若未配置新字段，普通条目低于 32 MiB 或普通 XML
低于 12 MiB 的自定义收紧值会继续约束 Excel 数据项。显式配置新字段时，该字段单独生效。
排查时先看 `conversion_failed` 的 `failedStage`、`errorMessage` 与 `limits`。
若已有 `conversion_completed` 但建文档失败，检查 API、MySQL 和对象存储日志，勿继续放宽 ZIP 资源限制。

本地合成样本通过真实 Conversion HTTP 和子进程导入，并逐格核对 Yjs 解码结果。

| XLSX | 最大数据项 | 核对结果 |
|---|---|---|
| 2.90 MiB | 工作表 14.44 MiB | 336,000 个数字一致 |
| 9.54 MiB | 工作表 43.78 MiB | 90,000 个文本一致，49.91 MiB 初始更新经 MySQL 临时表读回一致 |
| 9.44 MiB | 共享字符串 41.55 MiB | 240,000 个文本一致，初始更新达 65.74 MiB，超过本地 MySQL 64 MiB 单包限制 |

旧版 API 创建文档时将初始更新一次写入 MySQL。本地按第三份更新等长的参数执行只读查询得到
`ER_NET_PACKET_TOO_LARGE`（1153）。本轮初始快照已绕开此限制。用户内网原件和部署仍需复测。

## 在 K8s 控制台排查转换失败

2026-12-24 起，更新 Conversion 镜像即可启用单行 JSON 诊断，无需新增环境变量。在 Conversion
容器日志中搜索 `"event":"conversion_failed"`，按时间和 `operation` 定位导入或导出。每次内部请求
有独立的 `requestId`，对应 Conversion 返回给 API 的 `X-Request-Id`，与浏览器看到的 API 请求 ID 独立。
任务成功时搜索 `conversion_completed`。服务配置、监听或停止失败时搜索 `conversion_service_failed`。

| 排查方向 | 日志字段和含义 |
| --- | --- |
| 鉴权或协议 | `failedStage` 为 `authorization`、`route` 或 `protocol`，检查 `authorizationPresent` 和 `protocolMatched`。凭证存在也可能校验失败 |
| 繁忙或排队 | `admission`、`queue`，对照 `capacityAtArrival` 的运行数和排队数、`maxConcurrentTasks`、`maxQueuedTasks` |
| 文件处理 | `receive`、`startChild`、`unpack`、`validateInput`、`archiveCheck`、`import`、`encode`、`decode`、`modelCheck`、`export`、`pack`、`outputCheck`。413 时可结合错误消息和 `limits` 检查资源限制 |
| 图片回调 | `fetchImage` 表示子进程报告了图片读取失败。查看 `imageElapsedMs` 和收到响应时的 `imageHttpStatus`，网络错误可查看 `systemCode`。若整项任务先超时，最后阶段可能仍为 `export` |
| 超时或取消 | `cancelReason` 的 `deadline`、`client_disconnected`、`shutdown` 分别表示达到任务期限、调用方连接断开、服务正在停止。调用方通常是 API |
| 子进程异常 | 查看 `childPid`、`childExitCode`、`childExitSignal`、`errorType` 和 `locations`。正常回收不会标记为异常退出。判断 OOM 还需结合容器内存和系统事件 |

`elapsedMs` 为总耗时，`stageMs` 按主进程收到进度通知的时间估算，含进程通信和回收开销。
`requestBody` 仅记录二进制标记、已接收完整帧的字节数和成功拆包后的文件或快照字节数。
`responseBody` 为脱敏后的错误响应预览。连接已断开时，`canRespond=false`、`responseBody=null`，
`statusCode` 仅表示服务端归类。健康探针不逐次写日志。日志不输出原文件、工作表名、令牌或图片签名链接。

## 隔离与资源限制（AUD-09）

转换任务真正运行在独立 Node 子进程，不只把同步 CPU 工作包进 async。每个任务完成、失败、超时、
客户端取消后都终止并等待子进程退出，再释放服务名额；服务退出也回收子进程。没有磁盘中间文件。
API 请求断开会取消仍在执行的转换 HTTP 请求。转换完成后已开始的业务事务不会因断开而半途
截断，仍须正常完成或执行既有补偿。

默认每个转换副本 1 个执行任务、0 个等待任务；满额立即返回 503，不无限排队。任务总期限
60 秒（含接收和排队），API 到转换服务期限 70 秒。默认子进程 V8 heap 768 MiB、输出 128 MiB。
Pod 初始建议 requests 1 CPU/512 Mi、limits 2 CPU/2 Gi。**heap 限制不包含 Buffer/native 内存，
也不代表任何低于文件预算的输入都一定能在 2 Gi 中完成**；必须使用真实文件验证后再提高并发。

ZIP 先检查公开中央目录，再流式解压并统计实际字节，不依赖 JSZip 私有 `_data` 或文件宣称大小。
流式 XML 检查深度、元素数、实际单元格记录与合并覆盖、Word 表格跨度；拒绝 DTD、损坏/加密/
ZIP64 等不支持结构。ExcelJS 会在加载时展开合并区域，因此合并覆盖预算在加载前检查。
导出也检查解码后的模型数量、合并跨度、图片读取和输出预算。

2026-12-03：修复 `excel-demo/测试空文件.xlsx` 因 `customXml/item1.xml` 为 UTF-16LE 而被
误判 `XLSX_FILE_INVALID` 的问题。XML 预检按 BOM／起始字节识别 UTF-8、UTF-16LE／BE，
支持分块的编码标记与字符；保持严格解码，拒绝损坏字节及未支持的 UTF-32，不静默替换字符。
资源预算仍统计原始解压字节，不按解码后字符数放宽；DTD、XML 结构及 ZIP 检查保持原有边界。
仅调整共用预检，不修改 XLSX／DOCX 正文映射、编辑、协同、持久化或导出规则，不改源文件。
标准独立转换部署仅需更新 **Conversion** 镜像，无依赖、数据库或 ConfigMap 变更。
原 Word 个案未提供，不能据此确认同因；生成的 DOCX/XLSX UTF-16 自定义 XML 纳入转换回归。

编码与安全专项：`npm run verify:conversion-xml`；完整 HTTP／子进程与导入导出回归：
`npm run verify:conversion`。后者自动扫描 `excel-demo`／`word-demo` 中的原始文件。
本轮通过 42 项解码、53 项归档校验、33 份原文件和 33 次导出再导入、4 项 UTF-16 自定义 XML
转换，以及保存确认、转换准入和构建。原始问题文件解析出 5 个工作表、22 个有效单元格且无警告；
未替换或重新保存该文件。未据此宣称完成真实数据库／对象存储或内网客户端验收。

资源超限整份失败并给出 `CONVERSION_RESOURCE_LIMIT`，不截断 XML、不丢弃样式或图片、不返回半份
导入文档。进程超时/异常退出后手动重试；不会自动重跑非幂等导入。

Word 原生导出会并行解析图片，转换侧默认最多同时读 2 张，并按文件 ID 去重，避免把大量并发
对象存储下载转移回 API。图片回调由 API 的独立签名密钥（沿用协作内部密钥）签发短期、绑定文档
的凭据，凭据不发给浏览器；API 文件服务仍检查图片所属文档。不同 API 实例共享签名密钥即可
处理回调，不依赖某个 API 实例的任务内存。转换容器不挂数据库/对象存储密钥，不直接连接 MySQL/S3。

## 空白样式不丢失

导入仍沿用已有原生映射：样式空白格留在稀疏 `cellData`，整行/整列样式保存在 `rowData`/
`columnData`/工作表默认样式，合并外围边框、行高列宽不改写。不按工作表矩形面积计算内容格预算，
不把整列默认样式铺成每一个单元格。XML 实际 `<c>` 记录含样式空白格单独受保护预算约束；合并
覆盖另以同一配置上限防止加载前展开爆炸。大量空白样式在预算内完整保留，超限必须整份拒绝。

`excel-demo/测试excel.xlsx` 两张表经服务转换后仍为 500、322 个记录；包括合并边框和空白填色。
其他样例与拆分前的同一转换器进行完整语义对比，避免只检查“接口返回 201”。

## 2026-12-07：新增旧版 XLS 导入

使用 npm 的 `@e965/xlsx@0.20.3`（Apache-2.0，第三方重新发布的 SheetJS CE），精确锁定版本，
锁文件保存 npm 制品地址和完整性摘要。仅新增这一个第三方包，无安装期脚本执行；未把参考包
或 JS 源码直接复制进项目，也未改为使用 `xlsx@0.18.5`。当前未进行与官方发布包的完整文件级比对。

首页“导入 Excel”和根目录 `HostOfficeHome.txt` 示例接受 `.xls`／`.xlsx`。新增接口：

- `POST /api/v1/imports/xls?fileName=名称.xls`
- 请求头 `Content-Type: application/vnd.ms-excel`，携带原有 Session Cookie。
- 请求体为原文件二进制，不是 JSON 或 FormData；成功响应沿用 XLSX 的 `document` 和 `import` 结构。
- 转换内部新增 `POST /internal/convert/import-xls`；不提供 XLS 导出。

生产路径为“API 鉴权 → Conversion 每任务子进程 → OLE/BIFF 预检 → SheetJS 解析 → 内存中生成
规范化 XLSX → 既有 ZIP/XML 预算及 XLSX 映射 → 既有 Yjs 编码 → 初始快照、文档索引与原 XLS 对象存储”。
中间 XLSX 不落磁盘、不保存为原文件；保留上传的 XLS 字节、扩展名及 MIME。失败继续使用原事务
和文件补偿。XLSX、DOCX 的解析算法、导出票据、WebSocket 协议和数据库结构不变。

支持 OLE 容器内的 BIFF5（Excel 5.0/95）与 BIFF8（Excel 97—2003）普通工作表；拒绝加密、
损坏、非 Excel OLE、仅改名的 XLSX/HTML/XML 及不支持的更早 BIFF 流。不自动执行宏或读取外部
链接资源。原文件默认 20 MiB；OLE 条目／实际流字节、BIFF 记录、样式、实际单元格、工作表、
行列及合并覆盖分别受现有预算控制；解析后的稀疏坐标和规范化后的 ZIP/XML 再次校验。
规范化 XLSX 也受输入字节预算限制，超限整份失败；仍有子进程 heap/native 内存与 CPU 边界，
不把这些限制解释成对第三方解析器的完整安全沙箱。

重点保留单元格类型、前导零文本、公式表达式、数字格式、1900/1904 日期系统、多工作表、
可解析的合并、行高列宽及隐藏信息。ESM 显式加载同包编码表，覆盖 BIFF5 CP936 中文；
SheetJS 的 `date1904="true"` 仅在生成的中间文件内规范为 ExcelJS 支持的 `"1"`，不改原 XLSX。
公式缓存值继续不进入 Yjs，浏览器由 Univer 重算，导出继续为 XLSX。

每次 XLS 导入均返回兼容性警告：图片、图表、复杂样式、条件格式、数据验证、筛选条件、冻结设置等
不保证保留；不是无损转换承诺。检测到定义名称时额外提示相关公式可能无法计算。原工作表/范围
保护未映射到系统用户身份，不能作为权限迁移方案；原始文件仍可由授权用户按现有规则访问。

验证入口：`npm run verify:xls-import`（20 项解析/预算与前端请求契约）、
`npm run verify:conversion`（实际 HTTP／子进程的 XLS 导入、XLSX 往返、错误/超限/超时恢复及
现有 34 份 XLSX/DOCX 语料）、`npm run verify:imports`（真实 MySQL/S3 的授权、原文件及失败补偿）。
真实详情新增 `legacy XLS` 双 Chrome 场景，覆盖首页二进制上传、新窗口、双端公式重算、编辑同步、
刷新恢复、XLSX 导出和原 XLS 逐字节校验；原五项详情回归通过。宿主 Vue2/Element UI 示例的
16 项检查包含新增 XLS 导入、正确 MIME、兼容性提示及完成后打开；仅使用 npm 获取的测试运行时。
未收到真实业务 XLS，未在内网宿主客户端实机验收；需用实际文件核对兼容性。

本项部署更新 **Web、API、Conversion**，不必更新 Collaboration，无新 DDL／ConfigMap／端口。
建议先更新 Conversion，再更新 API/Web；仅使用宿主示例页的调用方还需同步复制 `HostOfficeHome.txt`。
现有 `/api/v1/` 代理能够覆盖新接口，无需增加内部路由。

## 配置

转换专用模板：[conversion.env.example](../deploy/kubernetes/config/conversion.env.example)。
所有 `CONVERSION_MAX_*_BYTES` 的单位都是字节。

| API `server.env` 配置 | 默认/用途 |
| --- | --- |
| `CONVERSION_INTERNAL_URL` | 本地 `http://127.0.0.1:3001`；K8s/Compose 改为 `http://conversion:3001` |
| `CONVERSION_INTERNAL_TOKEN` | 与转换容器完全一致；生产必填；不等同于协作内部密钥 |
| `CONVERSION_REQUEST_TIMEOUT_MS` | 70000；须大于转换总期限并留传输时间 |
| `CONVERSION_MAX_API_REQUESTS` | 2；每个 API 副本在读取上传体之前限制导入导出请求数 |
| `CONVERSION_MAX_INPUT_BYTES` | 20971520；API 接收限制，和转换配置保持一致 |
| `CONVERSION_MAX_OUTPUT_BYTES` | 134217728；API 接收转换结果限制，和转换配置保持一致 |

转换文件中的 `CONVERSION_API_INTERNAL_URL=http://api:3000` 是读取图片的 API 内部地址，
`CONVERSION_PORT=3001` 是监听端口。任务并发、等待数、期限、heap、图片读取并发也可配置。
文件/解压条目、XML、媒体、物理样式格、内容格、工作表行列、Word 字数/段落/表格预算均在模板列明。
调大预算必须同时评估 CPU、Pod 内存和期限，不建议只修改某一个值。原有浏览器上传入口仍限制
20 MiB；调大后端原文件上限不自动放宽浏览器限制。资源保护可以独立向下调节。

本地开发依次启动四个终端：

```bash
npm run dev:conversion
npm run dev:api
npm run dev:collaboration
npm run dev:web
```

开发默认转换 token 为本机测试值；若 `.env` 配了其他值，需要通过环境变量给转换进程传同一个值。
转换启动命令不自动加载包含数据库密码的根 `.env`。使用专用文件时（Node 24）：

```bash
node --env-file=deploy/kubernetes/config/conversion.env --import tsx apps/conversion/src/main.ts
```

`/health`、`/ready` 返回服务状态和活动/等待任务数。转换故障不会让 API 的整个 `/ready` 失败，
导入导出单独报 503/504；普通编辑、新建和协同不依赖转换服务。

## 内网镜像和可视化 K8s

本次需更新 **Web、API、Collaboration**，新增 **Conversion**，共四个镜像。不需要修改 DDL，
不迁移/清空历史数据；原有数据库和对象键保持兼容。旧三个镜像一起回滚仍可用，不能混搭新 Web
确认协议与旧协作/导出 API。

```bash
docker build --target conversion -t weaveoffice/conversion:conversion-v1 .
docker build --target api -t weaveoffice/api:conversion-v1 .
docker build --target collaboration -t weaveoffice/collaboration:conversion-v1 .
docker build --target web -t weaveoffice/web:conversion-v1 .

docker save -o weaveoffice-conversion-conversion-v1.tar weaveoffice/conversion:conversion-v1
docker save -o weaveoffice-api-conversion-v1.tar weaveoffice/api:conversion-v1
docker save -o weaveoffice-collaboration-conversion-v1.tar weaveoffice/collaboration:conversion-v1
docker save -o weaveoffice-web-conversion-v1.tar weaveoffice/web:conversion-v1
```

Mac 构建给 amd64 节点时改用 `docker buildx build --platform linux/amd64 --load`，其余 target/tag 相同。
每个 tar 是独立镜像，命令在项目根路径执行。这里只提供命令，不自动构建或导出大镜像。

| 配置文件 | 绑定服务 | 容器内文件路径 |
| --- | --- | --- |
| `server.env` | API、Collaboration | `/etc/weaveoffice/server.env` |
| `conversion.env` | Conversion | `/etc/weaveoffice/conversion.env` |
| `nginx.conf` | Web（可选覆盖镜像默认值） | `/etc/nginx/nginx.conf` |
| `runtime-config.json` | Web | `/usr/share/nginx/html/runtime-config.json` |

转换参考清单：[weaveoffice-conversion.yaml](../deploy/kubernetes/weaveoffice-conversion.yaml)。ConfigMap
名称为 `weaveoffice-conversion`，Key 为 `conversion.env`。不需要手填启动命令，Dockerfile 已定义。
新增内部网络 API→Conversion:3001、Conversion→API:3000；原有 API→Collaboration:1234 不变。
不把转换接口代理到 Nginx、Ingress 或浏览器，仍使用原有 HTTP/WS 入口，无需 HTTPS。
使用平台实际 Service 名填两个内部 URL；不是工作负载显示名称。

Compose 用户把同一专用模板保存为 `deploy/container/conversion.env`，与 `weaveoffice.env` 的转换
token 对齐即可；`compose.yaml` 已加入第四个服务。不需要新增 PVC。改变专用配置后重启相应容器；
改变共享 token 后同时重启 API/Conversion。协作签名密钥变更需同时更新 API/Collaboration。

协作仍单副本。未来房间分片时，保存确认快照读取和版本恢复都必须路由到持有该房间的协作节点。
转换服务可以独立增加副本，但当前是每副本有限队列、负载均衡分配，不保证全局最空闲调度。

## 第一版边界及验证

没有持久化转换任务记录；服务重启、超时、断开后可能需要用户重新导入/导出。HTTP 请求期间
文件暂驻内存，不是超大文件直传方案。ZIP 预检增加一次流式解压；独立进程每任务冷启动也有成本。
当前小样例独立任务大致 0.6～1.8 秒（含启动，随并行浏览器测试负载浮动），不是容量承诺。

撤销、公式计算、实时协同、图片引用解析、页眉页脚补丁等既有算法不作重写。UI 隐藏功能及
六项用户暂缓的高级转换边界维持原状。生产代码只通过共享包/HTTP 调用其他服务；测试中显式
注入的旧本地转换器仍用于独立单测，不是生产自动降级路径。

可重复命令：

```bash
npm run verify:conversion
WEAVE_AUTH_E2E=true node_modules/.bin/playwright test --config playwright.detail-regression.config.ts
npm run build
```

实际结果和未验证项见 [本次回归报告](office-conversion-regression-2026-10-05.md)。
