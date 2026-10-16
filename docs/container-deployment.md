# WeaveOffice 镜像容器化部署

最后更新：2026-10-05

本文档描述当前单副本容器化基线。应用构建为四个独立镜像，MySQL 8 和 S3 兼容对象存储作为
外部基础设施使用，不在应用 Compose 中启动。

## 1. 部署拓扑

```text
Browser
  └── HTTP(S) / WS(S)
        └── weaveoffice-web:8080 (Nginx)
              ├── /                  静态 Vue 应用
              ├── /api/*             weaveoffice-api:3000
              └── /collaboration/*   weaveoffice-collaboration:1234

weaveoffice-api
  ├── MySQL 8
  ├── QingStor / S3
  ├── collaboration:1234（版本切换、导出保存确认快照）
  └── conversion:3001（独立 XLSX/DOCX 转换）

weaveoffice-conversion
  └── api:3000（短期签名图片回调，不直连 MySQL/S3）

weaveoffice-collaboration
  ├── MySQL 8（Yjs 增量）
  └── QingStor / S3（Yjs 自动快照）
```

本 Compose 基线的四个应用均为一个副本，不能直接通过 Compose `--scale` 扩协同服务。
K8s 已支持不依赖 Redis 的固定房间分片，默认两个协同实例；使用独立稳定 Service 和同一份哈希环，
扩缩容必须停机，详见[固定分片运维说明](collaboration-fixed-shards.md)。

对于测试服务器或小型单机环境，可以叠加 `compose.standalone.yaml`，形成 Web、API、
Collaboration、Conversion、MySQL、MinIO 各一个副本的完整栈。正式内网若已有 MySQL 和青云对象存储，继续只用
基础 `compose.yaml`，不要启动 standalone 数据服务。

## 2. 容器文件

- 根目录 `Dockerfile`：输出 `web`、`api`、`collaboration`、`conversion` 四个目标。
- `.dockerignore`：排除 Git、密钥、本地依赖、测试报告和构建结果。
- `deploy/container/nginx.conf`：静态资源、gzip、SPA、API 和 WebSocket 反向代理。
- `deploy/container/compose.yaml`：四个单副本服务、健康检查、安全限制和日志轮转。
- `deploy/container/compose.local.yaml`：复用宿主机 MySQL/MinIO 的本地验收覆盖配置。
- `deploy/container/compose.standalone.yaml`：单机完整栈，可选启动 MySQL 8.4 与 MinIO。
- `deploy/container/runtime-config.json`：浏览器可见且可独立挂载的运行时配置。
- `deploy/container/compose.env.example`：镜像地址、版本和宿主机监听端口。
- `deploy/container/weaveoffice.env.example`：服务端数据库、对象存储和协作配置模板。
- `deploy/kubernetes/config/conversion.env.example`：转换专用配置，复制为 `deploy/container/conversion.env`。
- `deploy/container/compose.internal-ca.yaml.example`：内网对象存储使用私有 CA 时的可选覆盖文件。

Web 镜像使用非 root Nginx 并监听 8080；其余服务使用 Node 的 `node` 用户。四个
服务均启用只读根文件系统、`no-new-privileges`、能力删除、临时 `/tmp` 和日志轮转。

## 3. 前置条件

- Docker Engine 及 Docker Compose V2。
- 已创建 MySQL 8 数据库和应用账号。
- 已创建私有 QingStor/S3 Bucket 和具有读写删除权限的 AccessKey/SecretKey。
- 容器网络能够解析并访问 MySQL 和 QingStor 的内网地址。
- 正式环境入口由负载均衡器、Ingress 或外层 Nginx 提供 HTTPS；只有 HTTP 的环境仅用于测试。

推荐先备份 MySQL 和现有对象存储。已有 MinIO 数据切换 QingStor 时，必须保持 Object Key 完整
复制；如果 Bucket 名变化，还要迁移 `uploaded_files.bucket` 元数据，不能直接切到空 Bucket。

## 4. 准备配置

进入容器部署目录：

```bash
cd deploy/container
cp compose.env.example .env
cp weaveoffice.env.example weaveoffice.env
cp ../kubernetes/config/conversion.env.example conversion.env
chmod 600 weaveoffice.env
chmod 600 conversion.env
```

`.env` 只控制 Compose 自身：

```dotenv
WEAVEOFFICE_IMAGE_PREFIX=registry.internal.example.com/office/weaveoffice
WEAVEOFFICE_IMAGE_TAG=2026.09.14-1
WEAVEOFFICE_BIND_ADDRESS=0.0.0.0
WEAVEOFFICE_HTTP_PORT=8080
WEAVEOFFICE_ENV_FILE=./weaveoffice.env
WEAVEOFFICE_CONVERSION_ENV_FILE=./conversion.env
```

`weaveoffice.env` 注入 API 和 Collaboration，至少修改以下内容：

```dotenv
NODE_ENV=production
SESSION_COOKIE_SECURE=true

COLLABORATION_INTERNAL_TOKEN=使用密码工具生成的长随机值
CONVERSION_INTERNAL_URL=http://conversion:3001
CONVERSION_INTERNAL_TOKEN=与conversion.env相同的长随机值
COLLABORATION_PERSISTENCE=mysql
COLLABORATION_COMPACT_AFTER_UPDATES=500
COLLABORATION_WEBSOCKET_COMPRESSION_ENABLED=true
COLLABORATION_WEBSOCKET_COMPRESSION_THRESHOLD_BYTES=1024

DATABASE_URL=mysql://weaveoffice:URL编码后的密码@mysql.internal:3306/weave_office
DATABASE_POOL_MAX=10

OBJECT_STORAGE_ENABLED=true
OBJECT_STORAGE_ENDPOINT=http://qingstor-s3.internal:9000
OBJECT_STORAGE_REGION=pek3a
OBJECT_STORAGE_BUCKET=weaveoffice
OBJECT_STORAGE_ACCESS_KEY=替换为AccessKey
OBJECT_STORAGE_SECRET_KEY=替换为SecretKey
OBJECT_STORAGE_FORCE_PATH_STYLE=true
```

注意：

- 容器中的 `localhost` 指容器自身，不能用于连接外部 MySQL 或 QingStor。
- MySQL 密码中的 `@`、`:`、`/`、`#`、`%` 等字符必须进行 URL 编码。
- QingStor Endpoint 是 IP 或不支持 Bucket 子域名时使用路径风格，即
  `OBJECT_STORAGE_FORCE_PATH_STYLE=true`。
- `SESSION_COOKIE_SECURE=true` 要求用户通过 HTTPS 访问；本机纯 HTTP 验收时暂时设为 `false`。
- API 与 Collaboration 必须使用相同的数据库、Bucket、对象存储密钥和内部令牌。
- 每个服务都会建立自己的 MySQL 连接池；当前两个服务各配置 10，最大连接预算约为 20。

`conversion.env` 只配置转换内部 token、API 回调地址和资源预算，不含 MySQL/S3 凭据。
`CONVERSION_API_INTERNAL_URL=http://api:3000`；转换 token 必须与 `weaveoffice.env` 一致。
默认执行并发 1、等待数 0、60 秒期限；Compose 为转换容器配置 2 CPU/2 Gi。
配置项、资源调节和导出保存确认见[独立转换服务](office-conversion-service.md)。

`runtime-config.json` 可以在不重新构建 Web 镜像的情况下修改：

```json
{
  "collaboration": {
    "roomIdleTimeoutMinutes": 3,
    "webSocketUrl": "/collaboration"
  }
}
```

相对地址 `/collaboration` 会根据当前网页自动使用 `ws://` 或 `wss://`。如 WebSocket 使用独立
域名，也可以填写完整的 `wss://collaboration.example.com/collaboration`。该文件会被浏览器读取，
禁止放置任何密码和密钥。

### 内网 HTTPS 私有 CA

如果 QingStor HTTPS 证书由内网 CA 签发，不要设置 `NODE_TLS_REJECT_UNAUTHORIZED=0`。复制可选
Compose 文件，指定宿主机 CA 文件：

```bash
cp compose.internal-ca.yaml.example compose.internal-ca.yaml
export WEAVEOFFICE_QINGSTOR_CA_FILE=/etc/pki/qingstor-ca.pem
```

后续 Compose 命令追加：

```bash
docker compose -f compose.yaml -f compose.internal-ca.yaml <command>
```

## 5. 本机构建四个镜像

### 5.1 复用宿主机 MySQL 和 MinIO

如果 MySQL 和 MinIO 直接运行在开发机上，容器不能使用 `.env` 中的 `127.0.0.1`。在
`deploy/container/.env` 中增加：

```dotenv
WEAVEOFFICE_ENV_FILE=../../.env
WEAVEOFFICE_LOCAL_DATABASE_URL=mysql://root:URL编码后的密码@host.docker.internal:3306/weave_office
WEAVEOFFICE_LOCAL_OBJECT_STORAGE_ENDPOINT=http://host.docker.internal:9000
```

本地验收命令都同时指定两个 Compose 文件：

```bash
docker compose -f compose.yaml -f compose.local.yaml <command>
```

该覆盖文件会使用 `host.docker.internal` 访问宿主机依赖，将服务设为开发环境，并为纯 HTTP 访问
关闭 Secure Cookie。它不应在正式环境使用。

### 5.2 构建镜像

在仓库根目录执行：

```bash
docker build --target web -t weaveoffice/web:local .
docker build --target api -t weaveoffice/api:local .
docker build --target collaboration -t weaveoffice/collaboration:local .
docker build --target conversion -t weaveoffice/conversion:local .
```

Dockerfile 在共享阶段执行前端与服务端类型检查。Web 运行镜像只包含 Nginx 和 `dist/web`；首版
API/Collaboration/Conversion 镜像继续使用项目当前已验证的 `tsx` 运行入口，因此包含工作区源码和依赖。
后续可以单独增加服务端 JS 打包与依赖裁剪，不影响本次部署接口。

在 Apple Silicon 等 ARM 机器为 x86_64 服务器构建时，应使用 Buildx 指定平台：

```bash
docker buildx build --platform linux/amd64 --target web \
  -t registry.internal.example.com/office/weaveoffice/web:2026.09.14-1 --push .
docker buildx build --platform linux/amd64 --target api \
  -t registry.internal.example.com/office/weaveoffice/api:2026.09.14-1 --push .
docker buildx build --platform linux/amd64 --target collaboration \
  -t registry.internal.example.com/office/weaveoffice/collaboration:2026.09.14-1 --push .
docker buildx build --platform linux/amd64 --target conversion \
  -t registry.internal.example.com/office/weaveoffice/conversion:2026.09.14-1 --push .
```

也可以在 `deploy/container` 中使用配置好的镜像名执行：

```bash
docker compose build
docker compose push
```

不要使用 `latest` 作为正式发布的唯一标签；使用版本号或 Git commit，并保持四个镜像标签一致。

### 5.3 单机完整栈

单机没有外部 MySQL/S3 时，在 `deploy/container/.env` 配置以下随机凭据：

```dotenv
WEAVEOFFICE_MYSQL_ROOT_PASSWORD=替换为长随机密码
WEAVEOFFICE_MYSQL_APP_PASSWORD=替换为只含字母数字的长随机密码
WEAVEOFFICE_MINIO_ROOT_USER=替换为AccessKey
WEAVEOFFICE_MINIO_ROOT_PASSWORD=替换为长随机SecretKey
```

`WEAVEOFFICE_MYSQL_APP_PASSWORD` 会进入 MySQL URL，因此推荐只使用字母和数字，避免遗漏 URL 编码。
启动与迁移命令叠加 standalone 文件：

```bash
docker compose -f compose.yaml -f compose.standalone.yaml up -d mysql minio storage-init
docker compose -f compose.yaml -f compose.standalone.yaml run --rm --no-deps api \
  node --import tsx scripts/migrate-database.ts
docker compose -f compose.yaml -f compose.standalone.yaml up -d --remove-orphans
```

MySQL 与 MinIO 数据分别位于 `weaveoffice_mysql_data`、`weaveoffice_object_data` 命名卷。二者默认不
发布宿主机端口，仅应用容器可访问。`storage-init` 是创建私有 `weaveoffice` Bucket 的一次性任务，
成功退出属于正常状态。

清空单机环境的全部 WeaveOffice 数据属于不可恢复操作：

```bash
docker compose -f compose.yaml -f compose.standalone.yaml down
docker volume rm weaveoffice_mysql_data weaveoffice_object_data
```

必须先确认卷名完全匹配，禁止使用通配符批量删除 Docker 卷。

## 6. 校验编排和外部依赖

先检查 Compose 渲染结果，确认环境文件存在且没有语法错误：

```bash
docker compose config --quiet
```

使用 API 镜像验证 MySQL：

```bash
docker compose run --rm --no-deps api \
  node --import tsx packages/database/src/check.ts
```

使用 API 镜像验证 QingStor 的 `HEAD Bucket → PUT → HEAD → GET → DELETE`：

```bash
docker compose run --rm --no-deps api \
  node --import tsx packages/object-storage/test/verify-object-storage.ts
```

验证程序只在 `verification/` 前缀创建临时对象，并会在结束时删除。正式环境仍建议先用测试 Bucket
执行完整验证，再切换生产 Bucket。

## 7. 执行数据库迁移

每次发布先运行一次迁移任务，不能让多个 API 副本同时执行：

```bash
docker compose run --rm --no-deps api \
  node --import tsx scripts/migrate-database.ts
```

迁移成功后才能启动新版本。数据库迁移不在 API 容器启动命令中自动执行，避免多个副本并发迁移。

## 8. 启动单副本服务

本地构建后启动：

```bash
docker compose up -d --remove-orphans
docker compose ps
```

使用镜像仓库时：

```bash
docker compose pull
docker compose run --rm --no-deps api \
  node --import tsx scripts/migrate-database.ts
docker compose up -d --no-build --remove-orphans
```

查看日志：

```bash
docker compose logs -f --tail=200 web api collaboration
docker compose logs -f --tail=200 conversion
```

默认入口为：

```text
http://服务器地址:8080
```

正式环境由外层 HTTPS 入口代理到这个地址。若外层代理与容器在同一台机器，建议将 `.env` 中的
`WEAVEOFFICE_BIND_ADDRESS` 改为 `127.0.0.1`，避免 8080 直接暴露到内网或公网。

## 9. 健康检查与验收

Web 网关：

```bash
curl --fail http://127.0.0.1:8080/healthz
curl --fail http://127.0.0.1:8080/api/v1/status
```

API、Collaboration 和 Conversion 未发布宿主机端口，可以从容器网络内部检查：

```bash
docker compose exec api \
  node -e "fetch('http://127.0.0.1:3000/ready').then(async r => { console.log(r.status, await r.text()) })"
docker compose exec collaboration \
  node -e "fetch('http://127.0.0.1:1234/ready').then(async r => { console.log(r.status, await r.text()) })"
docker compose exec conversion \
  node -e "fetch('http://127.0.0.1:3001/ready').then(async r => { console.log(r.status, await r.text()) })"
```

上线至少验证：

1. 注册、登录和刷新后会话保持正常。
2. 新建表格与 Word，刷新后内容仍然存在。
3. 两个浏览器进入同一文档，双向编辑和在线人数正常。
4. 插入图片、刷新、移动缩放和 XLSX/DOCX 导出正常。
5. XLSX/DOCX 导入及原始文件对象写入正常。
6. 保存、预览、切换和删除文档版本正常。
7. 停止并重新启动 Collaboration 后，文档能从 QingStor 快照和 MySQL 增量恢复。
8. 浏览器 WebSocket 握手地址为当前站点的 `/collaboration/...`，HTTPS 下使用 WSS。

## 10. 配置变更

修改服务端 `weaveoffice.env` 后重建容器，不需要重建镜像：

```bash
docker compose up -d --force-recreate api collaboration
```

修改 `conversion.env` 后重新创建 Conversion；转换 token 改动需要同时更新 API。

修改 `runtime-config.json` 后文件会立即通过只读挂载更新，用户刷新浏览器即可生效。修改
`nginx.conf` 或应用代码则需要重新构建对应镜像。

## 11. 停止、升级和回滚

停止服务：

```bash
docker compose down --timeout 60
```

Collaboration 的停止宽限期为 60 秒，用于房间更新持久化和最终快照压缩。不要使用
`docker kill` 作为正常发布方式。

升级步骤：

1. 备份 MySQL 和 QingStor。
2. 拉取四个相同版本标签的镜像。
3. 有 Schema 变化才运行 Migration；增加转换服务不需要新 DDL。
4. `docker compose up -d --no-build --remove-orphans`。
5. 检查健康状态、日志和核心业务验收项。

应用回滚只需将 `WEAVEOFFICE_IMAGE_TAG` 改回上一个版本并重新执行 `up -d`。数据库迁移不保证自动
向下兼容，因此包含 Schema 变更的版本必须在发布前准备单独的数据库回滚方案。

## 12. 当前边界

- 四个服务初始各一个副本；转换可独立扩容，每副本预算独立，不提供全局任务调度。
- Compose 的 Collaboration 保持单实例；K8s 可按固定分片说明停机扩容，不支持动态 HPA 或跨实例房间广播。
- Compose 不负责 MySQL、QingStor、TLS 证书、备份和监控基础设施。
- 服务端首版镜像沿用工作区 `tsx` 运行方式；生产依赖进一步裁剪作为后续优化。
- 普通附件 UI、导出文件归档和孤儿对象定时清理仍按路线图后续实现。
