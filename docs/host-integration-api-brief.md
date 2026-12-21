# 宿主接入接口文档

## 一、宿主模式登录

- **方法**：`POST`
- **地址**：`/api/v1/auth/host-login`
- **请求头**：`Content-Type: application/json`
- **前提**：服务端开启 `AUTH_MODE=host` 或 `hybrid`，无需已有登录态。

### 请求参数

| 参数 | 位置 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- | --- |
| `userId` | JSON Body | string | 是 | 对应 `sys_user.user_name`。1～36字符，字母或数字开头，后续允许字母、数字、`.`、`_`、`-`；区分大小写 |

```json
{"userId":"A10001"}
```

### 返回参数

成功：HTTP `200`。

```json
{"user":{"userId":"A10001","userName":"张三"}}
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `user.userId` | string | 用户标识，来自 `sys_user.user_name` |
| `user.userName` | string | 用户姓名，来自 `sys_user.real_name` |

响应通过 `Set-Cookie` 写入 `weaveoffice_session`，JSON不返回Token。浏览器须允许Cookie；
使用同源代理调用时自动保存并在后续请求携带，`fetch` 可设置 `credentials: 'include'`。
同一用户已有有效Cookie会话时复用，不新增、不续期；没有可复用会话时新建。

### GDT 密文登录

API 需配置与当前宿主匹配的 `GDT_SECRET_KEY_BASE64`。未配置时有效格式的登录请求返回
HTTP 503 `GDT_LOGIN_NOT_CONFIGURED`。密钥只由服务端保管，见 [部署说明](./gdt-token-decryption.md)。

- **方法／地址**：`POST /api/v1/auth/gdt-login`
- **请求头**：`Content-Type: application/json`
- **请求参数**：JSON Body 的 `token`，必填 string，1～4096字符；支持标准 Base64 或一次 URL 编码。
- **处理**：SM4 解密后取第一个逗号前的工号，匹配 `sys_user.user_name`；逗号后内容暂不校验有效期。
- **响应及会话**：返回 `user` 和 `sessionToken`，同时设置 Cookie；会话复用／有效期规则与宿主登录相同，同样需 host/hybrid 模式。

请求示例：

```json
{"token":"宿主提供的SM4密文"}
```

成功响应（HTTP `200`）：

```json
{
  "user": {"userId":"A10001","userName":"张三"},
  "sessionToken": "与weaveoffice_session相同的值"
}
```

`user` 字段含义同上；`sessionToken` 为 string，是原始 Session Token，与响应 Cookie
`weaveoffice_session` 的值相同，不是数据库 ID 或哈希。其他接口仍使用 Cookie 认证。
该值是敏感登录凭证，勿记录或公开；响应设置 `Cache-Control: no-store`。

不要额外传 `userId` 或姓名；身份从密文解析、姓名从数据库读取，不回传输入密文、解密明文或密钥。

## 二、批量新增文档与人员关系

- **方法**：`POST`
- **地址**：`/api/v1/documents/members/batch`
- **请求头**：`Content-Type: application/json`
- **认证**：携带 `weaveoffice_session` Cookie；调用者必须是该活动文档的所有者。
- **用途**：同一Excel／Word文档，一次添加1～3000名用户的权限，不创建文档或用户。

### 请求参数

| 参数 | 位置 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- | --- |
| `documentId` | JSON Body | string | 是 | 文档UUID，即 `documents.id`，与 `members` 同级 |
| `members` | JSON Body | array | 是 | 1～3000项，同批用户不能重复 |
| `members[].userId` | JSON Body | string | 是 | `sys_user.user_name`，用户须存在且 `status=1`；格式同宿主登录的 `userId` |
| `members[].role` | JSON Body | string | 是 | `editor`：可编辑；`viewer`：只读；不能指定 `owner` |

```json
{
  "documentId": "b0fb4044-d33a-4358-ae4d-a38ba97ac469",
  "members": [
    {"userId":"A10001","role":"editor"},
    {"userId":"A10002","role":"viewer"}
  ]
}
```

### 返回参数

成功：HTTP `200`。以下示例中，A10001为本次新增，A10002原本已存在。

```json
{
  "members": [
    {
      "userId":"A10001","userName":"张三","role":"editor",
      "createdAt":"2026-10-28T02:00:00.000Z","updatedAt":"2026-10-28T02:00:00.000Z"
    },
    {
      "userId":"A10002","userName":"李四","role":"viewer",
      "createdAt":"2026-10-27T02:00:00.000Z","updatedAt":"2026-10-27T02:00:00.000Z"
    }
  ],
  "addedUserIds":["A10001"],
  "existingUserIds":["A10002"]
}
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `members` | array | 仅返回本次请求的用户，顺序与请求一致 |
| `members[].userId` | string | 用户标识 |
| `members[].userName` | string | 用户姓名 |
| `members[].role` | string | 实际角色：`owner`、`editor`、`viewer`之一 |
| `members[].createdAt` / `updatedAt` | string | 关系创建／更新时间，ISO 8601格式 |
| `addedUserIds` | string[] | 本次新增的用户标识 |
| `existingUserIds` | string[] | 原本已存在的用户标识，角色和时间戳保持不变 |
