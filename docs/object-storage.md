# CebOffice 对象存储设计

最后更新：2026-10-13

## 1. 当前范围

对象存储阶段采用 S3 兼容协议：本地使用 MinIO，生产可以切换到兼容 S3 API 的云服务。首轮已经
完成统一存储接口、MinIO/S3 适配器、MySQL 文件元数据、受保护的上传下载 API 和 API 就绪检查；
首页 XLSX/DOCX 导入的原始文件、表格和 Word 编辑器中新插入的图片，以及用户手动保存的文档
版本已经接入；普通附件与导出文件尚未切换。旧文档里的 Base64 图片仍可继续显示、协同和导出，
不要求迁移历史数据。

代码边界：

- `packages/object-storage`：只负责对象的健康检查、上传、读取元数据、下载和删除，不负责用户权限。
- `packages/files`：组合文件元数据与对象存储，负责文件校验、对象键和上传下载生命周期。
- `packages/document-versions`：负责不可变版本元数据以及版本正文的保存、读取和删除。
- `apps/api`：组合鉴权、文件应用服务和对象存储，对外提供受保护的文件接口。
- `apps/worker`：后续处理导入导出、缩略图、孤儿清理等异步任务。

这种分层不会把 MinIO SDK 调用散落到 Vue、Univer 或文档领域服务中。生产切换对象存储供应商时，
只要兼容 S3 协议和当前接口，就不需要修改编辑器协同协议。

## 2. 配置

对象存储默认关闭；未配置时 API 仍可正常启动，`/ready` 将其报告为 `not_configured`。启用后如果
存储不可用，`/ready` 返回未就绪，避免上传请求进入一个无法持久化文件的实例。

```dotenv
OBJECT_STORAGE_ENABLED=true
OBJECT_STORAGE_ENDPOINT=http://127.0.0.1:9000
OBJECT_STORAGE_REGION=us-east-1
OBJECT_STORAGE_BUCKET=weaveoffice
OBJECT_STORAGE_ACCESS_KEY=replace-with-local-access-key
OBJECT_STORAGE_SECRET_KEY=replace-with-local-secret-key
OBJECT_STORAGE_FORCE_PATH_STYLE=true
OBJECT_STORAGE_CONNECTION_TIMEOUT_MS=10000
OBJECT_STORAGE_REQUEST_TIMEOUT_MS=120000
```

本地 MinIO 使用路径风格地址；生产供应商如果要求虚拟主机风格，则将
`OBJECT_STORAGE_FORCE_PATH_STYLE` 设为 `false`。密钥只保存在部署环境变量或密钥管理系统中，不能
提交到 Git。

2026-10-13（AUD2-03 A）：S3 客户端默认建连超时 10 秒、单次请求超时 120 秒，超时会
明确拒绝请求，而不是仅记录 SDK 告警。两个环境变量均为 1～2147483647 的整数毫秒值；
不配置继续使用默认值。SDK 现有重试策略不变，因此不是整个文件操作的总耗时保证。
响应头已经返回后的响应体卡顿，也不由此方案保证总超时；仍需调用方传入取消信号，
本轮未扩展 FileService 的取消链路。协作快照已有单操作 30 秒取消保护，保持不变。
专项测试：`npm run verify:object-storage-timeouts`。

## 3. 元数据模型

MySQL `uploaded_files` 保存：

- 文件 ID、所有者和可选的文档归属；
- bucket、object key、原始文件名和 content type；
- 文件字节数、SHA-256 摘要和对象存储 ETag；
- `import`、`image`、`attachment`、`export`、`archive`、`thumbnail` 用途；
- `pending`、`ready`、`deleted` 生命周期及时间字段。

MySQL 不保存对象正文。`document_id` 删除后设为 `NULL` 而不是级联删除元数据，使后台清理任务仍
能找到并删除对象存储中的实体，避免只删数据库记录后形成不可见孤儿。

## 4. 写入生命周期

```text
权限与配额校验
→ 生成 fileId / objectKey / SHA-256
→ MySQL 预留 pending 元数据
→ 上传到对象存储
→ MySQL 标记 ready 并记录 ETag
→ 返回稳定 fileId
```

上传失败时立即尝试删除可能存在的对象，并将元数据标记为 `deleted`；进程异常退出等无法即时补偿的
记录由后续定时清理任务处理。业务文档只引用稳定 `fileId`，
不直接保存带签名 URL；非图片下载时 API 根据当前用户和文档权限重新授权，图片下载策略见下文。
删除采用先标记再异步清理，
确保对象存储暂时失败时仍可重试。

公开上传用途目前只有 `image` 和 `attachment`。对象键不包含原始文件名，采用
`documents/{documentId}/{purpose}/{year}/{month}/{fileId}.{extension}`，避免文件名碰撞和路径注入；
数据库保留原始文件名用于下载展示。

## 5. 文件 API

```text
POST /api/v1/documents/:collaborationKey/files
  ?fileName=<文件名>
  &purpose=image|attachment
  &shareToken=<可选>

GET /api/v1/documents/:collaborationKey/files/:fileId
  ?shareToken=<可选>
```

上传请求正文是原始二进制，`Content-Type` 必须与扩展名及文件签名一致。owner/editor 可以上传，
viewer 只能下载。2026-10-29 起下载分为两类：图片用途且 MIME 为 PNG/JPEG/GIF/BMP/WebP 的
文件免 Session 和用户文档权限校验，其他文件仍需当前用户或分享链接的访问权限；两类均检查
fileId 确实属于该有效文档、文件 ready 且未删除、bucket 匹配。图片请求只执行一次元数据联查，
之后读取对象存储，不更新 Session。有效图片 URL 可被知道该地址的未登录人员读取，退出登录、
撤销成员／分享权限不会使图片 URL 失效；文档移入回收站、删除或文件标记删除后不再可读。
详细边界见[图片下载访问策略](./document-image-download-policy.md)。

图片最大 10 MB，附件最大 25 MB；当前允许 PNG、JPEG、GIF、BMP、WebP、PDF、UTF-8 文本、
CSV、ZIP、XLSX 和 DOCX，不接收 SVG/HTML 等可执行内容。这里的签名校验是基础格式防护，不能替代
后续生产环境的病毒扫描和内容安全策略。

XLS、XLSX、DOCX 导入完成转换后，API 先将初始 Yjs 正文写入自动快照目录，再事务创建文档、
所有者关系和第 1 版快照索引。初始快照上传失败返回 503。后续保存图片或原件失败时，沿用文件和文档
补偿流程，永久删除事务提交后再清理快照对象。成功时原始文件记录使用 `purpose=import`，关联
新文档 ID，导入接口响应结构不变。详见[导入存储与失败处理](office-conversion-service.md)。

表格和 Word 复用 Univer Drawing 插件提供的 `IImageIoService` 扩展点：用户选择或粘贴图片时，
浏览器先把原始二进制上传到文件 API，上传成功后 Univer 才创建 drawing。Yjs 中只保存
`weaveoffice-file://<fileId>/image.<ext>` 形式的稳定引用，以及既有的位置、尺寸和裁剪等布局字段，
不会保存对象正文、临时 Blob URL、API 域名或分享令牌。每个客户端的 URL 解析器在渲染时根据
当前文档和当前访问方式生成统一下载地址；图片下载不依赖其中的 Cookie／分享令牌，
成员访问和分享访问仍使用同一份 Yjs 数据。
Word 的剪贴板服务还需要单独注册 `onBeforePasteImage` 钩子，将 Ctrl/Command+V 获得的图片文件
接到同一个上传服务；否则 Univer Docs 会默认把粘贴图片转换成 Base64。
稳定引用在持久化模型中使用 `ImageSourceType.UUID`。图片进入 Univer 的加载服务，以及浮动图片、
单元格富文本图片和 Word 图片的协同回放边界时，会将稳定引用转换为当前文档的同源
`/api/v1/documents/.../files/...` 地址；编辑器中的地址写回 Yjs 前恢复为原来的
`weaveoffice-file://...` 和 `UUID` 类型。因此 API 地址、部署域名和分享令牌不会进入协同数据。
转换只检查已知图片字段，不递归扫描整个工作簿或文档；早期版本保存为 `URL` 类型的稳定引用也会
在边界自动兼容，不需要迁移 Yjs 数据或对象文件。

如果 `memory`/`leveldb` 轻量环境完全没有配置对象存储、文件路由返回 404，编辑器会回退到原有 Base64 存储方式，
避免可选依赖缺失时丢失插图能力；对象存储已经启用但暂时不可用时不会回退，以免用户误以为文件
已经可靠保存。XLSX 和 DOCX 导出均识别稳定引用，由 API 在服务端重新鉴权并从对象存储读取图片
字节后写入 OOXML；旧 Base64 图片继续走原有导出逻辑。XLSX 导出同时保留图片所在工作表、位置
和显示尺寸；当前 ExcelJS 导出链路不保留图片旋转角度，对这类图片会返回非阻断警告。

用户手动保存的表格或 Word 版本使用 `purpose=archive`，以完整 Yjs Update 作为不可变对象正文，
最大 100 MB；MySQL `document_versions` 只保存版本元数据和 fileId。版本列表不读取对象正文，只有
预览或切换指定版本时才按当前文档权限下载。删除版本时同步软删除版本和文件元数据并清理对象；
失败记录后续由 Worker 清理。详细切换流程见 `docs/document-versioning.md`。

系统自动压缩的当前文档快照同样使用对象存储，但不进入 `uploaded_files`：正文位于
`documents/{documentId}/collaboration-snapshots/{sequence}-{uuid}.yjs`，MySQL
`yjs_document_snapshots` 只记录对象键、字节数、SHA-256、ETag 和序号。读取时必须核对
正文大小与 SHA-256；快照对象与用户可见的 `archive` 手动版本相互独立。

## 6. 本地验证

创建私有 bucket 并配置 `.env` 后执行：

```bash
npm run db:migrate
npm run verify:database
npm run verify:object-storage
npm run verify:files
npm run verify:files:integration
npm run verify:document-images
npm run verify:document-images:integration
npm run verify:document-versions
```

对象存储验证会在 `verification/` 前缀上传一个临时文本对象，依次检查元数据和正文，最后删除该
对象；不会修改已有业务文件。数据库验证在事务中覆盖元数据的 `pending → ready → deleted`
生命周期，结束后回滚测试数据。文件集成测试会贯通 MySQL 元数据与 MinIO 正文，并在结束时删除
临时对象、回滚数据库记录。

## 7. 下一轮

下一轮接入普通附件和导出文件，并为新插入后又撤销、删除或文档永久删除产生的无引用文件建立
可重试清理任务。孤儿文件的周期性扫描、重试和最终清理放入阶段 F 的 Worker，每切换一条链路都
保留现有功能回归测试。
