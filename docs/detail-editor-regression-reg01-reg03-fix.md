# REG-01 / REG-03 修复与验证

日期：2026-10-02，Univer OSS 1.0.3。

## 范围与结论

仅修复用户批准的 REG-01（Word 查看者实时正文）和 REG-03（DOCX 高亮导出）。
REG-02（表格名称框）和 REG-04（Word 表格后空段落往返）暂不修复，保留原有实现。
原始报告及结构化结果保留，未用修复后的结果覆盖原始失败记录。

## REG-01

根因：编辑器创建时使用 `disabled: readOnly`。Univer 1.0.3 的 `RichTextEditingMutation`
在 `disabled` 为真时直接返回空操作，即使标记了 `isSync` 也不例外，因此 Yjs 已收到内容，
查看者的 Univer 画面却不更新。刷新后重新从 Yjs 创建实例才显示新内容。

修复：

- 文档实例保持 `disabled: false`；查看者使用原生 `getPermission().setReadOnly()` 禁止本地 Edit。
- Yjs 远端回放增加原生命令执行选项 `fromCollab: true, onlyLocal: true`，保留 `isSync`、
  `noHistory` 和适配器回放 guard；接收别人的修改不当成本地写入，也不进入本人的撤销历史。
- 只设置本地 Edit 权限，不把查看者权限写入公共文档数据；复制、选区和远端光标继续保留。
- 不修改 WebSocket 服务端查看者写入拦截；成员和分享 viewer 的协议级只读回归通过。

使用 Univer OSS 原生权限接口，没有增加插件或修改依赖源码补丁。

## REG-03

根因：DOCX 导出 `createRunProperties()` 已处理字体、字号、文字颜色等字段，但遗漏 `ITextStyle.bg`。

修复：通过现有 RGB 校验函数写入 OOXML 文字 run 的
`<w:shd w:val="clear" w:color="auto" w:fill="RRGGBB"/>`。
使用 run shading 而非固定调色板的 `w:highlight`，保留任意 RGB 文字底色；已存在的导入逻辑
能把它读回 `ts.bg`。同一写法覆盖正文、表格内文字、页眉和页脚；无底色/非法颜色不输出该属性。
这不增加 Word 表格单元格底色的手动编辑功能，也不改变表格尾段落处理。

## 验证

修复前新增的两个查看者用例在桌面和移动模拟模式均失败；新增高亮导出断言也失败，
证明测试能够捕获原缺陷。

| 验证项 | 结果 |
| --- | --- |
| Word 光标/正文/表格及移动端编辑专项 | 19 / 19 通过 |
| 生产资源：表格、Word、桌面/移动只读 Word 实时更新 | 7 / 7 通过 |
| 真实 API + MySQL + S3 + WebSocket 三角色详情页 | 2 / 2 通过 |
| 页眉页脚连续协同、桌面/移动 Word 图片回显及编辑器切换 | 7 / 7 通过 |
| DOCX 导出专项 | 黄色高亮、任意 RGB、黑色底色、表格文字、页眉页脚往返通过；文字颜色/字号、图片等既有断言通过 |
| 文档模型、DOCX 导入、表格模型、XLSX 导入导出 | 通过 |
| 成员/分享授权及服务端 viewer 写入拦截 | 通过 |
| Univer 安装、补丁一致性、前后端类型检查及正常生产构建 | 通过 |

查看者专项使用真实键盘输入：正文、表格、页眉页脚连续更新及加粗均实时收到；
查看者输入和删除被阻止，Yjs 快照不改变；桌面 Ctrl/Command+C 可复制所选文字，
刷新后内容一致。真实三角色流程同时验证保存、版本列表、只读预览、恢复、删除及文件下载。
上述最终浏览器专项合计 35 / 35 通过，不包含暂不修复的 REG-02 名称框用例。

27 份本地样例均可导入并导出。14 份 XLSX 的比较全部通过；13 份 DOCX 的高亮/文字样式差异
全部消失，其中 8 份全部比较通过，5 份仅保留 REG-04 的正文空段落差异，按用户要求不处理。

日志：`test-results/reg01-reg03/`；截图/trace 位于各 `test-results/reg01-reg03-*` 目录。
Windows、内网 Chrome、WPS/Office GUI 和真实移动设备仍需用户部署后验收，浏览器模拟及
OOXML 重新解析不代替这些实机验证。

## 部署

更新 **Web 和 API** 镜像：查看者修复在 Web，DOCX 导出修复在 API 使用的 `document-export` 包。
Collaboration 服务未改，无需因本次修复更新它。无需改配置、DDL 或清空现有数据。
已经下载的旧 DOCX 不会自动改变，需要重新导出。
