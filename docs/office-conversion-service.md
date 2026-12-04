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

导入：浏览器上传原始二进制 → API 预先占用有限的导入导出接收名额 → 转换服务接收有限大小的
二进制帧 → 独立子进程检查并转换 → API 按既有流程保存图片/原文件并创建文档和初始增量。
任何一步失败仍执行原来的文件和文档补偿，不产生“成功但少了图片”的结果。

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
