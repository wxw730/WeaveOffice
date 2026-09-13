# WeaveOffice 文档版本存档设计

最后更新：2026-09-12

## 功能规则

- 文档 `owner` 和 `editor` 可以点击详情页右上角“保存”，或按 `Ctrl/Command + S`，把当前浏览器
  已同步的完整 Yjs 状态保存为一个不可变版本。
- 所有拥有当前文档访问权的用户都可以打开“查看版本”抽屉、查看版本列表并只读预览表格或 Word
  版本；预览允许框选并通过右键菜单或 `Ctrl/Command + C` 复制可见内容，但禁止编辑、剪切、粘贴
  和其他写入操作。预览不会加入协作房间，也不会写回当前文档。
- 表格版本预览使用该版本快照中保存的保护规则，而不是当前在线文档的最新规则。预览器把当前
  登录用户 ID 交给 Univer 原生权限引擎：无查看权限的单元格内容会被遮蔽且不能复制；指定查看者、
  指定编辑者和所有者可以查看并复制，其中编辑权限在预览页面仍不会开启写入。
- 只有 `owner` 可以“切换到此版本”或删除版本。`editor` 不能恢复和删除，`viewer` 不能创建。
- 切换不会自动替当前内容生成备份；需要保留时应先手动保存当前版本。

## 存储边界

MySQL `document_versions` 只保存版本 ID、文档 ID、对象文件 ID、创建者、创建时间和软删除时间。
完整版本正文使用 `application/vnd.weaveoffice.yjs-update` 保存到 MinIO/S3，文件元数据进入
`uploaded_files`，用途为 `archive`，对象键格式为：

```text
documents/{documentId}/archive/{year}/{month}/{fileId}.yjs
```

当前协作文档使用“对象存储中的自动压缩快照 + MySQL `yjs_document_snapshots` 元数据 +
`yjs_document_updates` 增量”恢复。手动版本存档和系统自动压缩快照虽然都在对象存储，但用途、
对象前缀和生命周期相互独立：前者供用户长期选择、预览、恢复，后者只用于快速恢复当前实时文档，
不能互相替代。版本中图片仍是稳定 `fileId` 引用，不重复复制图片正文；孤儿清理必须同时检查当前
文档和历史版本引用。

## API

```text
POST   /api/v1/documents/:collaborationKey/versions
GET    /api/v1/documents/:collaborationKey/versions
GET    /api/v1/documents/:collaborationKey/versions/:versionId/content
POST   /api/v1/documents/:collaborationKey/versions/:versionId/restore
DELETE /api/v1/documents/:collaborationKey/versions/:versionId
```

创建接口正文是完整 Yjs 二进制，最大 100 MB。API 会按文档类型还原并校验快照后再上传对象存储；
列表只返回元数据，用户点击查看时才下载版本正文，避免每次打开抽屉都传输所有历史内容。

## 安全切换流程

API 不直接修改协作数据库，而是使用仅内网开放的管理接口调用协作服务。API 和协作服务必须配置
相同的 `COLLABORATION_INTERNAL_TOKEN`，API 通过 `COLLABORATION_INTERNAL_URL` 访问协作服务。

```text
owner 发起恢复
→ API 再次校验 owner 和版本归属
→ 协作服务暂停该房间新连接并关闭现有连接
→ 等待该房间已排队增量落库
→ 目标当前快照写入对象存储，MySQL 事务切换快照元数据并删除旧增量
→ documents.collaboration_generation 原子加一
→ 客户端确认 generation 已更新后重新加载房间
```

WebSocket 连接携带当前 `generation`。旧页面、离线页面或恢复期间抢先重连的页面无法把旧 Y.Doc
重新合并到新版本；它们会重新读取访问接口并加载新代际。管理接口不经过 Nginx 公网代理。

## 验证

```bash
npm run db:migrate
npm run verify:document-versions
npm run verify:mysql-persistence
npm run verify:api
npm run build
```

浏览器至少使用两个窗口验证：编辑者保存后两边都能看到版本；viewer 只能查看；owner 切换时两边
自动重载并显示目标内容；旧内容不会在重连后反向合并；owner 删除后列表和对象存储都不再保留该
版本正文。表格和 Word 的版本预览均应能选择并复制内容，输入文字、删除、剪切和粘贴均不能改变
版本内容或当前在线文档。表格还要分别以无查看权限用户、指定查看者、指定编辑者和所有者验证
版本内保护范围：前者不显示且不可复制，后三者可查看和复制，但任何身份都不能修改版本内容。
