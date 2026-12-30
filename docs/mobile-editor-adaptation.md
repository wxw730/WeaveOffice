# 表格与文档详情页移动端适配

首次实施于 2026-10-01～10-02。2026-12-29 按 Univer OSS 1.3.0 更新表格输入接入。
桌面和移动端共用 Web 镜像、文档和协同协议。
只适配表格/文档编辑详情页及其版本预览，不适配首页、登录页、文档列表，不使用 Pro 或
自定义移动编辑器插件。

## 1. 自动选择规则

- 触摸优先设备（主要指针为粗指针，或没有悬停能力且有触摸点），视口短边不超过 1024px，
  使用原生移动 UI；涵盖手机横竖屏和常见平板。
- 鼠标设备保持桌面 UI；缩窄电脑窗口不会自动变成手机编辑器。有主要鼠标/悬停能力的触屏
  笔记本也保持桌面 UI。
- 进入详情页时确定 UI 模式。横竖屏切换、窗口调整和软键盘改变高度只调整布局，不重新
  注册插件、销毁编辑器或重新进入房间。设备输入方式改变后，重新打开详情页才会重新选择。
- 不使用 UA 判断，不写入文档快照；桌面和移动端用户可以编辑同一个房间。

设备规则见 `apps/web/src/lib/editor-ui-mode.ts`，布局及键盘视口处理见
`apps/web/src/lib/use-detail-viewport.ts`。键盘高度优先采用 `visualViewport`，缺失时退回
`dvh` / `vh`；不将浏览器捏合缩放误判为键盘收缩。

## 2. 编辑器接入

| 部分 | 手机/平板 | 桌面 |
| --- | --- | --- |
| 通用工作台 | `UniverMobileUIPlugin` | `UniverUIPlugin` |
| 表格主体 | `UniverSheetsMobileUIPlugin` | `UniverSheetsUIPlugin` |
| Word 主体 | `UniverDocsMobileUIPlugin` | `UniverDocsUIPlugin` |
| 表格筛选、排序、公式、数字格式、数据验证、条件格式、查找替换、图片 | 各功能已安装包导出的原生 Mobile UI 变体 | 原桌面插件 |
| Word 图片 | Drawing / DocsDrawing 的原生 Mobile UI 变体 | 原桌面插件 |

一个编辑器实例只注册对应平台的工作台与主体 UI，不把桌面主体插件与移动主体插件混用。
1.3.0 的移动 Sheets 依赖 `UniverDocsMobileUIPlugin` 处理内嵌单元格和公式栏输入。
两版 Docs UI 共用插件名，注册时要和 Sheets 平台一致，避免桌面输入逻辑先行生效。

Yjs 模型、结构和公式适配器、权限与图片文件引用、Awareness、服务端存储协议全部复用。
本次不修改数据库、导入导出转换器、持久化数据结构、API 或 Collaboration 服务。

表格只读状态使用原生 `workbook.setEditable(false)`，不能只依赖桌面 DOM 事件拦截；
无复制权限时保留详情页交互拦截与原生 `SELECTIONS_ENABLED` 选区上下文，避免调用移动渲染器
不存在的桌面方法。版本预览保留选区复制策略和已存档的查看权限，不允许修改。
只读详情页保留原生触摸滚动和工作表标签切换，写入仍受原生只读门控约束。

Word 使用原生阅读/编辑模式：点击右下角“编辑”后，点击正文开始输入；“完成”返回阅读模式。
表格双击可编辑单元格后，系统键盘负责输入，Univer 移动编辑栏在工作表标签上方显示草稿。
点对勾确认并同步，点叉取消。右侧箭头展开编辑栏。

### 2026-12-29 Android 表格输入复测

在 Chrome 的 Pixel 7 模拟中，键盘弹出使可见高度从 839px 变为 494px。
改动前编辑栏已上移，但接收输入的隐藏元素仍在 y=804px。选用移动 Docs UI 后，
输入元素留在可见区域。模拟器改动前也能提交中文，尚未在原手机复现完全无响应。

生产构建专项 `e2e/mobile-production/editors.spec.ts` 的 Android Sheets 用例模拟软键盘收缩，
验证编辑栏与输入焦点位置、中文组合输入、确认后查看端同步、重新打开后取消不改原值。
实机请分别在 Android Chrome 和实际宿主 WebView 双击空白格、已有内容格，选中文候选词，
核对首字、确认与取消，收起键盘后再编辑。只需更新 Web 镜像，不改后端或配置。

### 2026-12-30 移动表格顶部输入栏

移动表格通过 `UniverMobileUIPlugin` 的 `toolbar: false` 关闭整排撤销、重做、格式刷、
清除全部和更多菜单，保留工作表标签。桌面表格和 Word 沿用原布局。

移动表格详情页在浏览和编辑时均隐藏右下角蓝色“打开表格工具”按钮，保留白色键盘按钮。
仅在表格容器的移动模式下按中文无障碍标签隐藏入口，不拆包或移除插件。已有格式展示、
公式计算和协作逻辑不变。升级 Univer 或切换语言时，需复核两个状态下的按钮标签。

- 可编辑详情在标题区和工作表标签之间预留 48px。空闲时显示“点击编辑所选单元格”，
  不读取或显示受保护单元格的内容，也不自动弹出键盘。只读页面不预留这一行。
- 单击选中单元格后可点顶部入口，或直接双击单元格。入口通过 `FWorkbook.startEditing()`
  启动原生编辑，沿用现有权限和协作锁。折叠编辑栏在原位显示，公式运算符向下展开。
  确认或取消后恢复入口，工作表和画布不因切换而上下跳动。
- 定位不依赖输入法高度或弹出时机。即使 WebView 不上报键盘遮挡，编辑栏仍在顶部。
  原有可见视口适配继续用于工作区高度。全屏展开模式保留 Univer 的原生交互。

实机复测时，在内网 WebView 选中 B2，再从顶部输入中文并确认。检查写入位置及其他客户端同步，
然后双击 B2，修改后取消，核对原值、工作表标签和光标。再验证横屏、软键盘收起和只读页面。

## 3. 详情页布局

- 宽度不超过 768px 时，详情页顶部第一行显示文档标题，第二行显示连接状态和在线人数。
- 移动端表格详情页对所有角色隐藏“保存”和“更多操作”，包括手机横屏和平板。已确认的单元格编辑
  沿用实时协作和自动持久化。可编辑用户仍可用外接键盘 Ctrl+S 创建历史版本。
- 桌面表格保留原有保存权限和“更多操作”菜单。移动端 Word 入口不变，窄屏下“保存”按钮高 28px，
  上下各扩展 4px 的触摸区域。
- 在线人数可以点击查看全部人员，列表仍有滚动条；宽屏桌面仍为最多三个头像和悬停列表。
- 平板较宽视口保留宽屏顶部布局，但编辑器和人员列表交互仍按触摸方式。
- 移动模式的详情页外层 `padding` 为 0，表格/文档渲染容器铺满可用区域；涵盖手机横竖屏和平板。
  顶部栏单独保留间距与安全区；PC 外层间距、Word 文档页边距和单元格内边距不变。
- 版本 Drawer 不超过视口宽度；版本预览为弹性全屏布局，不以固定头部高度计算编辑区。
- 人员选择及空闲退出弹窗宽度不超过视口；保留原有版本所有者管理规则、Ctrl+S 与空闲退出规则。
- 页面高度响应键盘与视口，考虑安全区域；不在全局 `html` / `body` 上禁用触摸或滚动。

共用样式只作用于 `.editor-detail-page`，不会修改首页和登录页布局。

## 4. 原生能力边界

这是详情页适配和原生移动 UI 接入，不是桌面功能一比一复制：

1. Univer OSS 1.0.2 的 Word 查找替换只有桌面插件，它依赖桌面 Docs UI。移动 Word 不注册
   该插件，避免暗中引入桌面主体；桌面查找替换保留。
2. 移动 Word 不渲染桌面的左侧大纲导航面板，标题数据和桌面大纲功能保留。
3. Word 原有页眉页脚插入入口属于桌面 Ribbon，移动端不添加这个桌面入口；页眉页脚数据、
   协同适配及导出功能未删除。移动端复杂页眉页脚编辑不作为本轮验收承诺。
4. 表格 Note UI 没有等价的移动导出，且依赖桌面 Sheets UI。移动端保留 Note 模型和共享数据，
   不注册桌面 Note UI；桌面批注功能保留。
5. 不为移动端自行模拟缺失入口。原生移动表格仍为实验性能力，不宣称所有复杂格式面板、长按
   菜单、拖拽、系统剪贴板和文件选择在所有设备上与桌面等价。

原生安装方式参考 [Univer Sheets 官方安装文档](https://docs.univer.ai/guides/sheets/getting-started/installation)
和 [Univer Docs 官方安装文档](https://docs.univer.ai/guides/docs/getting-started/installation)。官网滚动更新，
本轮实际插件映射和边界以项目锁定的 1.0.2 导出及浏览器验证为准。

## 5. 验证与复测

设备规则验证：

```bash
node --import tsx apps/web/test/verify-editor-ui-mode.ts
```

移动端浏览器专项：

```bash
node_modules/.bin/playwright test e2e/mobile-editors.spec.ts \
  e2e/document-image-storage.spec.ts e2e/editor-facade-isolation.spec.ts --workers=1
```

覆盖以下范围：

- 手机和平板启用原生移动 UI，窄窗口鼠标电脑保留桌面 UI。
- 表格与桌面通过真实 WebSocket 同步值、公式、数字格式、数据验证、条件格式和浮动图片尺寸；
  断线重连、刷新恢复及旋转时编辑器实例保持不变。
- 原生表格双击、Word 编辑按钮及输入事件输入中文，并同步到桌面。
- 文档远端文字选区、点击在线人员列表、紧凑操作栏、只读用户不能编辑或保存。
- 保存二进制版本、长版本列表滚动和移动原生只读预览；版本 API 使用测试响应，不模拟真实
  对象存储/数据库写入。
- Word 保存的 `weaveoffice-file://` 图片引用回放和重建后使用 HTTP 文件接口；测试文件接口
  返回图片，未连接真实青云对象存储。
- 手机与桌面分别执行“表格销毁后打开 Word”，检查异步依赖注入错误。
- 表格只读和可复制预览均能初始化，原生命令不能写入只读文档。

完整浏览器回归及构建：

```bash
node_modules/.bin/playwright test --workers=1
npm run build
npm run inventory:univer:verify
```

2026-10-02 最终结果：完整浏览器回归 49 项通过、2 项跳过（认证数据库环境用例）；设备规则
及模型/文件转换等 12 个脚本通过；正式构建与公开 API 清单校验通过。既有第三方打包提示和
大 chunk 警告仍存在，不表示已完成移动设备上的容量或网络性能压测。

生产构建专项独立使用 `playwright.mobile-production.config.ts`，不由默认开发服务器回归重复运行：

```bash
VITE_DISABLE_AUTH=false VITE_ENABLE_E2E_DRIVER=true npm run build
node_modules/.bin/playwright test --config playwright.mobile-production.config.ts --workers=1
npm run build
```

覆盖生产打包后的手机表格详情页顶栏、保存、隐藏更多操作、只读触摸滚动及切换工作表，
以及 SPA 中表格切换到 Word 后的原生编辑和输入。仍模拟 API 角色/版本响应，不依赖数据库；
补充渲染区间距回归后五个用例通过（本地 Chrome，2026-10-02）：移动端表格/文档在手机竖屏、
横屏和平板宽度下渲染容器无外层 padding，鼠标 PC 宽/窄窗口的原有 8px 外层间距不变。
测试专用构建开启可选 E2E driver，最后的普通
`npm run build` 用于恢复未启用浏览器 E2E 入口的正式构建；不要给正式镜像添加这两个测试环境变量。

上述是本地 Chrome 手机/平板模拟，不等于已完成真实 iOS/Android 验收。上线前需要实机检查：

1. Android Chrome、iPhone/iPad Safari：软键盘弹出/收起、中文输入法候选、光标定位、横竖屏。
2. 长表格单/双指滚动和缩放、只读滚动、标签切换，确认没有页面横向溢出或不可点击的按钮。
3. 受保护区域禁止编辑/查看、指定用户变更后回放、只读版本选区复制。
4. 相册图片插入、刷新与另一台设备回显；文件下载和系统复制粘贴。
5. 无操作自动退出、重新进入、明确退出后的关窗／原页兜底，以及平板复杂格式/筛选菜单。

## 6. 部署影响

本轮仅有 Web 生产代码、测试和文档变化。更新内网时只需重新构建并部署 Web 镜像，
API 与 Collaboration 镜像、数据库 DDL、对象存储配置和外挂运行配置无需修改。
没有新增依赖，没有新增 Univer 补丁。实机/内网镜像测试结果应追加到本文或功能对标记录。

## 7. 2026-10-02：图标 ref 兼容警告修复

后续收到移动 Word 重开时的 `UniverIcon: ref is not a prop` 和
`Function components cannot be given refs` 日志。它们是 React 图标引用警告，不是文档正文、
图片或协同快照加载失败。项目使用 React/ReactDOM 18.3.1，而锁定的 `@univerjs/icons` 1.43.1
内部 `IconBase({ ref, ...props })` 使用了 React 19 的属性读取方式；外层图标传入非空 ref 时，
React 18 不会转发，因而警告并丢失 SVG DOM 引用。React 的开发环境警告有去重行为，
不能因为另一次打开没有打印就认为该次图标引用一定正确。

修复使用 [React 官方的 forwardRef](https://react.dev/reference/react/forwardRef) 接收第二参数 ref，
保留原有 SVG 渲染、样式、`useImperativeHandle`、stroke 处理和销毁逻辑；不升级 React、
不替换原生移动插件、不修改文档/表格数据，不拦截 `console.warn/error`。

- `scripts/patch-univer-icon-ref.mjs` 仅支持 icons 1.43.1，并校验源码结构；ESM/CJS 两个入口都
  验证后再写入，支持重复安装。升级依赖版本或源码不匹配时明确失败，不能静默应用。
- 根 `postinstall` 自动执行；Docker 在 `npm ci` 前复制补丁脚本，所以新 Web 镜像也会应用。
- 首次应用只清理生成的 Vite 依赖缓存，不删除任何账号/文档数据。本地已启动的开发服务需
  重启并刷新页面；更新内网只需重建 Web 镜像，API/Collaboration 与 DDL 不变。

验证命令：

```bash
npm run postinstall
npm run verify:icon-ref
node scripts/patch-univer-icon-ref.mjs # 第二次应为 0 changed entry points
node_modules/.bin/playwright test e2e/univer-icon-ref.spec.ts \
  e2e/mobile-editors.spec.ts e2e/document-image-storage.spec.ts \
  e2e/editor-facade-isolation.spec.ts --workers=1
npm run build
```

修复前浏览器专项已复现对象/回调 ref 都拿不到 SVG（图标仍显示）；修复后已验证对象/回调 ref
确实指向 SVG、更新保持引用、无 ref 时正常显示、卸载释放引用和无对应警告，以及移动 Word
从表格切入、已有正文重开/刷新/再次进入、选区和文字协同、图片与桌面编辑器切换。
2026-10-02：上述 14 项浏览器回归全部通过；ESM/CJS 入口检查、补丁幂等检查、Word/表格模型、
DOCX 导入/导出四个脚本、公开能力清单及正式类型检查/构建均通过。未执行本轮内网镜像或实机验证。
