# WeaveOffice 文档版本存档设计

最后更新：2026-12-30

## 功能规则

- 文档 `owner` 和 `editor` 可以点击详情页右上角“保存”，或按 `Ctrl/Command + S`，把当前浏览器
  已同步的完整 Yjs 状态保存为一个不可变版本。
- 桌面 Excel 详情页通过“保存”右侧“更多操作 → 查看版本”打开版本抽屉。同一菜单还收纳“一键防护”
  （仅所有者）和“导出 XLSX”。移动端表格详情页只保留有编辑权限时的“保存”。Word 详情页保留“查看版本”按钮。
- 所有拥有当前文档访问权的用户都可以查看版本列表并只读预览表格或 Word
  版本；预览允许框选并通过右键菜单或 `Ctrl/Command + C` 复制可见内容，但禁止编辑、剪切、粘贴
  和其他写入操作。预览不会加入协作房间，也不会写回当前文档。
- 表格版本预览（独立页面及详情页内弹窗）通过 Univer 原生 API 关闭无编辑权限提示，双击或尝试
  输入时静默保持只读；不关闭权限检查，不影响普通详情页的权限提示和多人编辑锁定提示。
- 表格版本预览使用该版本快照中保存的保护规则，而不是当前在线文档的最新规则。预览器把当前
  登录用户 ID 交给 Univer 原生权限引擎：无查看权限的单元格内容会被遮蔽且不能复制；指定查看者、
  指定编辑者和所有者可以查看并复制，其中编辑权限在预览页面仍不会开启写入。
- 只有 `owner` 可以“切换到此版本”或删除版本。`editor` 不能恢复和删除，`viewer` 不能创建。
- 切换不会自动替当前内容生成备份；需要保留时应先手动保存当前版本。

## 独立版本预览页面

除现有“详情页 → 查看版本 → 查看”的全屏弹窗外，新增独立前端路由：

```text
/document-preview/:collaborationKey/versions/:versionId
/document-preview/:collaborationKey/versions/:versionId?share=分享令牌
```

- `collaborationKey` 是文档协作标识，与详情页和版本 API 使用的标识相同；不要假定它总是数据库 `documents.id`。
- `versionId` 是版本列表 API `GET /api/v1/documents/:collaborationKey/versions` 返回的版本 `id`，不是文件 ID。
- 页面根据原访问接口返回的文档类型自动选择 Excel 或 Word 只读预览组件，不需要额外的类型参数。
- 先检查 Cookie 登录和当前文档访问权限，再从既有版本内容接口下载快照。版本必须属于目标文档；
  登录失效、无权限、版本不存在或存储故障明确显示错误，不回退到当前在线内容。
- 页面不创建 WebSocket/Awareness，也不保存、恢复或删除版本。切换地址、离页时取消在途请求，
  旧结果不能覆盖新版本；加载失败可手动重试。详情页原有弹窗、保存和恢复流程不变。
- 桌面和移动端沿用既有只读预览能力。图片仍通过原文件读取通道加载，不额外复制图片或调用 Conversion。

### 首页列表入口

主系统首页“我的文档”和“我参与的”列表操作列增加“预览版本”，owner/editor/viewer 均可使用，
回收站不显示该入口。点击后按需读取该文档的版本元数据，在弹窗中展示保存时间、保存人和大小；
点击目标版本的“预览”，通过普通新窗口链接打开上述独立页面，首页列表保持不变。
没有版本时显示“暂无已保存版本”；读取失败明确显示错误并支持手动重试，不伪装成空列表。
关闭弹窗、离开首页或切换列表时取消在途请求，迟到结果不能覆盖另一文档。
版本正文直到打开独立页面时才下载，不预加载每个文档的版本列表／快照，也不加入协作房间。
该入口不提供保存、恢复或删除操作；现有详情页版本弹窗和列表其他操作保留。
宿主复制使用的 `HostOfficeHome.txt` 不在本次首页修改范围内。

可以直接访问、刷新，或由宿主使用相对路径 `window.open`／同源 iframe 打开。示例：

```js
// 在用户点击事件中调用；两个参数来自宿主当前文档和既有版本列表。
const url = '/document-preview/' + encodeURIComponent(collaborationKey)
  + '/versions/' + encodeURIComponent(versionId)
window.open(url, '_blank')
```

部署只需更新 Web，不修改后端接口、数据库、协同协议或对象存储格式。Office 自身 Nginx 已有
SPA 回退，无需修改 ConfigMap；宿主如果只代理指定路径，须把 `/document-preview/` 加入宿主
Nginx／Vue 开发代理，继续复用已有 `/api/v1/`、`/assets/` 和运行时配置代理。
根目录 [host-office-nginx.txt](../host-office-nginx.txt) 已补齐该 location。
宿主应先完成原有宿主登录，使 Cookie 在代理域下生效；本页面不根据 URL 中的用户 ID 自动登录。
若宿主禁止 iframe，需由宿主自行放行，不修改系统安全策略。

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

2026-11-02 独立页面专项：

- `npm run verify:version-controls`：29 项保存／取消／预览资源生命周期用例通过。
- 生产资源 `e2e/mobile-production/version-preview.spec.ts`：16 项通过，覆盖桌面和移动端 Excel／Word
  只读、刷新、无 WebSocket／写请求、登录和权限、401／404、重试、分享参数、切换／离页取消、
  损坏快照、Excel↔Word 切换及同源 iframe。移动端使用 Chrome 触摸模拟，不替代宿主／手机实机验收。
- `e2e/document-version-controls.spec.ts`：原弹窗 6 项通过，保留保存锁、取消与反复开关预览。
- 首页列表入口 `e2e/mobile-production/home-version-preview.spec.ts`：10 项通过，覆盖 Excel／Word
  从列表选择指定版本并打开新窗口、editor/viewer 参与文档、空列表、错误与重试、取消与离页、
  不提前下载版本正文及回收站隐藏入口。真实详情回归另验证 viewer 从首页打开保存 A，而在线内容已改为 B。
- `playwright.detail-regression.config.ts`：真实 API／Collaboration／Conversion、MySQL 和 MinIO
  的 5 项详情回归通过；新增真实归档预览及图片读取、viewer 读取已保存 A 而在线房间已改成 B，
  保留原有协同、导入、导出、版本恢复／删除。只使用并清理本轮唯一测试账号和文档，不清库。
- 前后端类型检查、生产构建及差异空白检查通过；仍保留已有第三方 `use client`／大包提示。

同日静默只读提示调整复测：上述生产资源 26 项通过，另补验桌面／移动端 Excel 双击、F2、输入与
原生写命令均不改变内容、不显示权限弹窗，桌面可复制可见原文、移动端保留选择。原版本控件 6 项、
移动端只读选择及普通表格保护各 1 项通过；只读复制策略单测、前后端类型检查和普通生产构建通过。
未更改后端认证、协同或导入导出逻辑，本次未重跑真实数据库／对象存储的 5 项集成测试。

复测独立页面（启用测试驱动的构建仅用于测试，不用于部署）：

```bash
VITE_DISABLE_AUTH=false VITE_ENABLE_E2E_DRIVER=true npm run build
node_modules/.bin/playwright test --config playwright.mobile-production.config.ts version-preview.spec.ts home-version-preview.spec.ts
node_modules/.bin/playwright test e2e/document-version-controls.spec.ts
WEAVE_AUTH_E2E=true node_modules/.bin/playwright test --config playwright.detail-regression.config.ts
VITE_ENABLE_E2E_DRIVER=false npm run build
```

两个浏览器配置使用隔离端口，真实服务组仍读取本地 `.env`。开发服务器的 HMR WebSocket 与协作
房间连接不同；真实服务测试仅统计 `/collaboration/`，生产预览专项则验证完全没有 WebSocket。
宿主客户端、真实内网反代和 K8s 部署未由本机测试代替，部署后需按上述地址验证新窗口／iframe。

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
