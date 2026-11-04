# 系统列表页：文档统一在新窗口打开

日期：2026-11-04。

## 行为

- 自带首页“我的文档／我参与的”中的 Excel、Word 名称链接使用 `target="_blank"`，保留原列表。
  链接仍支持键盘、右键和复制地址；使用 `noopener noreferrer` 隔离来源窗口。
- 新建表格、新建文档、导入 XLSX／DOCX 均不再通过 `router.push()` 占用当前列表页。
  用户操作时先打开“正在准备文档”的窗口，等接口成功后用路由解析的同源地址替换该准备页，
  避免慢转换完成时丢失用户操作所带来的弹窗许可；准备窗口不保留可控制列表页的 `opener`。
- API 失败关闭准备窗口，原页提示错误、恢复按钮；新建对话框保留输入，可以手动重试。
- 新窗口被拦截、打开方法抛错，或用户提前关闭准备窗口：仍完成原有保存，列表保留结果并提示
  从“我的文档”点击名称打开。不会自动重复创建／导入，也不降级成当前窗口跳转。
- 用户离开列表时关闭尚未转入详情的准备窗口；迟到响应不再更新已离开的页面或弹窗。
  已经打开成功的文档窗口独立存在，列表离开、刷新或销毁不会替它关窗。
  关闭准备窗口／离开列表不等于撤销服务端写入，成功结果仍可在列表重新读取。
- 原有导入兼容性警告保留在列表页；历史版本预览仍按原方式在独立新窗口打开。
  回收站仍不提供文档详情链接；恢复、重命名、成员、分享、登录跳转不改变。

新窗口具体展示为浏览器 Tab 还是独立窗口，由浏览器设置决定；不强制全屏或最大化。
宿主 `HostOfficeHome.txt`／`HostOfficeRoot.txt` 不修改。

## 与退出功能的关系

从列表打开的详情页可以通过原有“退出”逻辑尝试关闭自身，列表和其他文档不受影响。
**本次不改变闲置计时：到期仍先退出协作并显示提示，用户点击“退出”才尝试关窗。**
Excel 未提交内容与保存异常的确认规则不变，浏览器禁止关窗时仍保留已退出页面兜底。
见[详情页退出说明](./detail-window-exit.md)。

## 实现与部署

- `apps/web/src/views/HomeView.vue`：链接目标、新建／导入完成后的窗口交接、离页清理。
- `apps/web/src/lib/reserve-document-window.ts`：准备窗口、取消及成功交接；不轮询或持久化。
- 无 API／Collaboration／Conversion、数据库、Yjs 协议、Univer 补丁、依赖或 ConfigMap 变化。
  仅需重新构建部署 **Web 镜像**，已打开页面刷新后生效。

## 验证入口

```bash
npx playwright test e2e/home-document-windows.spec.ts --workers=1 --reporter=line
npm run verify:detail-window-exit
npm run build
```

专项使用真实 Chrome、隔离的本机 WebSocket 和模拟业务 API，覆盖两类文档与三种角色、
详情真实关闭后列表仍在、新建／导入成功及警告、失败回收、拦截兜底、提前关闭和迟到响应。
既有认证浏览器回归同步适配新窗口入口；本专项不等于真实 MySQL／对象存储／转换验收。
实际宿主客户端与其他浏览器的窗口策略仍需各环境实测。

## 本轮结果与额外发现

- 新窗口专项 **18 项全部通过**；Excel／Word、三种角色均验证了真实详情退出后仅关闭自身 Tab。
- 前后端类型检查、生产构建、退出控制器 8 项及原有未提交内容／保存异常离开守卫验证通过。
  构建仅保留原有第三方 `use client` 与大分块警告；`git diff --check` 通过。
- 与原退出专项合跑 25 项，**24 通过、1 失败**。失败为
  `word: blocked close leaves an inactive detail page; reenter reads peer updates (mobile=false)`；
  随后独立重复 3 次均复现。退出兜底、WebSocket 释放、重进读取远端最新内容等断言均通过，
  最后“控制台无错误”的断言捕获 `Cannot read properties of null (reading 'clone')`。
- 该用例直接打开 Word 详情，不经过列表；堆栈为原生大纲的
  `auditTime(33) → readLayout → tableBounds → _getTableViewportSignature → getOffsetConfig → transform.clone()`，
  表现为销毁后的延迟布局读取。此证据指向渲染清理时序，尚未作上游根因／基线版本对照确认。
  本次未修改该编辑器路径、增加补丁、屏蔽异常或放宽断言，留作后续单独处理。
  证据保留在 `test-results/home-document-windows-final-20261104` 和
  `test-results/home-document-windows-word-recheck-20261104` 的截图与 trace 中。
- 真实 MySQL／对象存储／转换认证浏览器场景本次未重跑；既有长流程用例已适配新窗口入口，
  测试清单解析通过，不据此宣称真实后端集成验收通过。
