# AUD2-01 / AUD2-02 / AUD2-03：A 方案修复

日期：2026-10-13。依据：[本轮整体审计](office-functional-code-audit-2026-10-13.md)。

## 1. 授权范围

只落实用户选定的三个 A 方案；不实施 AUD2-04/05/06，不改 Yjs Schema、WebSocket 协议、
数据库结构、文件格式映射、Univer 补丁或第三方依赖。

AUD2-01、02 对应反例已修复。AUD2-03 本轮只补充 SDK 网络超时保护，不代表审计发现的
所有响应体阻塞和端到端取消场景都已解决；后续 B/C 方案没有实施。

## 2. AUD2-01 A：撤销/重做限定当前原生输入

- Word 组件仍在捕获阶段接入协同撤销，但将事件交给当前编辑器会话判断。
- 通过该文档 Render Unit 的 `DocSelectionRenderService.inputElement` 取得自己的原生输入，
  同时核对 DOM 实际焦点和事件路径；不是按通用 CSS 类名或整个 Univer Layout 的焦点判断。
- 历史版本预览、外围输入、原生查找弹窗输入不属于此输入元素，不拦截其快捷键。
- 排除未就绪、已销毁、只读、暂停、IME 及已被其他处理器消费的事件。
- 正常 Ctrl/Cmd 撤销和重做仍交给现有 Y.UndoManager，不退回 Univer 本地历史。
- 正文、表格、页眉页脚沿用原生输入和现有协同真源，没有新增编辑/导入兼容处理。

主要代码：`StandaloneDocument.vue`、`create-standalone-document.ts`。

## 3. AUD2-02 A：初始化失败立即清理

- 初始同步/原生编辑器创建/权限初始化失败时，销毁已经创建的会话并移除快捷键监听。
- 清理前摘除资源引用，嵌套 `finally` 保证某个释放步骤抛错也会继续销毁协同连接。
- 页面卸载后才返回的协同/编辑器实例立即释放，不重新挂载或注册测试 driver。
- 错误仍展示原始初始化失败原因，释放错误不会替换它；卸载取消不显示失败提示。
- 已成功进入编辑后的持久化故障和元数据故障暂停仍保留会话，避免丢弃未保存稿件。

没有把 Word 重构成新的生命周期框架，也没有增加自动重试。

## 4. AUD2-03 A：S3 客户端网络超时

| 环境变量 | 默认 | 作用 |
| --- | --- | --- |
| `OBJECT_STORAGE_CONNECTION_TIMEOUT_MS` | 10000 | SDK 建立连接的等待预算 |
| `OBJECT_STORAGE_REQUEST_TIMEOUT_MS` | 120000 | SDK 单次 HTTP 请求尝试的等待预算 |

均为 1～2147483647 的整数毫秒值；存储启用时校验，未配置使用默认值。
客户端配置显式使用 `throwOnRequestTimeout: true`，防止当前 SDK 只告警而请求继续等待。

边界：

- SDK 重试策略不变；多次尝试和退避后总耗时可能超过这个值。
- 响应头返回之后的响应体消费不由该方案提供总超时；新增测试明确覆盖了这个剩余边界。
- 原有调用方 AbortSignal 仍可中止响应体，协作快照的单操作 30 秒取消保护没有改动。
- 没有给 FileService 增加请求取消参数，也没有修改客户端断开后的取消链路。
- 未自动重启用户正在运行的 API/协作服务；新客户端配置在重新启动服务后生效。

配置样例已更新根目录、普通部署、容器和 K8s 的 `.env.example` / `server.env.example`。
部署本轮代码应更新 Web、API 和 Collaboration；转换服务协议及转换器逻辑没有变化。

## 5. 验证

| 验证 | 结果 |
| --- | --- |
| `verify:document-session-safety` | 7 个实际 SFC 控制流用例通过：失败清理、迟到结果、幂等、清理抛错和运行时稿件保留 |
| 新增浏览器专项 | 5 项通过；包含可用 redo 记录、原生查找弹窗、Ctrl/Meta、IME、桌面/移动及初始化故障 |
| 扩展浏览器回归 | 38/38，通过；包含上述 5 项，不重复计数；Word 表格/段落/页眉页脚/presence、只读、版本、移动和故障暂停 |
| `verify:object-storage-timeouts` | 配置默认/非法值、5 种无响应操作超时、正常恢复、响应体剩余边界及已有取消通过 |
| `verify:version-controls` | 29 项通过 |
| Word 协同模型 | 通过；受限环境使用等价 `node --import tsx`，避免 tsx CLI 的 IPC EPERM |
| 真实 MinIO/MySQL | 对象存储、文件、版本、导入导出 API、MySQL 持久化验证均通过，仅操作隔离测试数据 |
| 协作快照超时专项 | 真实 S3 请求/响应体取消、回滚、连接释放、未确认提交安全保护通过 |
| 真实四服务详情页联调 | 5/5 通过；真实 API/协作/转换/MySQL/MinIO 的 Excel/Word 图片、双端编辑、刷新、确认导出和版本操作 |
| 类型检查和普通生产构建 | `typecheck`、`typecheck:server`、`build` 通过 |

扩展浏览器原始结果：`test-results/aud2-01-03-fix/browser.json`（Git 忽略）。
真实四服务原始结果：`test-results/aud2-01-03-fix/real-stack.json`。浏览器为本机 Chrome，移动端为视口/触摸模拟，
不等于 Windows Chrome 125 或物理手机验收。

复跑新增专项：

```bash
npm run verify:document-session-safety
npm run verify:object-storage-timeouts
node_modules/.bin/playwright test e2e/document-session-safety.spec.ts
```

没有修改本轮审计的原始基线统计；本文件记录后续修复结果。
