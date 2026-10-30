# Univer OSS 1.3.0 升级与回归记录

日期：2026-10-30；基线：`1.2.0` → `1.3.0`。

本次升级底座，并开放原生条件格式“如果为真则停止”。不增加其他业务功能、Pro 包或自定义插件。
文件转换支持范围沿用原有约定，不把 UI 可用等同于 Office 文件无损支持。
覆盖范围内的回归已完成，未发现新增的已确认业务回退；两项既有暂缓问题仍存在，未计为通过。

## 1. 改动与功能入口

- 35 个直接 OSS 依赖及四个转换工作区的 core 精确锁定 `1.3.0`，实际安装的 38 个同版本
  Univer 包一致。icons `1.46.0`、React `18.3.1`、Yjs `13.6.32` 和其他第三方依赖不变。
  锁文件没有增加/删除包，仅上述依赖和五份声明变化。
- 条件格式入口：**数据 → 条件格式 → 管理条件格式 → 点击规则 → 如果为真则停止 → 确认**。
  新建规则编辑器也有该选项。高亮、排名、公式规则支持，数据条、色阶、图标集没有该选项。
- 按规则优先级处理，命中且勾选的规则阻止后续规则继续叠加；未命中则不停止。
  即使命中规则没有样式，也应停止后续规则，使用上游原生实现，不自行模拟。
- 既有 Yjs 条件格式结构已保存 `stopIfTrue`，适配器原本就双向传递这个字段。
  不改适配器、Schema、SQL、WebSocket/转换协议、分片规则或权限模型，不同步派生单元格样式。
  新增测试读取字段只扩展现有 E2E driver，不增加面向用户的业务 API。
- Traditional、大纲、Word 缩放/全屏、表格默认行间距 0、关闭迭代计算，以及此前主动隐藏的
  分隔符/表情、动态字段、背景图片、条件格式插入快捷按钮、图片透明度、选区动画等保持不变。
- 窄桌面工具栏原生“更多”收纳是上游布局变化，原有操作仍应可访问，不另造工具栏替代。

官方依据：[1.3.0 发布说明](https://github.com/dream-num/univer/releases/tag/v1.3.0)、
[条件格式原生 UI 和计算改动](https://github.com/dream-num/univer/commit/ecf7c92da)、
[纯样式修改保留文本类型](https://github.com/dream-num/univer/commit/857062d12)。
补丁门禁以 npm 实际发布包为准，不拿主干源码替代版本检查。

## 2. 补丁处理

| 原有补丁/门禁 | 1.3.0 处理 |
| --- | --- |
| 右键子菜单快速切换 | 上游增加键盘焦点保护；将原生关闭定时器从 500 ms 改成 0，保留焦点判断、取消定时器及清理，不再直接无条件关闭 |
| Word 页眉页脚子文档模型刷新 | 上游原路径判断仍需修正，保留窄补丁，严格版本锁定 1.3.0 |
| icons React 18 ref | icons 未变化，继续保留 forwardRef；ESM/CJS 校验 |
| 浮动图片固定尺寸初始化 | 继续使用上游 placement，不恢复 1.1.0 的旧 bundle 替换；脚本仅验证原生初始化/尺寸路径 |
| 产品 UI 范围 | 保留旧页眉页脚侧栏、隐藏字段/透明度/选区动画，不额外接入新功能 |

五组脚本已通过幂等、版本不符、源码不符及拒绝后不写入的测试；UI/core/产品范围检查覆盖
ESM、UMD、CJS。独立临时目录的 `npm ci` 从未打补丁发布包开始，自动应用补丁并通过全部门禁，
随后清理自身临时依赖。没有修改用户数据或停止其开发服务。

公开能力清单重新生成，仍为 329 个命令类导出、85 个 Facade 事件；数量不变不代表内部实现不变。

## 3. 回归记录

环境：Node `24.12.0`、本机 Chrome；移动端为触摸仿真。真实集成使用既有 MySQL 和 S3 兼容存储，
API/Conversion/协同服务使用独立测试端口。测试清理限定自身创建的数据，不执行全库清空。

| 测试组 | 结果及证据 |
| --- | --- |
| 模型、转换、服务与异常保护 | 39/39 命令通过；`model/results.json`；新增字段快照/布尔切换模型测试另复测通过 |
| 真实数据库/对象存储/认证 | 16/16 命令通过；`integration/results.json`，含 3000 成员、会话、图片读取和版本 |
| 32 文件往返 | 16 XLSX + 16 DOCX，除耗时外与升级前新采集基线逐项完全相同；`baseline-corpus/file-corpus.json`、`corpus/file-corpus.json` |
| 独立全新安装及全部补丁门禁 | 通过；`clean-install.log` |
| 桌面/移动权限刷新 | 4/4；`access.json` |
| 宿主登录浏览器 | 8/8；`host-login-browser.json` |
| 真实认证浏览器 | 2/2；`authentication.json` |
| 实际 Nginx 多实例 | `verify:fixed-shards` 实际命令返回 0：双实例、故障恢复、扩三实例，5/5 真实详情 |
| 全量浏览器及新增专项（含复测） | 163 个不同用例：155 实际通过、1 既有预期失败、7 默认跳过；`browser.json`、`targeted.json`、`targeted-more.json` |
| 生产资源桌面/移动 | 10/11；既有 REG-02 初始化早期渲染依赖缺失，断言未改；`mobile-production.json` |
| 类型检查与最终普通生产构建 | Vue/服务端类型检查、Vite build 通过；最终产物确认无 E2E driver 赋值；`build-production.log` |

表内相对证据路径共同前缀为 `test-results/univer-1.3.0/`；测试产物不纳入 Git。

全量首轮 160 项：152 expected（含一个实际失败的预期失败项）、1 failed、7 skipped；
失败项是新增测试用缺省字体色判断停止效果不成立，修正上述测试后完整场景通过。
再增加并执行窄屏、排名、公式三个专项；窄屏首测误用返回类型，修正为布尔值后通过。
按 Playwright spec ID 去重合并最终结果为表中 163 项，不重复计算复测。
默认跳过的 7 项是真实认证 2 项、真实详情 5 项，已在独立服务/Nginx 三实例组全部通过。

真实详情专项已验证“如果为真则停止”经原生面板勾选后，编辑端/查看端接收、刷新、保存版本、
删除规则、恢复版本仍正确保留设置。其他新专项覆盖规则优先级、空样式命中、未命中继续执行、
撤销/重做、迟加入只读者、状态向量稳定及纯样式修改不损坏文本 `0014`、长数字、`TRUE`、`=...`。

其余范围包括现有菜单烟测、键盘/双击/编辑中撤销、公式/格式、行列/工作表、自动填充/拖动/复制、
批注/保护/验证/筛选、软锁/远端选区/用户名、图片多表刷新和尺寸；Word 正文/表格/页眉页脚连续输入、
列表/大纲/查找替换、光标/选区、只读接收和 SPA 重开；协同包含并发/离线/重连、权限刷新、
持久化失败暂停/手动恢复、导出提交确认/一次性票据及版本保存恢复。

### 支持边界与测试调整

- **XLSX 条件格式导入/导出仍没有映射。** 在线协同、刷新和完整 Yjs 手动版本保存能保留规则，
  但不是把规则写入导出的 XLSX；本次不扩大这一既有边界。
- 文件语料仍有八个既有差异文件，不计为无损全部通过：两份 WPS `DISPIMG` 图片导出为定位浮动图片后
  原公式不保留；六份 DOCX 保留既有正文空段落/换行差异。完整分类见上一版
  [文件往返边界](./univer-1.2.0-upgrade.md#文件往返边界)，本次结果与之相同。
- 原生规则编辑器会给缺省字体色填默认值，已核对
  [1.2.0 官方源码](https://github.com/dream-num/univer/blob/v1.2.0/packages/sheets-conditional-formatting-ui/src/views/ConditionalStyleEditor.tsx)
  确认是原有行为；新增测试以低优先级独有的边框属性验证停止效果，
  不把字体色变化误当作停止失败。测试点击可见标签而非零尺寸原生 checkbox input，颜色比较先规范化。
  模型快照使用完整 Yjs update，不误用不包含附加规则的裸 workbook 数据。
  窄屏测试按 Facade `getWrap()` 的布尔返回值断言，不误用底层 wrap strategy 枚举 `3`。
  这些是测试修正，没有添加生产颜色/数据特殊处理或重试。
- 既有暂缓的普通字符串转富文本断行/行距、静止远端选区以及初始化早期定位问题，不借升级扩大改造；
  不把预期失败当作功能通过。AUD-PRESENCE-01 仍在默认浏览器中实际失败、按既有预期失败记录；
  REG-02 的默认名称框用例本轮通过，但生产资源 Word → Sheet 切换后立即读取滚动位置仍报
  `redi: Cannot find ... registered by any injector`，与 1.2.0 基线相同，不宣称已修复。

构建仍有第三方 `use client` 被忽略及超过 500 kB 的分包警告，未通过调高阈值隐藏。
部分测试离房/重连时开发代理打印 `ECONNRESET`/`EPIPE`；相应用例的连接恢复、协同状态和
刷新断言通过，未因此增加生产重试或放宽测试。临时安装依赖与本轮 Nginx 二进制/库已清理，
不涉及业务数据；根目录用户原有镜像 tar 未处理。

## 4. 重跑与部署

```bash
npm ci --no-audit --no-fund
node scripts/verify-univer-clean-install.mjs
node scripts/verify-univer-upgrade-regression.mjs model
node scripts/verify-univer-upgrade-regression.mjs integration
npx playwright test --output=test-results/univer-1.3.0/browser
npx playwright test --config playwright.access.config.ts
npx playwright test --config playwright.host-login.config.ts
WEAVE_AUTH_E2E=true npx playwright test --config playwright.auth.config.ts
WEAVE_TEST_NGINX_BIN=/path/to/nginx WEAVE_TEST_SHARDS_BROWSER=true npm run verify:fixed-shards
VITE_ENABLE_E2E_DRIVER=true npm run build
npx playwright test --config playwright.mobile-production.config.ts
npm run build
```

默认 Playwright 会清理它的输出目录，保留基线时务必指定子目录。默认与生产移动测试共用 1236，
不可同时运行；大型组不宜过量并行。最终普通生产构建必须关闭 E2E driver。

部署至少同步重建 Web、API、Conversion；建议四个镜像同批重建以统一依赖和构建门禁。
Collaboration 的协议/分片/SQL/S3 逻辑没变，无需新增 ConfigMap、DDL 或清库；继续按现有多实例
维护窗口重启规则部署。已打开的旧页面应刷新，避免继续运行旧版本资源。

本机自动化不替代内网宿主 WebView、GreatDB、WPS/Office 和真实移动设备的最终验收。
回归阶段未执行 Git 提交或推送；提交记录以仓库历史为准。
