# 大文档性能验收

本文档说明如何重复执行浏览器初始化基线、真实剪贴板与批量样式回归，以及 WebSocket/Yjs
压缩资源对比。所有工具只使用 Univer OSS、Yjs 和现有协作服务。

## 1. 自动化回归

运行普通协同、2 万单元格以及真实剪贴板/批量样式用例：

```bash
npm run verify:browser -- --grep \
  "two clients synchronize|twenty-thousand-cell batch|large clipboard paste"
```

剪贴板用例通过浏览器 Clipboard API 写入 80×20 的 TSV，再触发真实的 `Command/Control + V`。
随后对 1600 个单元格批量设置字体、字号、颜色、边框、数字格式和自动换行，并验证：

- 第二个窗口最终得到相同的值和样式；
- 刷新后数据与样式保持；
- 单元格使用文档级样式引用，不逐格保存完整重复样式；
- 样式字典数量不会随单元格数量线性增长。

## 2. 浏览器初始化基线

浏览器基准每次使用新的浏览器上下文，测量冷缓存下的文档权限加载、WebSocket 连接、Yjs 首次
同步、工作簿转换、Univer 初始化、首帧渲染、静态资源和浏览器堆内存。

本地无鉴权模式示例：

```bash
npm run benchmark:browser-initialization -- \
  --base-url=http://127.0.0.1:4173 \
  --document-id=demo \
  --runs=5
```

生产环境通过环境变量提供测试账号，不要把密码写入命令参数或提交到仓库：

```bash
export WEAVEOFFICE_BENCHMARK_EMAIL='性能测试账号邮箱'
export WEAVEOFFICE_BENCHMARK_PASSWORD='性能测试账号密码'
npm run benchmark:browser-initialization -- \
  --base-url=http://122.51.43.25 \
  --document-id='文档协作键' \
  --runs=5
unset WEAVEOFFICE_BENCHMARK_PASSWORD
```

本机默认使用 Chrome。CI 或已安装 Playwright Chromium 的环境可增加
`--browser-channel=bundled`。

若要同时记录服务器 CPU、内存和实际 WebSocket 传输字节，先建立只绑定本机的 SSH 隧道：

```bash
ssh -L 12340:127.0.0.1:1234 ubuntu@122.51.43.25
```

然后在基准命令中增加：

```text
--collaboration-health-url=http://127.0.0.1:12340/health
```

输出为 JSON，可以用 shell 重定向保存到仓库外的基准目录。结果不包含单元格内容和账号密码。

## 3. WebSocket 压缩对比

压缩对比工具会依次启动两个随机本机端口的临时内存协作服务，不访问 PostgreSQL、不修改生产
文档，也不占用正式服务的 1234 端口。默认生成 2 万条可压缩 Yjs 记录，并让 5 个客户端分别
完成首次同步：

```bash
npm run benchmark:websocket-compression
```

调整规模：

```bash
npm run benchmark:websocket-compression -- --cells=50000 --clients=10
```

JSON 结果包含：

- 压缩开启和关闭时每次首次同步耗时；
- 服务端实际发送和接收的 TCP 字节数；
- Node.js 用户态与系统态 CPU 时间；
- RSS 峰值、RSS 和堆内存变化；
- 带宽减少比例与 CPU 比值；
- 客户端是否实际协商 `permessage-deflate`。

要测量生产服务器硬件表现，可以在服务器项目目录直接运行该命令。工具使用临时内存房间，结束
后自动关闭，不需要停止或重启线上 API、协作服务和 Nginx。

### 2026-08-31 本机参考结果

测试规模为 2 万条 Yjs 记录、合并状态 3,387,011 字节、5 个首次同步客户端：

| 指标 | 未压缩 | `permessage-deflate` |
| --- | ---: | ---: |
| 服务端实际发送 | 16,935,145 B | 309,320 B |
| 平均首次同步 | 141.72 ms | 151.83 ms |
| Node.js 用户态 CPU | 837,985 μs | 1,015,691 μs |
| Node.js 系统态 CPU | 100,122 μs | 73,242 μs |

本次样本中发送量减少 `98.17%`，平均首次同步增加约 `7.1%`，用户态 CPU 增加约 `21%`。
这说明当前默认压缩对公网和大文档明显有利，但该数据是开发机单次参考值；部署后仍需在腾讯云
服务器上重复运行，并结合真实生产文档浏览器基线决定阈值。

## 4. 服务健康指标

协作服务 `/health` 在原有房间数、连接数、压缩配置和持久化健康状态之外，提供：

- `runtime`：进程累计 CPU 时间、RSS、堆内存和运行时间；
- `transport`：累计连接数、压缩/未压缩连接数、实际接收和发送字节数。

这些是进程生命周期内的累计观测值。部署或重启后会从零重新计数，不作为文档业务统计数据，
也不会持久化。
