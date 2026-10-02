# Univer OSS 1.0.3 升级记录

日期：2026-10-02。升级基线：`1.0.2` → `1.0.3`。

## 1. 升级范围

- 根工作区 35 个直接 Univer OSS 包精确锁定 `1.0.3`，安装树中 38 个同版本包已验证。
- `document-import`、`document-export`、`spreadsheet-import`、`spreadsheet-export` 中的
  `@univerjs/core` 同步升级；文件转换和编辑器使用同一版本的类型/枚举。
- `@univerjs/icons` 保持官方依赖的 `1.43.1`，React 保持 `18.3.1`，Yjs 保持 `13.6.32`。
  锁文件中没有更改其他依赖条目，没有引入 Univer Pro。
- 不新增业务功能，不改变 Yjs Schema、WebSocket 协议、MySQL DDL、对象存储配置或稳定图片引用。
  没有清空现有账号、文档、快照或对象；集成测试只清理本次生成的数据。

官方依据：[1.0.3 发布说明](https://github.com/dream-num/univer/releases/tag/v1.0.3)、
[1.0.2…1.0.3 源码差异](https://github.com/dream-num/univer/compare/v1.0.2...v1.0.3)。
本项目关注的变化是粘贴后的自动行高、筛选范围更新、双击编辑选区、公式编辑及长文档选区保留。
Pro 图表等破坏性变更不属于本项目范围；官方 Pro 协同修复不等于本项目 Yjs 协同自动获得修复。

## 2. 保留的最小补丁

| 补丁 | 为什么保留 | 升级处理 |
| --- | --- | --- |
| `patch-univer-context-menu.mjs` | 官方 UI 仍有右键二级菜单 500ms 关闭延迟 | 修复逻辑不变，版本保护改为 UI 1.0.3 |
| `patch-univer-document-segment-models.mjs` | 官方 core 对 headers/footers JSONX 变更的检测仍不正确，子文档模型不能及时刷新 | 修复逻辑不变，版本保护改为 core 1.0.3 |
| `patch-univer-icon-ref.mjs` | icons 1.43.1 仍按 React 19 方式从 props 读取 ref | 保持版本保护和 forwardRef 修复；只更新关联注释 |

`npm ci` / `npm install` 的 `postinstall` 自动应用补丁。ESM、UMD、CJS 的 core/UI 入口和
ESM、CJS 的 icons 入口均验证；重复执行没有重复修改。版本或源码不匹配仍直接报错。
Word Awareness 延后绑定相对选区锚点的修复保持不变，它与官方长文档渲染选区修复不是同一个问题。

新增 `npm run verify:univer-installation` 校验实际安装/锁文件版本、精确依赖、OSS 范围、
补丁标记、公开能力清单和 icons ref。Dockerfile 的 `verified` 阶段执行此校验，避免生成混合版本
或未打补丁的镜像。

## 3. 功能与数据边界

- 327 个公开命令类导出、85 个 Facade 事件重新提取后与 1.0.2 一致；当前清单见
  [协同能力矩阵](./univer-collaboration-capability-matrix.md)。
- [1.0.2 功能对标记录](./univer-oss-capability-audit.md) 保留为历史基线，未将未接入功能标为完成。
- 不恢复 Word“分隔符、表情”、表格条件格式快捷图标、背景图片等已主动隐藏的入口。
- 双击单元格使用 1.0.3 原生选区行为。百分比单元格的原生编辑会选中数字部分并保留 `%`；
  如要整体改写为无百分号的公式，可在编辑框中全选后替换。不为此修改单元格格式或追加补丁。
- 既有 XLSX/DOCX 转换边界保持不变：升级不能让不支持的浮动复选框、宏、复杂图表、修订等
  自动变成可无损导入导出的功能。

## 4. 验证

已通过：

- 干净 `npm ci --no-audit --no-fund`、重复 `postinstall`、`verify:univer-installation`。
- Web/服务端 TypeScript 检查与 `npm run build`。
- Sheets/Word Yjs 模型、行列移动、工作表回放、生命周期、只读复制、区域权限及初始化性能验证。
- XLSX 导入/导出：真实公式、硬换行、富文本、空白样式/边框、行列尺寸、合并、图片、筛选/批注
  和验证规则；DOCX 导入/导出：常规样式、标题、列表、合并表格、图片、页眉页脚和水平分割线。
- 真实 MySQL/S3 的 API 导入导出（含对象存储图片）、版本快照，以及鉴权 WebSocket 和 viewer
  协议级只读、持久化压缩、服务重启恢复、版本切换。
- API 路由、文件服务、内存持久化/失败保护、快照迁移及文档指标验证。

浏览器结果：

- 默认套件 62 个用例：全量运行中 59 个通过，2 个认证环境用例跳过；新增双击专项调整测试
  辅助函数参数及百分比原生选区预期后，单独复测 1 个通过。合计 60 个可执行用例均已通过。
  没有为通过测试修改业务编辑行为。
- 生产打包资源套件：5 个通过，包含手机 Sheets/Word、桌面 padding、Excel→Word 切换、
  只读触摸滚动及保存/版本入口。该套件模拟 API 响应、使用真实隔离 WebSocket；真实 API/存储
  另由集成测试验证，不能把模拟响应算作生产接口验收。
- 本轮新专项验证粘贴自动行高能同步/刷新、手动固定行高不会被覆盖；原生双击/F2 编辑的
  百分比和真正公式保持一致；长 Word 跨段落选区在滚动、远端插入及编辑器重建后保留。
- 保留并通过 Word 表格连续输入、中文/换行/删除、导入合并表格、页眉页脚逐字符协同、
  图片刷新与 HTTP 解析、Sheet/Word 实例隔离，以及保护/验证/条件格式/筛选/撤销等原有回归。

生产资源回归临时开启 E2E driver，验收后重新生成关闭 driver 的正常生产构建。
构建仍有既有的第三方 `use client` 和大包提示，没有引入构建错误。

常用重跑命令：

```bash
npm ci --no-audit --no-fund
npm run verify:univer-installation
npm run build
npm run verify:browser
node --env-file=.env --import tsx apps/api/test/verify-imports.ts
node --env-file=.env --import tsx apps/collaboration/test/verify-authentication.ts
node --env-file=.env --import tsx apps/collaboration/test/verify-mysql-persistence.ts
node --env-file=.env --import tsx packages/document-versions/test/verify-document-versions.ts
```

集成命令需要可用的本地 MySQL 和 S3 配置。两个产品认证浏览器用例默认跳过，使用独立
`playwright.auth.config.ts`，并要求既有的本地演示账号/文档；不要将默认跳过说成已通过。
本次真实鉴权/转换/持久化链路另由上述独立集成测试覆盖。

## 5. 部署与回退

- 内网至少重新构建并更新 **Web 和 API**：Web 包含编辑器，API 的四个文件转换包依赖 core。
- Collaboration 服务代码和协议没有修改；可以保持现有协作镜像，也可以一起构建以统一发布批次。
- Dockerfile 保留安装补丁与启动命令；外挂配置、端口、MySQL DDL 无需因本次升级更换。
- 本机 Docker daemon 当前未运行，未构建或验证镜像。打包静态资源浏览器检查不等于镜像/内网验收。
- 内网 Windows/Chrome 125 和真实手机仍需实机复验：插图刷新、Word 表格连续输入、页眉页脚连续
  输入、双窗口编辑、导出及只读预览。本地 Chrome 自动化不能代替这些环境的验收。
- 本次没有更改持久化协议。若出现环境回归，可恢复本次之前的代码/锁文件并重新安装，或回退到
  已验证的 Web/API 镜像；无需回滚数据库结构或清空文档。

本次没有自动提交 GitHub、构建/推送镜像或部署服务器。
