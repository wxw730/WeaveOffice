# 表格与文档详情页移动端适配

实施日期：2026-10-01～10-02。基于 Univer OSS 1.0.2；同一 Web 镜像、同一文档和协同协议。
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
例外是表格内部的单元格文字编辑器：原生移动 Sheets 依赖 `UniverDocsUIPlugin`，这个依赖保留，
它不是独立 Word 详情页的主体插件。

Yjs 模型、结构和公式适配器、权限与图片文件引用、Awareness、服务端存储协议全部复用。
本次不修改数据库、导入导出转换器、持久化数据结构、API 或 Collaboration 服务。

表格只读状态使用原生 `workbook.setEditable(false)`，不能只依赖桌面 DOM 事件拦截；
无复制权限时保留详情页交互拦截与原生 `SELECTIONS_ENABLED` 选区上下文，避免调用移动渲染器
不存在的桌面方法。版本预览保留选区复制策略和已存档的查看权限，不允许修改。
只读详情页保留原生触摸滚动和工作表标签切换，写入仍受原生只读门控约束。

Word 使用原生阅读/编辑模式：点击右下角“编辑”后，点击正文开始输入；“完成”返回阅读模式。
表格双击单元格进入原生移动编辑栏，输入后点击“确定”。

## 3. 详情页布局

- 小于等于 768px 的详情页顶部：第一行首页入口及截断的文档标题，第二行连接状态、在线人数、
  保存、查看版本和“更多”。导出 XLSX/DOCX 收进“更多”，未删除导出功能。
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

覆盖生产打包后的手机表格真实详情页顶栏、保存/版本/导出入口、只读触摸滚动及切换工作表，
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
5. 无操作自动退出、重新进入、返回首页，以及平板复杂格式/筛选菜单。

## 6. 部署影响

本轮仅有 Web 生产代码、测试和文档变化。更新内网时只需重新构建并部署 Web 镜像，
API 与 Collaboration 镜像、数据库 DDL、对象存储配置和外挂运行配置无需修改。
没有新增依赖，没有新增 Univer 补丁。实机/内网镜像测试结果应追加到本文或功能对标记录。
