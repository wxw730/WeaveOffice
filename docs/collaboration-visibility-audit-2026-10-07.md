# 表格、文档协同可见性检查报告

日期：2026-10-07。
检查基线：`c941e74c56fe81fe431986ccd1856227e137d816`，Univer OSS 1.0.3。

## 结论

新增确认 **1 个类似“其他浏览器看不到高亮”的问题**：接收方进入自己的单元格编辑状态时，
已收到的远端选区高亮会被清除。内容仍正常同步，本次复现中提交编辑后高亮恢复。

在本次覆盖的表格内容/样式/结构、文档正文/表格/页眉页脚、只读回放、断线重连、
图片、保存与导入导出场景中，未发现新的“协同数据已收到，但另一端正文或单元格不更新”问题。
这不等于所有设备、操作组合和数据规模均无缺陷。

另复现已知 **REG-02：名称框输入 A50 后视口没有滚动到目标行**，与协同高亮无关，
此前按用户要求暂不修复，见 `detail-editor-regression-reg01-reg03-fix.md`。
本次后续对照测试将它收窄为初始化早期的时序问题，详见下节。

**本轮没有修改业务代码、依赖、协议、数据库或配置。** 仅增加高亮专项测试及本报告；
AUD-PRESENCE-01 和 REG-02 按用户决定暂不修复。

## AUD-PRESENCE-01：本地编辑状态清除了远端选区高亮

### 复现步骤

1. 浏览器 A、B 以可编辑用户进入同一表格、同一工作表。
2. A 选中 `C4:D5` 后保持不动；B 能看到该选区高亮。
3. B 点击自己的 `G8`，A 的高亮仍正常。
4. B 按 `F2` 进入单元格编辑状态：B 页面上的 A 高亮消失。
5. B 输入 `Observer123` 并按 Enter 提交：A 收到 `G8` 的内容，B 的远端高亮恢复。
6. A 再选择 `C6`：B 正常显示新位置的高亮。

重复执行两轮均复现。测试同时检查原生选区绘制对象、Awareness 数据和编辑焦点，
不是仅凭“在线人数正常”推断高亮正常。

### 分层证据

| 时刻 | B 收到的 A 选区 | B 原生高亮对象 | 内容同步 |
| --- | --- | --- | --- |
| 进入编辑前 | `C4:D5` | 存在且有绘制控件 | 正常 |
| B 正在编辑 `G8` | 仍是 `C4:D5` | 空数组 | 连接未断开 |
| B 提交编辑 | 仍是 `C4:D5` | 恢复 | A 收到 `Observer123` |
| A 重新选择 `C6` | 更新为 `C6` | 正常 | 正常 |

进入编辑时的原始关键数据：

```json
{
  "awareness": [{
    "selectedSheetId": "sheet-1",
    "selections": [{
      "startRow": 3, "startColumn": 2,
      "endRow": 4, "endColumn": 3
    }]
  }],
  "highlights": [],
  "focus": { "tag": "DIV", "editable": "true" }
}
```

因此此次问题位于**显示层**，不是选区消息漏发、WebSocket 断开或文档内容丢失。
也不是此前图片地址的 `new URL()` / 浏览器协议解析问题。

### 原因

当前 `apps/web/src/features/collaborative-sheet/adapters/univer-awareness-adapter.ts`：

- 通过原生 `SheetsSelectionsService.selectionChanged$` 发布本地选区；这一修复本轮验证正常。
- 用 `FWorksheet.highlightRanges()` 绘制远端选区。
- 在 Awareness 变化和本地切换工作表时重绘远端选区。

安装的 `@univerjs/sheets-ui` 1.0.3 中，
`node_modules/@univerjs/sheets-ui/lib/es/index.js` 的 `MarkSelectionRenderController._addRemoveListener()`
监听 `SetCellEditVisibleOperation`，执行：

```ts
if (removeCommands.includes(command.id)) {
  this._markSelectionService.removeAllShapes()
}
```

远端高亮与其他原生辅助标记共用该标记服务，因而一并被清除。
项目适配器没有针对这一清理事件重新绘制：当 A 保持不动时，Awareness 数据虽然还在，
也不会立即因为该本地编辑事件触发重绘。

这属于原生临时高亮 API 与持久在线选区需求之间的生命周期衔接缺口，
不能仅凭它判定 Univer 的全部协同功能有问题。

### 影响和建议

- 建议优先级：P2，协同状态展示问题。
- 接收方编辑时暂时看不到对方选区，容易误以为对方不在编辑或协同断开。
- 已验证的内容输入、对端接收及提交后恢复正常；没有观察到该问题引发内容丢失。
- 不影响数据库持久化或 Office 文件格式，本问题不需要改表或清空数据。

建议后续在**现有 Web Awareness 适配器**中监听相关原生命令完成事件，
在原生清理完成之后合并调度一次远端高亮重绘，并随适配器销毁监听。
不建议增加定时轮询、每次按键全量同步、修改 Yjs 数据结构或直接给依赖打补丁。
命令监听的执行顺序、进入/退出编辑、Enter/Escape、双击、查找/复制标记及移动端需专项验证。
上述是待实施方案，本轮未实现，也未将尚未验证的路径列为已修复。

复现测试位于 `e2e/sheet-presence.spec.ts` 的
`AUD-PRESENCE: stationary peer highlights remain visible while the receiver edits a cell`。
只将最终“编辑中高亮应仍存在”断言标记为已知预期失败；
初始化、选区接收、内容同步、提交后恢复等断言失败仍会使测试失败。
修复后应撤除预期失败标记，否则正常通过会被 Playwright 判定为意外通过。

用户后续决定：AUD-PRESENCE-01 暂不修复，保留记录。已确认的复现入口是 F2；
原生清理依据是通用的编辑可见状态操作，不应据此认为只有 F2 才可能触发。

## REG-02 后续诊断：初始化早期跳转与正常手动操作不同

用户反馈本地名称框定位正常后，补做独立 Chrome 会话对照，未改业务代码。
表格详情页使用自动测试相同的预算演示表，名称框输入 `A50` 后回车，
同时检查实际画面、滚动状态、控制台异常，并随后输入 `Probe50` 验证实际落入的单元格。

| 操作 | 实际选区/随后输入位置 | 视口 | 回车触发的页面异常 |
| --- | --- | --- | --- |
| 页面就绪标记出现后立即输入 | `A50`，输入确实落入 A50 | 仍显示顶部，`sheetViewStartRow = 0` | `Cannot find "SheetsScrollRenderController2"` |
| 等 2 秒后输入 | `A50` | 已滚动，A50 可见，`sheetViewStartRow = 21` | 无 |
| 等 2 秒后逐字键盘输入 | `A50` | 正常滚动 | 无 |
| 先立即点击表格，再立即输入 | `A50` | 未滚动 | 同上 |
| 取消首行冻结后立即输入 | `A50` | 未滚动 | 同上 |

额外发现：早期读取滚动状态的测试 Getter 自身也可能报
`Cannot find "SheetScrollManagerService2"`。诊断时已单独捕获该 Getter 异常，
没有拿它代替真实 UI 故障：失败场景仍有名称框原生命令触发的 `pageerror`，
截图也确认视口留在顶部。选区实际跳到 A50，因此不是地址解析失败。

安装的 Univer 源码中，`UniverSheetsUIPlugin.onRendered()` 才调用 `_registerRenderModules()`，
其中注册 `SheetScrollManagerService` 和 `SheetsScrollRenderController`；
名称框的 `focusSelection()` 先执行设置选区，再执行 `ScrollToCellCommand`，后者直接获取滚动控制器。
本轮证据与“页面/协作就绪早于滚动模块就绪”的初始化窗口一致，
不是冻结首行导致，也不能解释成名称框在整个编辑周期都不可用。

等 2 秒是诊断对照条件，不是已实施的修复，更不是应给生产代码添加固定等待的建议。
用户正常打开页面再手动点击和输入，很可能已经越过该短暂窗口，因而一直正常；
没有证据把它归因于操作系统或 Chrome 版本。尚未针对真实鉴权详情页和内网做相同时序测量。

## 检查范围与结果

除了检查适配器事件入口，也验证了“原生模型 → Yjs/Awareness → 另一端原生模型 → 渲染”链路，
没有把只检查 Yjs 最终快照当作 UI 协同验收。

| 链路 | 检查/验证内容 | 本轮结果 |
| --- | --- | --- |
| 表格在线选区 | 鼠标、键盘、Facade 设置选区、编辑者/查看者、同账号多连接、三浏览器、切表、迟加入、关闭、重连、重建编辑器 | 除 AUD-PRESENCE-01 外通过 |
| 表格选区与结构 | 插入、删除行后，接收方高亮坐标与发起方实际原生选区一致 | 通过；不是“始终跟随同一个逻辑单元格”的承诺 |
| 表格内容与样式 | 普通输入、公式、数字格式、小数位、条件格式、数据验证、合并、行列尺寸、自动换行高度、批注 | 覆盖用例通过 |
| 表格复杂操作 | 整行/整列移动、隐藏/取消隐藏、标签颜色、填充、范围拖动、跨表复制/剪切、特殊粘贴、个人/共享筛选、离线并发 | 覆盖用例通过 |
| 图片和只读回放 | 插入/移动/移除浮动图片、行列尺寸变化、图片尺寸、查看者不误报编辑权限、图片刷新及远端回显 | 浏览器和真实服务联动用例通过 |
| Word 内容与光标 | 正文、表格、页眉页脚连续输入、相对位置光标/选区、长文档滚动、远端插入、查看者接收、重建 | 桌面及移动模拟覆盖用例通过 |
| 生命周期 | 订阅/销毁、取消初始化、重复进入、断开/重连、表格与 Word 切换的服务隔离 | 覆盖用例通过 |
| 持久化异常 | 保存失败后的暂停状态、提示、恢复及桌面/移动表现 | 受控故障用例通过；失败日志是测试注入结果 |
| 保存/导出确认 | 先提交编辑、同一连接有序保存和冻结快照、失败/断开/撤权/票据校验 | 专项通过 |
| 导入导出及资源保护 | 图片落存储、空白格样式、日期系统、正文/页眉页脚、权限、队列、超时、取消后的恢复 | 样例往返与受控故障用例通过 |

代码检查未发现其他已接入操作普遍依赖失效的 UI Facade `SelectionChanged` 事件。
内容与结构适配主要使用原生命令、核心 Facade 事件或模型订阅；
文档选区使用 `DocSelectionManagerService.textSelection$`，重绘还订阅文档布局和 Yjs 事务变化，
不是同一套表格临时 mark 高亮清理链路。
远端回放 guard、只读权限与 `fromCollab` / `onlyLocal` 参数也纳入检查。

个人筛选、当前激活工作表、查找面板及临时选区不全部持久化是既定行为；
不能把这些本地状态与未同步的业务内容混为一谈。

## 执行记录

| 测试组 | 命令 | 实际结果 |
| --- | --- | --- |
| 默认浏览器全量回归 | `node_modules/.bin/playwright test --reporter=list` | 112 项：104 通过，1 失败（既有 REG-02），7 跳过 |
| 真实四服务详情页联动 | `WEAVE_AUTH_E2E=true node_modules/.bin/playwright test --config playwright.detail-regression.config.ts --reporter=list` | 5 / 5 通过；补跑默认配置跳过的 5 个真实服务用例 |
| 高亮专项重复两轮 | `node_modules/.bin/playwright test e2e/sheet-presence.spec.ts --repeat-each=2 --reporter=list` | 12 次正常通过，2 次 AUD-PRESENCE-01 按预期复现失败；进程成功不代表缺陷已解决 |
| 转换、导出确认、入口保护 | `npm run verify:conversion` | 29 份样例导入、29 份导出往返通过；限流、超时、取消、权限、导出确认与 API admission 专项通过 |
| 表格/文档模型及生命周期 | `verify-collaborative-model.ts`、`verify-collaborative-document-model.ts`、`verify-collaborative-lifecycle.ts`、`verify-spreadsheet-awareness.ts` | 四项通过 |
| 类型和构建 | `npm run build`；新增测试独立严格类型检查；`git diff --check` | 通过；保留既有打包体积、依赖 `use client` 提示 |

默认配置跳过的另外 2 项是鉴权/登录场景，本轮没有补跑，未算作通过。
重复执行计数不是不同功能的数量，真实服务测试也不能与默认跳过项重复计为新增覆盖。

真实服务用例使用实际 API、Collaboration、Conversion、MySQL 和对象存储，
通过随机测试用户/文档限定创建与清理范围，没有清空普通业务数据。

## 验证边界

- 本次多浏览器指独立 Chrome 会话，不是已完成 Chrome、Safari、Firefox 全版本兼容矩阵。
- 移动端使用浏览器设备/视口模拟，没有真实手机触摸、系统输入法和软键盘验收。
- 没有连接内网 Windows Chrome 125，也没有新建 Docker 镜像或部署内网。
- Office 转换验证包含重新解析和模型比较，不能替代用户在 WPS / Microsoft Office 的逐页视觉验收。
- 不包含生产容量、长期运行、所有复杂保护范围组合和所有自定义 Office 内容。

按用户后续决定，AUD-PRESENCE-01 暂不修复，REG-02 继续保留待定。
如后续选择处理，应沿用失败用例验证，再做内网浏览器和移动端实机复核。
