# 多工作表图片切换、刷新误删修复

日期：2026-10-27；Univer OSS 1.1.0。

## 根因与复现

原生 `SheetDrawingActiveRenderController` 切表时，向 drawing service 发送 `removeNotification`，
用于卸载其他工作表的画布对象，**不会删除原生图片模型**。我们的图片适配器此前把 `remove$`
一律当作业务删除，将对应 `sheet.drawings` 的 Yjs 记录删除并同步给其他连接。

因此刚上传的图片可见，切表后原生内存仍有模型，但协同真源已经缺失；刷新或新客户端重新进入，
就无法恢复对应图片。它并不是对象存储上传失败或图片下载地址解析问题，也不是软锁拦截图片操作。
首次加载默认活动表和后续切表都可能触发该通知，不应认为只有第二张表及以后的图片会受影响。

修复前使用原生上传命令向三张表各上传一张图片：切换到第三张表后，第一、第二张表的 Yjs 图片
记录已经为空，第三张表还保留一条，测试稳定失败。原生 drawing service 单元检查也复现了
“视图卸载、原生模型还在，但 Yjs 已被删除”。

## 最小修复

仅在 `UniverYjsDrawingAdapter.persistRemovedDrawings` 增加原生模型存在性检查：

- 图片模型仍存在：只是视图卸载通知，忽略，不删除 Yjs 记录。
- 图片模型已经删除：沿用原有删除同步。原生 `SetDrawingApplyMutation` 先应用 JSON 操作，
  再发出通知，因此正常删除和撤销/重做仍可识别。
- 保留原有只读、回放 guard、工作簿隔离和销毁清理；同一通知批次逐个判断，不漏处理真实删除。

不修改 Univer 源码/补丁、API、Collaboration、Conversion、权限、图片地址、数据库或 Yjs Schema。
不新增全表扫描、轮询、SQL 或图片重新上传；仅在原有移除通知里查询对应原生图片模型。

## 验证

- `npm run verify:spreadsheet-drawing-lifecycle` 使用真实原生 drawing service，验证视图卸载、
  混合批次、真正删除、撤销和监听销毁。
- `e2e/sheet-drawing-refresh.spec.ts` 使用原生文件上传命令和真实双端 WebSocket/Yjs；二进制
  上传/下载接口由测试隔离模拟，不写现有数据库或对象存储。覆盖首表有图/无图、新增多表上传、
  稳定文件引用、各表切换、整页重新进入、只读查看者、原生图片解码成功、真正删除和撤销恢复。
- 同时回归原有图片编辑面板、拖动/缩放/行列尺寸、查看者权限、工作表复制/剪切/行列移动，
  以及桌面/移动 Word 图片读取。表格模型、XLSX 导出和前后端类型检查/生产构建另行执行。

本轮结果：原生生命周期检查通过；相关浏览器回归 **18/18 通过**，无跳过、意外失败或重试通过；
表格模型、XLSX 导出、前后端类型检查和生产构建通过，构建保留原有上游指令/包体积警告。

修复前 JSON：`playwright-report/drawing-multisheet-before.json`；失败轨迹：
`playwright-report/drawing-multisheet-before-trace.zip`。首轮修复专项通过：
`playwright-report/drawing-multisheet-after.json`；完整相关回归：
`playwright-report/drawing-multisheet-regression.json`。这些运行产物位于 Git 忽略目录。

## 发布与已有数据

仅需更新 **Web 镜像**，所有仍在编辑的客户端刷新/重新打开详情页，避免旧前端继续广播误删。
其他服务和 ConfigMap 不变。

本修复防止后续误删，不自动推断已经丢失的 drawing 位置、尺寸和文件关联。若旧逻辑已删除
协同记录且页面已经刷新，需要重新插入图片，或由文档所有者从包含图片的已保存版本恢复；
恢复旧版本会同时恢复该版本的其他内容，操作前应确认后续编辑的保留方式。
