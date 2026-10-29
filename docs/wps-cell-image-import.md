# WPS 单元格图片导入兼容

## 效果与范围

2026-10-29：支持将 XLSX 中独立的 `DISPIMG("图片标识",1)` 和
`_xlfn.DISPIMG("图片标识",1)` 公式转换为 Univer OSS 原生单元格图片。

- 读取工作簿的 WPS `cellimages.xml`、关联文件和内嵌媒体，而不是执行 `DISPIMG` 公式。
- 成功转换后，单元格不再保存该公式或 `#NAME?` 缓存值；图片保持比例并适配单元格／合并格，
  保留原有行高、列宽、边框、底色、对齐和合并范围，不用图片公式的缓存文本计算自动行高。
- 同一媒体的多个引用（包括浮动图片）复用一份文件，图片正文沿用现有对象存储与文件记录；
  单元格使用原生 `p.customBlocks/drawings` 和稳定文件标识，沿用既有 Yjs、刷新与撤销链路。
- 普通公式、公式外观的纯文本及普通富文本不转换、不设置强制文本格式，清空图片后仍可正常
  写入 `=SUM(1,2)` 等公式。
- 导出仍按既定规则生成定位在单元格内的标准浮动图片，不还原 WPS 私有 `DISPIMG` 格式。
  再次导入导出的文件时，图片作为浮动图片处理；见[单元格图片导出](./spreadsheet-cell-image-export.md)。

不在本次支持范围：其他 DISPIMG 模式、动态图片标识、嵌套于其他运算的 DISPIMG、缺失／重复
标识、损坏关联、缺失尺寸或不支持的图片格式。这些情况保留原公式并返回导入警告，仍可能由
Univer 显示 `#NAME?`；不会假装已经恢复图片。当前图片读取格式为 PNG、JPEG（含 jpg 后缀）、
GIF。本次不包含 Excel 365 的 richData 单元格图片扩展或外部网络图片。

## 实现边界

解析位于 `packages/spreadsheet-import`。复用已安装的 `saxes` XML 解析器，不新增 Univer
插件、运行时补丁、协同协议或数据库结构。关联仅在 XLSX 压缩包内部解析，不使用浏览器 URL
解析，不访问外部地址；拒绝外部关联、越界媒体路径及 DTD，并应用已有图片／XML 资源预算。

原生图片文档显式保留 `documentStyle.pageSize` 对象，满足 Univer 图片尺寸拦截器的数据契约；
持久化内容使用有限数值，运行时页面尺寸由原生渲染器调整。

## 验证结果

以下测试在 2026-10-29 通过：

| 验证 | 结果 |
| --- | --- |
| `npm run verify:wps-cell-images` | 32 项场景；实际样例 A1 提取 1 张图片、零警告，行高 94 px、列宽 106 px 保留；另覆盖共享公式、多工作表、合并格、样式、去重、Yjs 恢复、导出再导入、非法关联及资源限制 |
| `node --import tsx apps/web/test/verify-spreadsheet-import.ts` | 原有公式、硬换行、富文本、空白样式、尺寸、浮动图片、验证与 Yjs 回归通过 |
| `node --import tsx apps/web/test/verify-spreadsheet-export.ts` | 原有 XLSX 及原生单元格图片导出回归通过 |
| `npm run verify:imports` | 真实 MySQL／对象存储：原文件及图片记录、初始增量、图片字节下载、XLSX 导出通过；独立测试数据自动清理 |
| `CONVERSION_CORPUS_FILTER=内嵌图片 npm run verify:conversion` | 独立转换子进程往返、与本地转换语义一致、授权、排队、超时／取消恢复、导出快照确认回归通过 |
| `npx playwright test e2e/wps-cell-image-import.spec.ts` | 实际样例及多工作表样例两个双浏览器用例通过：真实原生图片渲染、只读端、刷新、公式替换与撤销恢复；包括合并格和第二张工作表 |
| `npx playwright test e2e/sheet-drawing-refresh.spec.ts` | 两个原有多工作表浮动图片显示、刷新、只读回放及删除撤销用例通过 |
| `npm run build` | 前后端严格类型检查及生产构建通过；保留现有第三方打包提示 |

浏览器测试隔离文件 HTTP 响应，使用真实编辑器与 WebSocket；真实数据库及对象存储链路由
API 测试另行验证。自动化检查不代替目标内网 WPS 客户端实际打开导出文件的验收。

## 部署与手工测试

单独发布本项兼容，当前生产启动链路将导入交给独立转换服务，**只需更新 Conversion 镜像**。
API 的可注入本地转换路径也复用此包，如自定义部署启用该路径，则同步更新 API。
Web、Collaboration、数据库和 ConfigMap 不需要改动；若同时发布此前 GDT 登录等未提交改动，
它们仍各自需要更新 API，不能与本项的最小部署范围混淆。

1. 重新导入 `excel-demo/内嵌图片.xlsx`，A1 应显示图片而非 `#NAME?`。
2. 第二个浏览器打开同一文档，确认图片显示；刷新及重新打开后仍应可见。
3. 导出 XLSX，在目标 WPS 中检查图片。它是标准浮动图片，不是 DISPIMG 单元格图片。
4. 可在副本文档把 A1 改成 `=SUM(1,2)`，应显示 3；撤销后图片恢复并同步到另一个浏览器。

旧导入文档不会自动修复：此前导入未提取图片关联，需要从原始 XLSX 重新导入。
