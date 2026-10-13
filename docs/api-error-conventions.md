# WeaveOffice 错误码与用户提示约定

最后更新：2026-10-12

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
