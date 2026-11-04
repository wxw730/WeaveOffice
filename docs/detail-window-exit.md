# 详情页退出：尝试关窗与原页兜底

日期：2026-11-04。

## 行为与范围

表格和 Word 详情页的闲置弹窗、保存异常提示中的“退出”，不再跳转列表。
只有用户点击退出并完成必要确认后，才尝试关闭当前窗口；闲置计时到期本身不自动关窗。

| 场景 | 效果 |
| --- | --- |
| 普通闲置到期 | 与之前一样退出协作、释放编辑器，保留重新进入／退出弹窗 |
| 点击“退出”，浏览器允许关窗 | 清理资源后调用一次 `window.close()`，当前文档窗口关闭 |
| 浏览器忽略关闭／宿主关闭方法抛错 | 原 URL 显示“已退出文档，协作连接已断开，请手动关闭”，不跳转、不留白屏 |
| 兜底页点击“重新进入文档” | 重载当前地址，重新校验身份权限并读取最新内容；保留原文档与分享参数 |
| Excel 有未提交草稿 | 继续保留既有提示；明确点击“放弃修改并退出”才取消原生编辑，不自动提交 |
| 保存异常时点击退出 | 复用原有丢失风险确认；取消保留编辑器／连接，确认才退出 |
| iframe 中退出 | 不调用顶层或父窗口的关闭／导航；只释放嵌入编辑器并显示原页兜底 |
| 退出处理中切换路由／文档或卸载 | 代际校验阻止迟到确认关掉另一个文档窗口 |

兜底页不保留 Univer、Y.Doc、WebSocket 或空闲计时，不提供保存、导出、版本写操作。
关闭不了时不反复调用 close、不做定时探测、不写浏览器缓存，也不调用宿主未知 JS 桥。
退出只影响当前详情页，不注销登录、不关闭宿主或其他窗口、不影响其他人的协作。

## 实现

- 共用 `use-detail-window-exit.ts`：防重复点击、确认、释放、等待 Vue 卸载、尝试关闭。
  退出状态预先准备好；不根据 close 返回值、opener 或 history.length 猜测是否支持。
- 共用 `DocumentExitedState.vue`，同时用于桌面、移动端 Excel/Word；仅当前页重新加载。
- `usePersistenceSuspension` 暴露原有 `confirmLeave`，按钮不再依赖导航来触发警告。
  只有明确确认后才复位已结束会话的警告，防止关闭时重复弹原生离开提示。
- 退出时取消在途导出，阻止迟到的保存状态／版本恢复重新激活已退出的编辑器。
  既有权限撤销、必要重载和保存故障恢复策略保持不变。

## 部署与限制

仅更新 **Web 镜像**，已打开页面需刷新。API、Collaboration、Conversion、数据库、对象存储、
协同协议、Univer 安装补丁和 ConfigMap 均不变，没有新增路由或依赖。

窗口能否关闭取决于浏览器／宿主：脚本打开的窗口通常允许；手动打开的标签页可能被禁止。
不以浏览器模拟证明内网宿主允许关窗；需要在实际客户端确认关闭或兜底显示。
iframe 始终只退出自己的编辑会话，不擅自关闭宿主标签页。

## 验证入口

```bash
npm run verify:detail-window-exit
npm run verify:spreadsheet-pending-edit
npx playwright test e2e/detail-window-exit.spec.ts e2e/sheet-pending-leave.spec.ts e2e/persistence-suspension.spec.ts --workers=1 --reporter=line --output=test-results/detail-window-exit
npx playwright test e2e/collaborative-sheet.spec.ts --grep 'an idle client leaves' --workers=1 --reporter=line --output=test-results/detail-window-exit-idle
npm run build
```

浏览器测试使用隔离的本机协作服务和独立故障注入服务，不修改业务数据库／对象存储。
移动端是 Chrome 触摸模拟；真实宿主 WebView 和其他浏览器仍需实机验收。

## 本轮验收结果

- 退出控制器 8 项通过：清理／关闭顺序、关闭无效或抛错、iframe 隔离、重复点击、
  取消／失败、切换文档与卸载后的迟到结果；原有草稿与保存异常守卫回归通过。
- 真实 Chrome 共 24 项通过：新增退出专项 7 项、PC／移动端故障暂停恢复和明确退出 4 项、
  草稿与关闭刷新保护 9 项、原有双客户端闲置回收 1 项和单元格原生／协同撤销 3 项。
  验证了脚本打开窗口真实关闭、关闭被忽略／抛错的兜底、原 URL 保留、编辑器与 WebSocket
  释放、其他客户端继续编辑、重新进入读取最新值、草稿不广播、保存异常确认只出现一次。
- 导出客户端 54 项、版本与预览生命周期 29 项、Word 会话安全 7 项、表格生命周期验证通过。
- 前后端类型检查、生产构建和 `git diff --check` 通过；保留既有第三方 `use client` 与大分块警告。
- 未重跑真实 MySQL、对象存储或转换服务集成，未连接或更新内网环境，未清空业务数据。
