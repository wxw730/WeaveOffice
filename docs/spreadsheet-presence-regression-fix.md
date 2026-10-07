# 表格远端选区高亮修复

日期：2026-10-07。范围：表格详情页的 Awareness 选区发布，不改 Word、服务端、导入导出或持久化。

## 问题与证据

双浏览器可以正常同步单元格内容，但看不到其他人的彩色选区框。真实浏览器诊断发现：

- Univer 原生 `SheetsSelectionsService.getCurrentSelections()` 已包含新的选区。
- 此项目当前 Univer OSS 1.0.3 初始化路径下，UI Facade `Event.SelectionChanged` 回调没有触发。
- 旧适配器只靠该回调发布选区，Awareness 虽有用户和工作表 ID，但 `selections` 一直为空。
- 改订阅源后同一操作能够广播正确范围，接收端原生高亮服务产生相应 Canvas 选区控件。

这不是导出冻结快照暂停了房间，也不是单元格内容的 WebSocket 同步失败。此前编辑回归主要
检查内容/公式收敛，没有直接断言远端选区的广播和绘制，遗漏了这一显示回归。

## 修改

1. `univer-awareness-adapter.ts` 改为订阅原生 `SheetsSelectionsService.selectionChanged$`，不再
   依赖没有触发的 UI Facade 选区事件；只发布当前工作簿的选区，空选区正常清除。
2. `create-standalone-spreadsheet.ts` 将同一 Univer 实例的原生选区服务注入适配器。桌面/移动端
   共用这一模型，不新增菜单、插件或 Univer 源码补丁。
3. 保留原有 Awareness 数据格式、切表处理和 `highlightRanges` 绘制；取消订阅沿用会话销毁流程。
   导入导出、Yjs Schema、单元格更新和保存队列均未改动。适配器只直接引用 Awareness 模块，
   不通过会额外加载 WebSocket/浏览器运行时配置的 barrel 入口。

选区仍是临时在线状态，不写入 Yjs 文档、MySQL 或撤销历史，没有新增轮询/逐按键鉴权。
同账号多个浏览器仍按连接绘制高亮，在线人数继续按用户去重。

## 验证

| 验证 | 结果 |
| --- | --- |
| 选区模型单测 | 通过；原生发布、空选区、其他工作簿过滤、已有远端高亮、边界裁剪、切表与清理 |
| 表格选区浏览器专项 | 4/4 通过；真实鼠标/键盘和 Facade 操作、连续输入、查看者、晚加入、切表、重连、重新打开、移动端、同账号双浏览器 |
| 普通表格编辑与数字格式 | 2/2 通过；双端编辑、公式错误、客户端焦点和数字格式刷新恢复 |
| Word 光标/选区与输入回归 | 10/10 通过；正文、页眉页脚、表格连续输入、导入合并表格、远端相对锚点、滚动、移动端和只读 |
| 表格浮动图片尺寸回归 | 固定尺寸/切表/刷新/显式缩放用例通过；另一个已有只读返回值用例仍失败，详见下方 |
| 类型检查与生产构建 | `npm run build` 通过，含 Web 与服务端类型检查；仅原有第三方打包提示 |

新增测试不是只检查在线人数：同时断言远端收到的范围、原生高亮控件及颜色；还检查选区操作
不改变 Yjs 状态向量。真实键盘提交的内容在另一浏览器回显，避免恢复高亮却破坏编辑。

**保留的已知基线失败**：`sheet-drawing-dimensions.spec.ts` 的“viewer replays…”在调用
查看者 `setFloatingImageSize` 时，预期 Facade 返回 `false`，实际返回 `true`。此差异在
[此前修改前基线验证](./collaboration-access-refresh.md#5-验证记录)及独立转换回归中已经记录，
本次未改图片权限、放宽断言或宣称修复它。

复测命令：

```bash
node --import tsx apps/web/test/verify-spreadsheet-awareness.ts
node_modules/.bin/playwright test e2e/sheet-presence.spec.ts --reporter=list
node_modules/.bin/playwright test e2e/document-presence.spec.ts --reporter=list
node_modules/.bin/playwright test e2e/collaborative-sheet.spec.ts \
  --grep 'two clients synchronize mouse|native number-format toolbar' --reporter=list
npm run build
```

## 部署

仅本次选区修复需要重建 **Web 镜像**。不需要修改 ConfigMap、更新 API/Collaboration/Conversion
或调整 DDL。这里不包含此前独立转换服务开发所需的四服务整体部署更新。

测试使用本机 Chrome 与移动视口模拟，未替代内网 Windows/Chrome 125 和真实手机的最终验收。
