# Univer OSS 1.1.0 升级与回归记录

日期：2026-10-19。基线：`1.0.4` → `1.1.0`。

产品范围：仅开放 Word 原生工具栏的缩放、全屏；表格文字行间距与工作簿迭代计算不接入，
保持默认值。其他现有功能、主动隐藏入口、协同和文件转换保持原有范围。

结论：升级及覆盖范围内的功能/补丁回归完成，没有发现新增的已确认业务回退。
既有暂缓问题和文件往返边界仍保留，不能把下述回归理解为所有 Office 高级功能无损支持。

## 1. 依赖和代码范围

- 35 个直接 Univer OSS 依赖精确锁定 `1.1.0`，实际安装树中 38 个 Univer 同版本包一致。
- 四个 XLSX/DOCX 转换工作区同步升级 core。锁文件只有上述包及其需要的
  `@univerjs/icons`（`1.43.1` → `1.46.0`）变化；React `18.3.1`、Yjs `13.6.32`
  和其他第三方依赖保持不变，没有引入 Pro。
- 未修改 Yjs Schema、协同适配器、WebSocket 协议、分片规则、鉴权、数据库 DDL 和文件转换算法。
  未清空现有数据库/对象存储，未停止用户的四个开发服务。
- Word 直接使用上游原生菜单，不添加自定义插件或工具栏。
- 表格通过原生插件的 `menu` 配置隐藏 `sheets-formula-ui.operation.calculation-options`，
  桌面和移动插件共用配置；不为迭代计算添加协同元数据或文件转换特殊处理。

官方依据：[1.1.0 发布说明](https://github.com/dream-num/univer/releases/tag/v1.1.0)、
[1.0.4…1.1.0 源码差异](https://github.com/dream-num/univer/compare/v1.0.4...v1.1.0)。
补丁审查、类型和默认值以 npm 实际发布包为准，不以最新主干代码代替安装版本。

## 2. 新功能的明确边界

| 能力 | 本项目处理 | 协同/导入导出 |
| --- | --- | --- |
| Word 工具栏缩放 | 开放“视图 → 缩放”，原有底部缩放保留 | 当前浏览器本地视图，不写入 Yjs，不改变导出内容 |
| Word 工具栏全屏 | 开放“视图 → 全屏”，调用原生浏览器 Fullscreen API | 当前浏览器本地视图，不让其他人跟随全屏 |
| 表格 `textLineGap` | 不设置，原生默认 `0 px`，没有新增菜单 | 不增加格式字段、协同协议或转换映射 |
| 工作簿迭代计算 | 隐藏“公式 → 计算选项”；原生默认关闭 | 不接入设置协同/转换；普通公式继续支持 |

迭代计算的其余原生默认值为 `maxIterations=100`、`maxChange=0.001`；关闭状态下不生效。
“不接入”是产品不开放、不新增处理，不是删除上游包内的原生实现。
只读 Word 也允许缩放、全屏；实际全屏还受浏览器、设备、iframe 授权策略限制。

既有隐藏范围保持不变：Word 分隔符/表情、动态字段工具栏/快捷键，表格条件格式快捷图标、
背景图片、图片透明度、选区平滑位移动画等，均不借升级重新开放。

## 3. 补丁与安装门禁

| 既有补丁 | 1.1.0 处理 |
| --- | --- |
| 右键子菜单即时关闭 | 保持实现；UI 版本保护更新为 1.1.0 |
| 页眉页脚子文档模型刷新 | 上游仍存在对应 JSONX 路径问题，保持修复；core 版本保护更新为 1.1.0 |
| icons React 18 ref 转发 | icons 1.46.0 仍需 forwardRef，更新图标版本保护，不升级 React |
| 表格浮动图片初始化尺寸 | 保留窄初始化补丁；行列调整、切表继续走原生 placement |
| 既有产品 UI 范围 | 保持旧页眉页脚侧栏、图片面板和即时选区；允许新增 Word 视图入口 |

产品 UI 补丁更名为 `scripts/patch-univer-ui-scope.mjs`，`postinstall`、补丁回归脚本和
Docker COPY 一并更新。五组补丁仍严格匹配版本/源码，重复执行不叠加；不匹配时拒绝写入。
未新增第六组补丁，没有引入公式、换行、图片地址或协同数据的特殊修正。

安装检查增加 icons 锁文件/真实安装版本、三个格式的 Word 原生缩放/全屏注册和两项默认值断言。
公开 API 清单重新生成：329 个命令类导出（新增两个工作簿计算设置导出）、85 个 Facade 事件。
新增导出不代表已经接入，参见[能力矩阵](./univer-collaboration-capability-matrix.md)。

## 4. 回归环境与结果

本机 Node `24.12.0`、Chrome `155.0.8059.84`。浏览器使用独立测试端口，
生产构建组包含手机/平板触摸仿真；不等同于 Chrome 125 或真实手机验收。
真实集成组使用已有 MySQL、S3 兼容存储与独立 Conversion 进程；主要使用专属测试用户/文档，
旧认证套件额外复用 `local` 演示账号/演示文档，未清空现有数据库或对象存储。

| 测试组 | 结果 | 证据/范围 |
| --- | --- | --- |
| 模型、转换、服务和异常保护 | 30/30 命令通过 | `test-results/univer-1.1.0/model/results.json`；含 SQL 失败保护、快照超时、压缩预算、断连与权限刷新 |
| 真实数据库/存储集成 | 11/11 命令通过 | `test-results/univer-1.1.0/integration/results.json`；含 3000 人批量权限接口、文件、版本、认证、SQL/S3 恢复 |
| 全新安装与补丁门禁 | 通过 | 独立临时目录 `npm ci`，自动执行五组补丁；安装检查与幂等/版本/源码负向测试通过 |
| 类型检查、生产构建 | 通过 | Vue/服务端 strict typecheck、Vite build；只有既有第三方提示与大包警告 |
| 全部测试文件往返 | 与新采集的 1.0.4 基线完全一致 | 15 个 XLSX + 16 个 DOCX，排除耗时后 JSON 完全一致 |
| 权限变更浏览器 | 4/4 通过 | 表格/Word × 桌面/移动，受影响用户降权/失权，其他编辑者不受影响 |
| 默认全量浏览器及定位复测 | 119 项实际通过，1 项既有预期失败，1 项既有失败，7 项默认跳过 | 128 项；真实服务的 7 项在独立组另行执行，详见下文 |
| 生产资源桌面/移动 | 10/11 通过，1 个既有暂缓失败 | 新增原生视图专项通过；失败为 REG-02 初始化过早名称框定位，未改断言或扩大修复 |
| 真实认证浏览器 | 2/2 通过（含复测） | Cookie 登录、WS 鉴权、成员权限、分享/保护与 DOCX 图片导入/刷新/导出；旧测试等待逻辑调整见下文 |
| 实际 Nginx 多实例及真实详情 | 通过，真实详情 5/5 | 实际两个协作进程、故障/重启、权限刷新、两实例扩到三实例，再经真实 API/Conversion/MySQL/S3 验证详情页 |

### 浏览器结果口径与测试兼容调整

- 默认全量首次结果为 Playwright `119 passed / 2 failed / 7 skipped`；其中 passed 包含
  `test.fail` 标记的 AUD-PRESENCE-01（实际断言仍失败），不将其计为实际功能通过。
- 两个首次失败中，一个是查找替换按钮定位使用模糊文字，1.1.0 同时匹配“按行查找、查找值、查找”。
  测试改为 `exact: true`，同一完整用例重跑通过，未改业务查找/替换实现。
  另一个是原有 REG-02，保留失败。合并复测后的实际通过数是 119。
- 默认跳过的 7 项是需要真实服务的 2 项认证和 5 项详情用例；分别在认证套件与实际 Nginx
  多实例套件执行，均通过，不代表未覆盖。
- 旧认证用例的权限变更分支仍主动调用 `Page.reload`，与已有自动重载竞态；测试改为事先监听并
  等待 `domcontentloaded`。移除权限后的告警断言限定文档错误面板，避免与通知 toast 的
  `role=alert` 混淆。完整认证用例重跑通过，没有修改业务权限刷新、页面或协作服务逻辑。
- 新增 3 项开发模式范围测试及 1 项生产资源视图测试：点击原生缩放/全屏、只读使用、对端缩放
  独立、操作前后 Yjs 字节/更新数不变、操作后继续编辑协同，以及计算选项隐藏/普通公式正常。
- 生产模式首次用旧 10 项测得 9/10；加入 Word 视图专项后用原始配置独立重跑 11 项，10/11。
  REG-02 在不同初始化时序下表现为不滚动或渲染依赖尚未注册，未改测试掩盖。

本次旧认证测试失败尝试遗留的两份 `Browser Lifecycle` 临时表格已移入回收站，可恢复；
没有永久删除用户原有文档。最终普通 `npm run build` 已重新执行，关闭 E2E driver。

### 文件语料与既有边界

升级前后分别执行 `scripts/detail-regression/verify-file-corpus.ts`，结果位于
`test-results/univer-1.1.0/baseline-corpus/` 和 `test-results/univer-1.1.0/corpus/`。
25 个样例没有检查项差异；6 个 DOCX 各有 1 个既有 `body-text-and-linebreaks` 差异，
其内容/结构/样式/图片/页眉页脚检查结果与升级前完全一致，不能称为无损往返。

对应 DOCX：`05-复杂表格与合并单元格`、`08-降级与警告边界`、
`09-详情页回归-高亮表格页眉图片`、`AUD-06-长文图文页眉页脚测试`、
`数据提取接口使用文档V2.0`、`离线计算重构灰度方案说明`。

用户已暂缓的 REG-02（初始化过早名称框定位）、AUD-PRESENCE-01（编辑中静止远端选区）、
REG-04（Word 空段落往返）及普通文本转富文本后断行/行距差异，不借本次升级扩大修复。
高级 Office 能力、浮动复选框、原生动态字段等此前排除范围不变。

生产构建专项使用 `4174` 端口的实际构建资源和独立测试房间，不复用用户的开发服务。
已验证浮动图片/行列尺寸、只读 Word 正文/页眉实时接收、手机触摸与桌面 padding、
表格转 Word 的 SPA 切换及查找替换。失败的名称框用例与 1.0.4 记录一致。

### 环境中断记录

全新安装门禁在独立临时目录通过后，已清理其约 482 MB 测试依赖，不涉及用户数据。
中途本机磁盘仅约 2.2 GiB 可用，MinIO 返回 `XMinioStorageFull`（HTTP 507），
导致真实多实例测试在恢复写入阶段中断；未降低存储安全阈值或擅自删除现有对象。
随后检测到磁盘已恢复约 13 GiB 可用，重新验证对象存储读写、11 组真实集成，
并从头重跑完整多实例及真实详情浏览器，均通过；不把中断当作通过。

使用缓存的官方 Homebrew Nginx OSS 1.23.1（bottle SHA-256
`a39b34b5ed417398c35c75f0bd60bdad29b2a5c35767a43294577a27ea2a787c`）及临时依赖，
实际跑通两个协作进程的哈希归属、同房间同步/隔离、Awareness、错误键拒绝、内部端口隔离、
一次性导出票据、权限/会话刷新、失败实例隔离、同实例重启恢复、旧票据拒绝、在线版本恢复、
维护期两实例扩到三实例的 SQL/S3 数据恢复；三实例路由下的五项真实详情浏览器全部通过。
最初一次还因 macOS 清理动态库环境变量导致测试 Nginx 未启动，已用直接 Node 入口解决；
这两项都是本地测试环境问题，没有修改生产路由/存储逻辑。

## 5. 重跑与部署

```bash
npm ci --no-audit --no-fund
npm run verify:univer-installation
npm run verify:univer-patches
node scripts/verify-univer-upgrade-regression.mjs model
node scripts/verify-univer-upgrade-regression.mjs integration
npm run verify:browser
npm run verify:browser:access
WEAVE_AUTH_E2E=true npx playwright test --config playwright.detail-regression.config.ts
WEAVE_TEST_NGINX_BIN=/path/to/nginx WEAVE_TEST_SHARDS_BROWSER=true npm run verify:fixed-shards
VITE_ENABLE_E2E_DRIVER=true npm run build
npx playwright test --config playwright.mobile-production.config.ts
npm run build
```

最终正常构建必须关闭 E2E driver，不发布临时验收构建。原始测试日志/trace 在被 git 忽略的
`test-results/`；现有暂缓失败不通过改预期或删除断言“变绿”。
全新安装试验不影响当前服务 node_modules；Docker 构建链同步包含新脚本和门禁，
本次未实际构建/推送镜像。升级部署需更新 Web、API、Conversion 的依赖/镜像；
Collaboration 协议与运行逻辑未改。无须改 ConfigMap、DDL、清空数据或迁移数据。
GitHub 提交/推送按用户后续指令执行。
