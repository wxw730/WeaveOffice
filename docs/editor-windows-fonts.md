# 编辑器 Windows 字体选项

日期：2026-11-02

## 实现与范围

- 共用清单位于 `apps/web/src/lib/univer-windows-fonts.ts`。表格和 Word 初始化时，通过
  Univer OSS 原生 `IFontService.addFont()` 追加缺失项，桌面、移动端和版本预览共用。
- 以[微软 Windows 11 字体清单](https://learn.microsoft.com/en-us/typography/fonts/windows_11_font_list)
  的系统及可选语言包字体族为基线，补充楷体、仿宋、黑体、等线、微软雅黑及 Calibri、Cambria、
  Consolas、Segoe UI 等。保留原生 197 项，本次去重后追加 168 项。粗体、斜体仍使用原生格式操作，
  不把每个字重或斜体文件单独做成字体选项；不宣称覆盖所有历史 Windows／Office／WPS 私有字体。
- `楷体` 和 `KaiTi`、`仿宋` 和 `FangSong` 等名称分别保留，便于使用不同名称的导入文件回显；
  不改写已导入字体名，不把楷体替换成华文楷体，不为值添加 CSS 字体栈。
- 根据当前原生列表去重，不覆盖已有标签或分类。重复注册不增加选项；每个实例创建独立的新增
  配置对象，销毁／重建不影响其他编辑器。
- 只补候选项，不安装、下载或打包字体文件。某台设备不一定安装了全部字体，特别是可选语言包；
  缺失时仍由浏览器回退，原生“不支持字体”提示保留。不会保证跨 Windows/macOS/Linux/WebView
  的字形、字宽和分页完全一致；Windows＋WPS 原文件仍建议实机核对。

不新增插件、补丁或依赖，不更改默认字体、文件转换、协同协议、权限及数据库。选择字体后，
继续走原生格式命令和现有增量协同；仅更新 Web 镜像，无 ConfigMap 修改，页面刷新后生效。

## 验证

- `npm run verify:windows-fonts`：真实原生字体服务验证默认项保留、唯一性、重复注册、实例隔离；
  14 个中英文名称验证 XLSX → Yjs → XLSX（含空白样式）和 Word → Yjs → DOCX → Word，
  字体名原样保留，不需要真实数据库或对象存储。
- `e2e/windows-fonts.spec.ts` 覆盖桌面表格和 Word 字体选择、双浏览器同步与刷新。
  2026-12-30 移动表格隐藏工具入口后，移动用例改为核对已有字体及电脑端实时修改的字体名。
- 合并原版本控件 6 项和移动端 Word 重开 1 项回归，共 10 项浏览器用例通过；前后端类型检查、
  普通生产构建和差异空白检查通过。未重跑真实数据库／对象存储／转换服务的集成套件。
- Windows 系统字体实际安装、WPS／宿主客户端字形渲染与触摸实机效果不由 macOS 上 Chrome
  的自动化结果代替；本次没有提供字体文件或修改字体授权范围。

```bash
npm run verify:windows-fonts
node_modules/.bin/playwright test e2e/windows-fonts.spec.ts --workers=1
npm run build
```
