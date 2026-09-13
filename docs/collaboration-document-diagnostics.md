# 协作文档体积诊断

该工具用于建立大文档优化前后的可重复基线。它只读取 MySQL、对象存储和合并后的 Yjs 文档，
不会写入、压缩、迁移或重新保存任何数据。

## 使用方式

先在根目录 `.env` 中配置 `DATABASE_URL` 及 `OBJECT_STORAGE_*`，再按文档 ID、协作键或完整标题分析：

```bash
npm run analyze:collaboration-documents -- --document "测试表格1"
```

可以重复传入参数比较多个文档：

```bash
npm run analyze:collaboration-documents -- \
  --document "测试表格1" \
  --document "测试表格2"
```

分析全部文档（包括回收站文档）：

```bash
npm run analyze:collaboration-documents -- --all
```

需要保存机器可读的基准结果时增加 `--json`：

```bash
npm run analyze:collaboration-documents -- --all --json
```

## 指标含义

- `持久化总量`：对象存储快照正文与 MySQL 增量正文的字节数之和。
- `对象快照`：`yjs_document_snapshots.byte_size` 记录的当前自动快照正文大小。
- `MySQL增量`：快照之后仍保存在 `yjs_document_updates` 的增量正文大小。
- `合并后Yjs`：加载快照与增量并合并后，完整 Yjs 状态更新的字节数。
- `单元格记录`：Yjs `cells` Map 中实际存在的记录，不是表格可见区域大小。
- `仅样式单元格`：没有值、公式或其他内容，但单独保存了样式的记录。
- `空记录`：值、公式、样式和其他属性都没有有效内容的保守识别结果。空字符串、样式、富文本、
  自定义字段和未知扩展字段会保留；只有空对象、全为 `null/undefined` 或只剩值类型标记 `t` 的
  记录会判定为空。
- `重复样式单元格`：样式内容与同一范围内其他单元格完全一致的记录数。
- `样式引用单元格`：单元格没有内嵌完整样式，而是引用文档级共享样式字典的记录数。
- `样式字典`：文档级共享样式字典中的实际样式数量；新文档中大量相同样式应只占一条。
- `样式JSON潜在节省`：相同样式只保存一次时，样式 JSON 理论上可少保存的字节数。
- `加载毫秒`：从对象存储读取快照、从 MySQL 读取增量并合并所需时间；不包含公网传输和 Univer 渲染。

样式节省值只用于比较优化方向，并不等于最终 Yjs 二进制一定会减少相同字节数。做迁移前还必须
对值、公式、样式、图片、行列结构和双客户端协同进行回归验证。

## 回归测试

```bash
npm run verify:collaboration-metrics
```

测试使用内存中的 Y.Doc，不需要数据库，并验证诊断过程不会创建 Yjs 根类型或改变文档状态。

## 浏览器初始化指标

打开表格后，前端会在当前标签页内保留最近 20 次初始化结果。浏览器控制台可以直接查看：

```js
window.__WEAVEOFFICE_DIAGNOSTICS__.spreadsheetInitializations
```

每条结果包含文档权限加载、协作连接、Yjs 首次同步、Yjs 到 Univer 工作簿数据转换、Univer
初始化、首帧渲染和总耗时。首次按需加载表格编辑器时还会记录对应 JavaScript 资源的传输大小、
压缩后大小、解压后大小和加载耗时。指标只保存在当前页面内存和浏览器控制台，不上传单元格内容，
也不会写入数据库。

前端还会在初始化完成时触发 `weaveoffice:spreadsheet-initialized` 浏览器事件，后续可以在不修改
协同适配器的前提下接入监控上报。指标逻辑回归命令：

```bash
npm run verify:spreadsheet-performance
```
