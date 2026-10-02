# 表格浮动图片权限提示与固定尺寸修复

日期：2026-10-02；Univer OSS 1.0.3。

## 两个问题与根因

1. 编辑者插入、移动、删除浮动图片或调整行列尺寸时，观察者收到“该范围已被保护，目前无编辑权限”提示。
   图片适配器原来用 `insertImages/updateImages/deleteImages` 执行远端同步，这些 Facade 方法
   执行的是本地用户编辑命令，会检查接收者权限并写入原生撤销历史。尺寸适配器的远端
   mutation 则遗漏了 `fromCollab` 标记。不能通过关闭权限或给观察者开放编辑来解决。
2. 调整覆盖图片的行列后，图片尺寸/比例发生变化。
   原生默认 `Position` 锚点的语义本应为“移动但不伸缩”，但 1.0.3 在批量 resize 的部分路径中
   重新用起止单元格计算尺寸；图片初始化/切表也会重新计算整个 transform，不保留像素尺寸。
   专项测试复现了原本 `240×120` 的图片在批量调整后变成 `130×60`，模型和画布均发生变化。

## 实现范围

- 图片远端新增/更新/删除使用 `SetDrawingApplyMutation` 和原生 drawing service 的批量 JSON 操作；
  标记 `onlyLocal: true, fromCollab: true`，保留回放 guard，避免二次写入 Yjs 和远端修改进入本地命令历史。
  保留图片稳定文件引用的持久化/回显逻辑，并规范化回放对象的工作簿/工作表 ID。
- 五处行高、自动行高/自动状态、列宽的远端 mutation 补齐 `fromCollab`。
- 新增 `scripts/patch-univer-sheet-image-size.mjs`：只针对表格未分组浮动图片的默认/显式 `Position`
  锚点修复批量尺寸变更、初始化与切表时的像素宽高保留。位置继续使用原生锚点计算，锚点重建
  使用原生 `_remainDrawingSize`；不改成绝对定位，也不使用 DOM 覆盖层模拟图片。
- 用户主动拖动/缩放图片仍然走原生命令，图片自身的尺寸可以正常修改和协同；显式 `Both/None`
  高级锚点和组合图的语义不被覆盖。Word 图片、单元格内图片和导入导出转换算法未修改。
- 补丁校验两个包的准确版本和源码片段，覆盖 ES、UMD、CJS 三种入口，重复执行不会重复插入。
  `postinstall`、Docker 构建及 `verify:univer-installation` 已接入；升级 Univer 时必须重新核验。
- 不改 API、协作服务、Yjs Schema、数据库 DDL或图片存储协议；不清空用户数据。
  已经被旧操作写坏的图片尺寸不会自动推断恢复，需要手动重设或重新导入。

## 验证结果

| 项目 | 结果 |
| --- | --- |
| 修复前验证 | 观察者权限提示失败；批量行列 resize 的尺寸断言失败；失败 trace 保留 |
| 图片与尺寸专项 | 2/2 通过，含只读观察者插入/移动/删除回放、单行单列和批量伸缩、自动行高、模型与画布尺寸、切表、刷新、主动缩放、删除撤销 |
| 结构/图片资源回归 | 14/14 通过，含上面两个专项；行列移动、离线并发、切表/隐藏/标签色、填充/范围拖动/特殊粘贴、工作表复制、保护目标与只读、桌面/移动 Word 稳定图片引用 |
| 既有尺寸与图片用例 | 5/5 通过：结构变更后的尺寸/冻结/隐藏，自动行高，粘贴后的自动/固定行高，图片主动缩放，批注尺寸与撤销 |
| 真实 API + MySQL + S3 + WebSocket | 3/3 通过：编辑者对观察者图片/尺寸同步与只读 UI、表格和 Word 详情页的三角色编辑/版本/导出；仅创建临时测试账号和文档，结束后清理 |
| 生产压缩资源 | 9/10 通过，图片真实鼠标拖动/尺寸/观察者刷新专项通过，桌面/移动只读 Word 与移动表格回归通过；名称框跳转旧问题 REG-02 再次失败，按用户要求不修复 |
| 模型、行列移动、XLSX 导入/导出 | 通过；包含稳定 ID、尺寸、图片、对象存储引用、样式、合并、公式和单元格图片导出既有断言 |
| 安装/补丁校验、前后端类型检查、生产构建 | 通过；补丁重复执行验证通过 |

没有把 REG-02 的失败归为通过或覆盖原始报告，REG-04 也未修改。
本轮自动化仍不能替代内网浏览器的最终验收。

证据目录：

- `test-results/sheet-drawing-before/`：权限误报修复前。
- `test-results/sheet-drawing-replay/`：批量尺寸变形修复前。
- `test-results/sheet-drawing-regression/`：14 个相关浏览器用例。
- `test-results/sheet-drawing-dimension-regression/`：5 个既有用例。
- `test-results/sheet-drawing-final/`：新增自动行高覆盖后的两个最终专项。
- `test-results/sheet-drawing-real-stack/`：真实三角色服务用例。
- `test-results/sheet-drawing-production/`：生产包回归和保留的 REG-02 失败 trace。
- `test-results/sheet-drawing-production-build.log`、`test-results/sheet-drawing-release-build.log`：构建日志。

## 本次修复的部署

针对这两个表格问题，只需重建并替换 Web 镜像，不需要更改 API/Collaboration 镜像或数据库。
现有 Dockerfile 已复制新增补丁，并通过 `npm ci` 自动执行与构建门禁验证。

如果只是拉取代码后复用现有 `node_modules` 本地启动，请先执行 `npm run postinstall`，重启前端开发服务。
正常 `npm install/npm ci` 会自动执行；补丁更新时只清理 Vite 的生成缓存，不删除文档数据。

工作区之前 REG-03 的 DOCX 导出修改属于另一项 API 变更；若尚未部署该项，应按它的修复记录单独更新 API。
