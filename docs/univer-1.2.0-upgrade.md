# Univer OSS 1.2.0 升级与回归记录

日期：2026-10-30。基线：`1.1.0` → `1.2.0`。

本次只升级底座，保留现有功能、菜单和此前明确排除的范围，不接入 AI、Modern 标题折叠或其他新功能。
升级和覆盖范围内的功能/补丁回归已完成，未发现新增的已确认业务回退。
既有暂缓问题及文件转换边界仍存在，不将其计为功能通过。

## 1. 改动范围

- 35 个直接 Univer OSS 依赖与四个转换工作区的 core 精确锁定 `1.2.0`；实际安装的 38 个
  Univer 包版本一致，没有引入 Pro。锁文件只有上述包和五份依赖声明的变更。
- icons 仍是 `1.46.0`，React `18.3.1`、Yjs `13.6.32` 及其他第三方依赖不变。
- 未修改业务协同适配器、Yjs Schema、WebSocket/转换协议、分片规则、鉴权、DDL、
  图片地址解析、导入导出算法；未清空现有数据，未停止用户的开发服务。
- Word 继续使用 Traditional 模式，保留原生大纲、缩放、全屏。表格 `textLineGap=0`、
  迭代计算关闭及隐藏入口保持不变。现有主动隐藏的分隔符/表情、动态字段、背景图片、
  条件格式快捷按钮、图片透明度和选区动画均不重新开放。

官方依据：[1.2.0 发布说明](https://github.com/dream-num/univer/releases/tag/v1.2.0)、
[1.1.0…1.2.0 源码差异](https://github.com/dream-num/univer/compare/v1.1.0...v1.2.0)。
补丁以 npm 发布包的实际源码为准，不使用主干替代版本审查。

## 2. 补丁处理

| 原有补丁/门禁 | 1.2.0 处理 |
| --- | --- |
| 右键子菜单即时关闭 | 保留逻辑，更新严格版本保护 |
| 页眉页脚子文档模型刷新 | 上游对应 JSONX 路径检查仍需修正，保留窄补丁 |
| icons React 18 ref 转发 | icons 版本及问题未变，保留 forwardRef |
| 浮动图片初始化固定尺寸 | 删除旧的 bundle 替换，使用新版原生 placement；原脚本保留为只读校验门禁 |
| 产品 UI 范围 | 保留旧页眉页脚侧栏、图片面板与即时选区，不增加入口 |

1.2.0 的初始化已调用 `refreshSheetDrawingPlacement`，Position 图片从原有 `transform`
读取像素宽高，而不是从变化后的行列边界重新计算尺寸。因此不再注入旧初始化补丁。
门禁检查三个格式的版本、初始化调用、固定宽高路径、坏图片隔离，缺失时安装失败；
浏览器另行验证尺寸、隐藏锚点、切表、刷新和只读接收，不能仅凭字符串检查宣称兼容。

`postinstall` 与 Docker COPY 的入口不变。四组实际补丁加一组原生校验均有幂等、版本不符、
源码不符以及拒绝后不写文件的负向测试。独立临时目录 `npm ci`、自动补丁、安装检查与
门禁均通过，临时依赖已清理，不修改当前 node_modules 来做负向试验。

表格公开能力清单重新生成，仍是 329 个命令类导出、85 个 Facade 事件；数量不变不代表
上游实现未变化。重点回归原生填充/拖动/复制、公式、图片布局和 Word 大纲身份切换。

## 3. 回归结果

环境：Node `24.12.0`，本机 Chrome 自动化；手机/平板为触摸仿真。
真实服务使用已有 MySQL 与 S3 兼容对象存储，独立测试 API/Conversion/协同端口。
认证套件会复用 `local` 演示账号/文档；其他测试主要使用自己的测试数据，不执行全库重置。

| 测试组 | 结果与证据 |
| --- | --- |
| 模型、转换、服务与异常保护 | 39/39 命令通过；`model/results.json`；含 32 文件独立转换、保存失败、快照预算/超时、权限与异常恢复 |
| 真实数据库/存储/认证集成 | 16/16 命令通过，含 GDT、宿主登录、会话返回行数与公开图片读取；`integration/results.json` |
| 文件全语料往返 | 16 XLSX + 16 DOCX，排除耗时后，与升级前新采集基线完全一致 |
| 全新安装及补丁门禁 | 通过，独立临时目录安装及 ESM/UMD/CJS 检查；icons 为 ESM/CJS |
| 类型检查、生产构建 | Vue/服务端 strict typecheck、Vite build 通过；最终普通生产构建关闭 E2E driver |
| 全量浏览器与补丁（含复测和新增大纲） | 148 项实际通过，1 项既有预期失败，1 项既有失败，7 项默认跳过；`browser.json`、`targeted.json` |
| 桌面/移动权限刷新 | 4/4 通过；`access.json` |
| 宿主登录浏览器 | 8/8 通过；`host-login-browser.json` |
| 真实认证浏览器 | 原断言/时限下复测 2/2 通过；`authentication-retest.json` |
| 实际 Nginx 多实例 | 通过：双实例、故障隔离/恢复、权限刷新、票据、扩至三实例及 5/5 真实详情 |
| 生产资源桌面/移动 | 10/11 通过；既有 REG-02 初始化早期缺少渲染依赖，未改断言；`mobile-production.json` |
| 1.2.0 大纲/公式/图片专项 | 通过：导入标题导航、双端新增标题/刷新；ISBLANK/数组 AVERAGE/Unicode PROPER/UNIQUE；固定图片隐藏锚点/刷新 |

上述相对证据路径的共同前缀为 `test-results/univer-1.2.0/`；Nginx 详情原始附件沿用
`test-results/fixed-shards/`。测试产物不纳入 Git。

默认首轮 156 项：Playwright 146 passed / 3 failed / 7 skipped，passed 中含一个实际失败的
预期失败项；两处测试自身问题修正后完整用例复测通过，另新增大纲用例通过，合计 157 个
不同用例。仅 REG-02 仍为非预期失败，未删除或放宽它的断言。默认跳过的 7 项是两项真实
认证和五项真实详情，已分别在独立配置和实际 Nginx 三实例组补跑通过，不是未覆盖。

### 文件往返边界

32 文件的内容、样式、结构、尺寸、警告及差异项与 1.1.0 完全一致；24 文件无检查项差异，
8 文件保留边界，不标成“无损全部通过”：

- `内嵌图片.xlsx` 和 `测试excel.xlsx` 的三处 WPS `DISPIMG` 单元格导出为定位浮动图片后，
  原单元格不再保留图片公式/占位内容，符合既有导出策略，图片展示由专项另行验证。
- 六个 DOCX 各有一个既有 `body-text-and-linebreaks` 差异：`05-复杂表格与合并单元格`、
  `08-降级与警告边界`、`09-详情页回归-高亮表格页眉图片`、`AUD-06-长文图文页眉页脚测试`、
  `数据提取接口使用文档V2.0`、`离线计算重构灰度方案说明`。
- ActiveX/控件/VBA、脚注、批注、修订、浮动文本框和嵌套表格等原有不支持/降级提示不变。

基线与升级后证据分别为 `baseline-corpus/file-corpus.json`、`corpus/file-corpus.json`。

### 回归测试自身调整及失败记录

- 旧空白样式测试使用手工维护的 `测试excel.xlsx`，却断言图片为零；该文件已在升级前加入
  两张图片。改为测试内生成独立的两表边框样例，保留 500/322 格、合并边缘、空白值和
  Yjs 保存后的原断言，不改导入实现、不覆盖用户样例。真实原文件仍参加全语料及转换测试。
- 数据验证用例的程序化建规则不会激活 DOM 焦点；将 Ctrl/Command+Z 前点击原生 Canvas
  与原条件格式测试对齐，保留撤销/重做、协同、结构变动与刷新全部断言，不改业务快捷键。
- 新增公式用例起初把原生 `ISBLANK` 单元格原始值误写为 JS `true`；Univer 返回 `1`，
  其余数组公式、Unicode 与 UNIQUE 结果正确。修正测试的原始数据类型预期后复测，
  不改公式引擎或协同数据。
- 多套浏览器/构建同时运行时，大型认证用例一次达到总超时；收敛并行后原时限/断言下
  2/2 通过，没有修改鉴权或等待时限。超时残留的一份本次临时文档已移入可恢复回收站，
  未永久删除用户文件。
- 转换组首轮通过，之后在两万格样例多次出现 `ECONNRESET`，不是文件格式错误。
  该测试在转换 HTTP 服务自身的事件循环中做大型本地解码/模型比较，期间空闲连接无法
  及时处理关闭；测试进程禁用连接复用后同文件正常，改为模型比较后排空 I/O/close 回调，
  原生客户端同文件也通过。仅调整测试时序，无重试、不修改生产 keepalive/超时/资源配置；
  全语料复测结果见表。实际 API/Conversion 分进程链路由真实集成/Nginx 详情组另行覆盖。

完整模型组最终全部通过。上述测试兼容调整均未进入生产代码，没有增加请求重试、
公式修正或导入数据的特殊处理；未保留 stdin 临时诊断，也未新增生产日志。
构建仍有第三方 `use client` 被忽略及超过 500 kB 的分包警告，未通过调高阈值隐藏。

覆盖重点包括：表格原生键盘/双击/编辑中撤销、数字格式、行列移动、自动填充/范围拖动/
复杂复制、排序/共享与个人筛选、验证、条件格式、批注、前端软锁、用户名渐隐/悬停、
图片多工作表刷新、1904 日期；Word 连续输入/表格/页眉页脚、查找替换、标题/列表、
大纲、图片、光标/选区、只读接收及 SPA 重开。协同另覆盖离线并发、迟加入、重连、
权限撤销、持久化失败暂停/手动重试、导出有序提交/一次性票据、版本保存/恢复。
菜单烟测覆盖当时可见命令点击，不将其等同于所有 Office 高级组合无损支持。

额外对比了 1.1.0/1.2.0 官方 core、engine-render 中 `toSorted`/`findLast` 等调用，
这些并非本次新引入的浏览器要求；没有为升级添加全局 polyfill 或重新使用
`URLSearchParams.size` 判断导出参数。旧 WebView 的既有导出 URL 兼容回归继续通过。

### 既有暂缓项

REG-02（初始化早期名称框定位）在升级前后均复现；AUD-PRESENCE-01（接收端编辑时静止
远端选区暂时不可见）继续保留预期失败。后者虽然可能计入 Playwright 的 passed，
不能计为实际功能通过。普通文本转富文本后的断行/行距差异、Word 空段落往返及高级 Office
转换边界也未借本次升级扩大修复。

## 4. 重跑与部署

```bash
npm ci --no-audit --no-fund
npm run verify:univer-installation
npm run verify:univer-patches
node scripts/verify-univer-upgrade-regression.mjs model
node scripts/verify-univer-upgrade-regression.mjs integration
npx playwright test --output=test-results/univer-1.2.0/browser
npx playwright test --config playwright.access.config.ts
npx playwright test --config playwright.host-login.config.ts
WEAVE_AUTH_E2E=true npx playwright test --config playwright.auth.config.ts
WEAVE_TEST_NGINX_BIN=/path/to/nginx WEAVE_TEST_SHARDS_BROWSER=true npm run verify:fixed-shards
VITE_ENABLE_E2E_DRIVER=true npm run build
npx playwright test --config playwright.mobile-production.config.ts
npm run build
```

大型浏览器/构建/转换组建议串行运行。默认 Playwright 会清理 `test-results` 输出目录，
保留基线与报告时应像示例一样指定其子目录；移动生产测试与默认测试共用 1236，不能并行。
真实 Nginx 回归使用缓存的官方 Homebrew OSS 1.23.1 和本次临时依赖，不安装或更改系统 Nginx。

部署至少同步重建 Web、API、Conversion；为保持统一锁文件与构建门禁，建议四个镜像同批重建。
Collaboration 的运行协议、分片配置和 SQL/S3 读写逻辑未改，不是新增协同服务架构。
无需 DDL/数据迁移或 ConfigMap 变更；沿用现有多实例的维护窗口停机/启动方式，
不要清库。更新后让已打开的旧页面刷新，避免浏览器仍运行旧资源。

本机自动化不替代内网客户端/WebView、GreatDB、WPS/Office 和真实移动设备验收。
最终普通生产构建必须关闭 E2E driver；本次未执行 Git 提交或推送。
