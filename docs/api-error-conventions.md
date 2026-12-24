# WeaveOffice 错误码与用户提示约定

最后更新：2026-12-24

## API 错误格式

业务错误统一返回稳定错误码和中文消息：

```json
{
  "error": {
    "code": "DOCUMENT_ACCESS_DENIED",
    "message": "文档已被删除、移入回收站，或你没有访问权限。"
  }
}
```

`code` 供客户端逻辑、日志和自动化测试判断，不随展示文案调整；`message` 必须是适合直接阅读的
简体中文，不包含堆栈、SQL、内部路径或底层依赖错误。

## 在 K8s 中排查 API 请求

API 进程在响应结束后向标准输出写入单行 JSON。在 API 容器日志中搜索 `"event":"api_request"` 和
`"statusCode":401`，也可以按客户端响应头 `X-Request-Id` 对应的 `requestId` 查找某一次请求。
如果请求在网关或 Nginx 被拒绝，未到达 API，应查对应代理的访问日志。

下面摘录了一次未携带会话 Cookie 的请求。

```json
{"event":"api_request","method":"GET","path":"/api/v1/auth/me","statusCode":401,"sessionCookiePresent":false,"sessionTokenReadable":false,"requestBody":null,"responseBody":{"error":{"code":"AUTHENTICATION_REQUIRED","message":"请先登录后再继续操作。"}}}
```

- 200 只输出摘要，包含路由模板、请求方法、状态码、时间、耗时和请求 ID。其余状态码（包括 201、204）还记录路径参数、查询参数、请求体和响应体预览。没有请求体或响应体时对应字段为 `null`。
- `sessionCookiePresent` 表示 API 收到会话 Cookie，`sessionTokenReadable` 表示能从中解析出非空凭证。两项均为真也不能证明会话有效。
- `bodyParseError` 的 `invalid_body` 和 `too_large` 分别表示请求体解析失败和超出大小限制。此时不记录原始请求体。`validationTarget` 标识参数校验失败的位置（`body`、`query` 或 `params`）。
- 密码、令牌、用户名、文档标题等字段会脱敏，工号最多显示末四位。鉴权接口的请求体和查询参数只展示脱敏工号，其余值隐藏。二进制只记录类型标记和字节数。
- 每个预览字段单独处理，最多展开 5 层、80 个条目，每个数组最多预览 12 项，字符串最多保留 512 个字符。序列化后超过 3 KiB 的预览只展示片段并标记 `truncated`。日志仍可能含业务参数，应限制访问范围。

## 前端展示规则

- 前端以 `error.code` 为主映射标题和说明，不直接依赖服务端英文或代理层文本。
- 未识别的 400、401、403、404、409 和 5xx 按状态码显示统一中文兜底。
- 网络不可用、参数校验和未知异常不得直接展示浏览器或依赖库的原始错误。
- 登录页和文档列表使用统一错误提示组件；文档加载失败使用完整错误状态页。
- 文档无法打开时提供“返回文档列表”和“重新加载”，不能只显示一行错误文本。

## 当前业务错误码

| 错误码 | 用户含义 |
| --- | --- |
| `AUTHENTICATION_REQUIRED` | 登录状态无效，需要重新登录 |
| `INVALID_CREDENTIALS` | 工号或密码错误 |
| `USER_ID_ALREADY_REGISTERED` | 注册工号已经存在 |
| `DOCUMENT_ACCESS_DENIED` | 文档已删除、在回收站或当前用户无权限 |
| `DOCUMENT_RENAME_DENIED` | 当前用户不能重命名文档 |
| `DOCUMENT_TRASH_DENIED` | 当前用户不能把文档移入回收站 |
| `DOCUMENT_RESTORE_DENIED` | 当前用户不能恢复文档 |
| `DOCUMENT_DELETE_DENIED` | 当前用户不能永久删除文档 |
| `DOCUMENT_MEMBER_LIST_DENIED` | 当前用户不能查看文档成员 |
| `DOCUMENT_MEMBER_MANAGE_DENIED` | 当前用户不是文档所有者，不能管理成员 |
| `DOCUMENT_USER_NOT_FOUND` | 添加成员时没有找到对应注册用户 |
| `DOCUMENT_MEMBER_ALREADY_EXISTS` | 用户已经是当前文档成员 |
| `DOCUMENT_MEMBER_BATCH_INVALID` | 批量新增/修改/移除成员的数量、工号、角色或重复用户不合法 |
| `DOCUMENT_MEMBER_NOT_FOUND` | 被操作的用户已不是当前文档成员 |
| `DOCUMENT_MEMBER_OWNER_IMMUTABLE` | 尝试直接修改或移除文档所有者 |
| `DOCUMENT_OWNER_TRANSFER_TARGET_INVALID` | 所有权转让目标不是有效的其他成员 |
| `DOCX_FILE_INVALID` | 上传内容不是有效、可解析的 `.docx` 文件 |
| `DOCX_FILE_TOO_LARGE` | 上传的 `.docx` 超过 20 MB |
| `DOCX_DOCUMENT_EMPTY` | `.docx` 中没有可导入的正文内容 |
| `DOCX_DOCUMENT_TOO_LARGE` | `.docx` 的正文、段落、表格或图片超过当前导入规模限制 |

新增分享、上传和导出 API 时，应先定义业务错误码，再在前端统一映射中增加对应提示和自动化
测试。
