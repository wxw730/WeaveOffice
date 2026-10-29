# 图片下载访问策略

日期：2026-10-29。按用户确认，仅图片下载取消 Session 与用户文档权限校验，保留文件读取链路。

## 行为与边界

接口不变：`GET /api/v1/documents/:collaborationKey/files/:fileId`。

- 一次参数化 SELECT 联查 `uploaded_files` 与 `documents`，按真实关联解析文档 ID；不假设
  `collaborationKey` 等于 `documents.id`。要求文档 `active`、文件 `ready`、`deleted_at IS NULL`，
  文件 bucket 与当前服务配置匹配。
- 只有持久化用途为 `image`，且 MIME 精确为 `image/png`、`image/jpeg`、`image/gif`、
  `image/webp` 或 `image/bmp`，才能匿名读取。不凭后缀或客户端声明判断。
- 合格图片不读取 Cookie，不调用认证／授权服务，不访问 `sessions`、`sys_user`、
  `document_members` 或分享表。正常请求为 **1 次 SQL SELECT + 1 次对象存储 GET**。
- 其他文件继续认证、检查文档权限与文档 ID，并复用已读取的元数据；对象存储读取发生在鉴权
  之后。图片 MIME 的 `attachment` 也不公开；原始导入文件、版本存档等同样不公开。
- 缺失、无效或跨文档文件不会公开内容，保留旧的认证错误处理：未登录通常 401，无权限 403，
  有权限但文件不可用 404。对象存储缺失／读取失败／字节数不符返回 503，数据库异常返回 500，
  不重试、不绕过检查。
- 保留 `private, no-store`、`nosniff`、原 MIME、文件名及正文长度校验；不增加 CDN、签名 URL、
  数据缓存或私有 bucket 的公开访问设置。

安全取舍：知道完整有效图片地址的人即可读取，即使未登录或已被撤销成员／分享权限。
这不是每用户权限保护的图片链接。图片删除、文档回收或文档删除会阻止后续新请求；已返回的
图片和已开始读取的请求不能被追溯撤回。不将随机 fileId 当作身份认证。

上传仍要求 Session 和 owner/editor 权限。服务端 XLSX/DOCX 导出、版本读取继续使用原有
授权流程与 `files.download(fileId, documentId)`，不经过匿名下载分支。协同数据和图片引用格式不变。

## 收益与部署

对普通成员原先每张图片约 4 次 SQL（Session UPDATE、身份 SELECT、文档权限 SELECT、
文件 SELECT），现在为 1 次文件／文档联查且不写数据库。50 人各请求 100 张对象存储图片，
不计其他页面接口、缓存或重试：图片部分从约 20,000 次 SQL 降为 5,000 次 SELECT；仍有
5,000 次对象存储 GET，不是数据库零交互。

只需构建并更新 API 镜像。不需要更新 Web、Collaboration、Conversion，不改 ConfigMap、数据库
结构、会话有效期或对象存储配置。此结论仅针对本次改动，不包含工作区中其他尚未提交的修改。

## 验证

使用项目 Node.js 24 环境：

```bash
npm run verify:document-images
npm run verify:document-images:integration
npm run verify:session-authentication
npm run verify:api
npm run verify:files
npm run verify:files:integration
npm run verify:imports
npm run verify:document-versions
npm run build
```

专项 HTTP 测试覆盖五种图片 MIME、无／失效／异常 Cookie、撤销权限后的图片、其他用途／类型
的认证、跨文档、失效元数据、上传拒绝、对象／数据库异常和 100 并发的 SQL 与存储调用计数。
集成测试使用真实 MySQL、MinIO 和 HTTP，验证不同于文档主键的 collaborationKey、50 并发、
权限撤销、文档回收／删除、文件状态、错误 bucket、对象缺失，以及原内部下载的文档隔离。
测试只创建唯一夹具，结束后回滚测试数据库事务并清理自己的对象，不清空业务数据。

本次通过：图片 HTTP 专项 40 项（含 100 并发）、真实 MySQL/MinIO 专项 18 项（含 50 并发）、
Session 认证专项 22 项、常规 API 与 XLSX 导出权限 49 项、文件单元与集成测试、真实
XLSX/DOCX 含图片导入导出和版本存档测试，以及前后端类型检查／生产构建。
构建仅有既有第三方 `use client` 和大分包警告；未对内网 GreatDB 或宿主客户端进行现场验证。
