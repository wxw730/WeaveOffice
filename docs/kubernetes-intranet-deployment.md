# WeaveOffice 内网 Kubernetes 离线部署

本文档适用于以下环境：

- Kubernetes 统一部署平台；
- 部署 Web、API、Collaboration、Conversion 四个 WeaveOffice 镜像；
- MySQL 8 和青云 QingStor S3 已由内网平台提供；
- 构建机不能直接向内网拉取镜像，需要离线复制镜像包，或导入内网镜像仓库；
- 内网部署人员只接收镜像、配置文件和 SQL，不需要项目源代码；
- Collaboration 默认固定两个副本，同一文档的全部连接固定到一个实例；扩缩容允许停机。

部署文件：

```text
deploy/kubernetes/
├── weaveoffice-web.yaml
├── weaveoffice-api.yaml
├── weaveoffice-collaboration.yaml
├── weaveoffice-collaboration-shards.yaml
├── weaveoffice-conversion.yaml
├── config/
│   ├── server.env.example
│   ├── conversion.env.example
│   ├── collaboration-shards.json
│   ├── collaboration-upstreams.conf
│   └── runtime-config.json
└── mysql/
    └── weaveoffice-schema-v0008.sql
```

真正复制到内网的交付物只有四个镜像、`server.env`、`conversion.env`、`nginx.conf`、
`runtime-config.json`、分片 JSON/生成的 upstream 和 MySQL DDL；YAML 作为可视化平台配置参考，不要求导入源码。
本次增加独立转换服务不改变数据库 Schema，已建库无需重新执行 DDL。
详细预算与保存确认见[独立转换服务](office-conversion-service.md)。

## 1. 部署边界

Kubernetes 内只运行：

```text
用户
  ↓ HTTP / WS
内网 Ingress / 网关
  ↓
web:8080（Nginx + Vue 静态资源）
  ├─ /api/*           → api:3000
  └─ /collaboration/* → 按 roomKey 哈希 → collaboration-0:1234 / collaboration-1:1234

api → collaboration-router:8081（Web Nginx 的内部路由端口，同一个哈希环）

api、collaboration
  ├─ MySQL 8（内网托管服务）
  └─ QingStor S3（内网对象存储）

api → conversion:3001（转换）
conversion → api:3000（短期签名图片回调，不直连 MySQL/S3）
```

Web 镜像内的 Nginx 已经处理 REST 和 WebSocket 反向代理。因此内网 Ingress 只需把整个站点转发到
`weaveoffice` 命名空间的 `web:8080`，不需要分别暴露 API 和 Collaboration Service。

MySQL 和 QingStor 不需要 Kubernetes PVC；Pod 重建不会丢失业务数据。Yjs 增量保存在 MySQL，完整
自动快照、手动版本、导入原文件和编辑器图片保存在 QingStor。

## 2. 前置检查

部署前向内网平台确认：

1. Kubernetes 节点架构，例如 `linux/amd64` 或 `linux/arm64`；离线镜像必须与节点架构一致。
2. Pod 可以解析并访问 MySQL 地址和 QingStor S3 Endpoint。
3. 已创建一个空 MySQL 8 数据库，字符集为 `utf8mb4`，排序规则支持
   `utf8mb4_0900_ai_ci`。
4. 已创建私有 QingStor Bucket；Access Key 对该 Bucket 至少具有 Bucket 检查以及对象读取、写入、
   删除权限。
5. 内网网关支持 WebSocket Upgrade，单连接空闲时间不低于 3600 秒，上传限制不低于 110 MiB。
6. 当前内网入口只有 HTTP，因此 `SESSION_COOKIE_SECURE=false`；浏览器会通过同源 `ws://` 建立协作
   连接。后续接入 HTTPS 时必须同步改为 `true`。

当前使用无 Redis 的固定分片：StatefulSet 默认两个副本、`OnDelete` 更新，每个 Pod 对应独立稳定 Service。
不能只增加副本数、使用普通多副本负载均衡 Service 或开启失败转发；扩缩容必须先停掉全部旧协同 Pod，
同步更新 JSON、Nginx、专属 Service 和副本数，再重启 API/Web。
首次从旧 Deployment 切换也必须先停止旧控制器，避免两套服务并存。
详见[固定分片部署与 2→3 运维说明](collaboration-fixed-shards.md)。Web 和 API 可独立增加副本，但每个
Web 的 Nginx 与每个 API 必须使用同一份分片配置。

## 3. 构建四个离线镜像

在项目根目录执行。以下以 Kubernetes 节点为 `linux/amd64`、版本为 `0.1.0` 为例：

```bash
docker buildx build --platform linux/amd64 --target web \
  --tag weaveoffice/web:0.1.0 --load .

docker buildx build --platform linux/amd64 --target api \
  --tag weaveoffice/api:0.1.0 --load .

docker buildx build --platform linux/amd64 --target collaboration \
  --tag weaveoffice/collaboration:0.1.0 --load .
docker buildx build --platform linux/amd64 --target conversion \
  --tag weaveoffice/conversion:0.1.0 --load .
```

构建过程会执行前端和服务端 TypeScript 检查。分别导出四个镜像：

```bash
docker save --output weaveoffice-web-0.1.0.tar \
  weaveoffice/web:0.1.0
docker save --output weaveoffice-api-0.1.0.tar \
  weaveoffice/api:0.1.0
docker save --output weaveoffice-collaboration-0.1.0.tar \
  weaveoffice/collaboration:0.1.0
docker save --output weaveoffice-conversion-0.1.0.tar \
  weaveoffice/conversion:0.1.0
```

有内网镜像仓库时，推荐导入后重新标记并推送到内网仓库，再把四份 YAML 中的 `image` 改成实际
仓库地址。没有仓库时，必须把镜像导入每一个可能调度 WeaveOffice Pod 的节点：

```bash
# Docker runtime
docker load --input weaveoffice-web-0.1.0.tar
docker load --input weaveoffice-api-0.1.0.tar
docker load --input weaveoffice-collaboration-0.1.0.tar
docker load --input weaveoffice-conversion-0.1.0.tar

# containerd runtime
ctr --namespace k8s.io images import weaveoffice-web-0.1.0.tar
ctr --namespace k8s.io images import weaveoffice-api-0.1.0.tar
ctr --namespace k8s.io images import weaveoffice-collaboration-0.1.0.tar
ctr --namespace k8s.io images import weaveoffice-conversion-0.1.0.tar
```

清单默认使用 `imagePullPolicy: IfNotPresent`，适用于内网仓库或节点预加载。四个镜像必须使用同一个
版本号，避免前后端协议版本不一致。

## 4. 初始化 MySQL

### 4.1 推荐方式：DBA 执行完整 DDL

完整最终态 DDL 位于：

```text
deploy/kubernetes/mysql/weaveoffice-schema-v0008.sql
```

它包含当前所有业务表、主键/唯一约束、索引（不含外键）以及 `database_migrations` 的 0001～0008 校验记录；其中
`yjs_document_snapshots` 只保存 QingStor 对象键和完整性元数据，不包含快照二进制正文，也没有
已经移除的 `state_vector` 字段。

该文件只用于全新空库，并且不会创建或切换数据库。数据库应由内网平台/DBA 预先建立：

```sql
CREATE DATABASE weave_office
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_0900_ai_ci;
```

执行 DDL 时必须在命令中显式指定内网分配的数据库名：

```bash
mysql --host=mysql.internal.example --port=3306 --user=dba --password \
  --default-character-set=utf8mb4 \
  weave_office \
  < deploy/kubernetes/mysql/weaveoffice-schema-v0008.sql
```

运行期账号至少需要该数据库的 `SELECT`、`INSERT`、`UPDATE`、`DELETE` 权限。若使用应用自带迁移
Job，迁移账号还需要 `CREATE`、`ALTER`、`DROP`、`INDEX`、`REFERENCES` 权限。建议由 DBA 按内网
规范创建账号，不要把数据库管理员账号写入应用配置。

以下 DCL 只是权限范围示例，主机范围和密码必须按内网规范替换：

```sql
CREATE USER 'weaveoffice'@'10.20.%'
  IDENTIFIED BY '由密码系统生成的强密码';

GRANT SELECT, INSERT, UPDATE, DELETE
  ON weave_office.*
  TO 'weaveoffice'@'10.20.%';
```

如果同一账号还要执行迁移 Job，再额外授予：

```sql
GRANT CREATE, ALTER, DROP, INDEX, REFERENCES
  ON weave_office.*
  TO 'weaveoffice'@'10.20.%';
```

### 4.2 可选方式：应用迁移 Job

`weaveoffice-api.yaml` 内包含一次性 Job：

```text
weaveoffice-database-migrate-v0008
```

它会按顺序执行 `packages/database/migrations/mysql/0001`～`0008`，使用 MySQL advisory lock 防止
并发迁移，并检查已执行 SQL 的 SHA-256。使用此方式前必须先创建空数据库和 QingStor Bucket，且
`DATABASE_URL` 中的账号必须具有迁移权限。

若内网平台不允许外键，不要从历史迁移逐步建库（0001～0003 中仍保留原外键定义）；请使用
4.1 的 v0008 最终态 SQL，直接建立无外键结构。历史迁移文件不改写，以保持校验记录稳定。

如果 DBA 已执行完整 DDL，Job 会发现 0001～0008 已登记并正常空跑。未来新增 0009 时，需要把
Job 名称同步改为 `weaveoffice-database-migrate-v0009`，并使用新版本 API 镜像；Kubernetes Job 的
Pod 模板不可原地修改。

## 5. 准备外置配置

在内网可视化平台创建一个普通 ConfigMap，名称建议为 `weaveoffice-config`，向其中上传五个文件：

| ConfigMap Key | 交付文件来源 | 绑定的容器与路径 |
| --- | --- | --- |
| `server.env` | 填好真实测试值的 `deploy/kubernetes/config/server.env.example` | API、Collaboration：`/etc/weaveoffice/server.env` |
| `nginx.conf` | `deploy/container/nginx.conf` | Web：`/etc/nginx/nginx.conf` |
| `collaboration-shards.json` | `deploy/kubernetes/config/collaboration-shards.json` | API、Collaboration：`/etc/weaveoffice/collaboration-shards.json` |
| `collaboration-upstreams.conf` | `deploy/kubernetes/config/collaboration-upstreams.conf` | Web：`/etc/nginx/collaboration-upstreams.conf` |
| `runtime-config.json` | `deploy/kubernetes/config/runtime-config.json` | Web：`/usr/share/nginx/html/runtime-config.json` |

另建 ConfigMap `weaveoffice-conversion`，Key `conversion.env`，内容取自
`deploy/kubernetes/config/conversion.env.example`，只读绑定 Conversion 的
`/etc/weaveoffice/conversion.env`。不把 `server.env` 挂到转换服务，不配置数据库/S3 凭据。

上传前可以把 `server.env.example` 重命名为 `server.env`，也可以在可视化平台中直接把它保存为
`server.env` 这个 Key。测试环境不使用 Secret，MySQL 密码和 QingStor Access Key 也直接放入这个
ConfigMap 文件。

只绑定上表中的单个文件，不要把 ConfigMap 整体覆盖 `/etc/nginx` 或
`/usr/share/nginx/html`，否则会遮住镜像自带的 `mime.types` 或前端静态文件。

### 5.1 `server.env` 必填项

必须修改：

- `COLLABORATION_INTERNAL_TOKEN`：至少 32 位随机值；API 与 Collaboration 必须一致。
- `COLLABORATION_INTERNAL_URL=http://collaboration-router:8081`：使用内部路由 Service，不直连某个分片。
- `COLLABORATION_SHARDS_FILE=/etc/weaveoffice/collaboration-shards.json`：API 与协同挂载同一份清单。
  `COLLABORATION_INSTANCE_ID` 由 StatefulSet 自动注入，不在共用文件里写死。
- `CONVERSION_INTERNAL_URL=http://conversion:3001`：改为实际内部 Service 名。
- `CONVERSION_INTERNAL_TOKEN`：API 和 `conversion.env` 必须一致；生产替换占位符。
- `DATABASE_URL`：内网 MySQL URL。用户名或密码中的 `@`、`:`、`/`、`#`、`%` 等保留字符必须
  URL 编码，不能使用 `localhost`。
- `OBJECT_STORAGE_ENDPOINT`：Pod 可以访问的 QingStor S3 Endpoint。当前内网没有 HTTPS 时使用
  `http://`；不能包含 Access Key、查询参数或 Bucket 路径。
- `OBJECT_STORAGE_REGION`：实际 Zone，例如 `pek3a`。
- `OBJECT_STORAGE_BUCKET`、`OBJECT_STORAGE_ACCESS_KEY`、`OBJECT_STORAGE_SECRET_KEY`。
- `OBJECT_STORAGE_FORCE_PATH_STYLE`：内网 Endpoint 使用路径式 Bucket 时为 `true`；平台明确要求
  Bucket 子域名时才改为 `false`。

API 和 Collaboration 镜像的默认启动命令会自动尝试读取 `/etc/weaveoffice/server.env`，所以可视化
平台不需要改写 Entrypoint 或启动参数。文件没有挂载时，镜像仍兼容原来的环境变量注入方式。

Conversion 的 Dockerfile 同样自带启动命令并读取 `/etc/weaveoffice/conversion.env`；文件中
`CONVERSION_API_INTERNAL_URL=http://api:3000` 改为实际 API Service 名。默认 1 个并行转换、
无排队、60 秒期限、子进程 heap 768 MiB；参考 Pod requests 1 CPU/512 Mi、limits 2 CPU/2 Gi。
只开放 API→Conversion:3001、Conversion→API:3000 内部网络，不新增浏览器入口或 PVC。

### 5.2 Web 配置

`webSocketUrl` 默认使用同源 `/collaboration`，无需写死域名；`roomIdleTimeoutMinutes` 是前端无操作
自动离房时间。`nginx.conf` 控制 API/WebSocket 上游、gzip、上传大小、代理超时和缓存。两个文件
分别只读挂载到 `/usr/share/nginx/html/runtime-config.json` 和 `/etc/nginx/nginx.conf`；只挂载单个
Nginx 主配置文件，不覆盖镜像自带的 `/etc/nginx/mime.types`。

另把生成的 `collaboration-upstreams.conf` 单文件挂载至 `/etc/nginx/collaboration-upstreams.conf`。
该文件按固定 Service 列出两个实例；ConfigMap/Service/副本数必须通过生成脚本同步维护。

## 6. 修改镜像地址

分别修改以下四份文件：

```text
deploy/kubernetes/weaveoffice-web.yaml           weaveoffice/web:0.1.0
deploy/kubernetes/weaveoffice-api.yaml           weaveoffice/api:0.1.0（Job 和 Deployment 两处）
deploy/kubernetes/weaveoffice-collaboration.yaml weaveoffice/collaboration:0.1.0
deploy/kubernetes/weaveoffice-conversion.yaml    weaveoffice/conversion:0.1.0
```

如果镜像仓库需要认证，按内网规范创建 `imagePullSecret` 并加入四个 Pod 的
`spec.imagePullSecrets`。不要把仓库密码直接写在 YAML 中。

## 7. 部署顺序

先创建配置。如果使用应用迁移方式，部署完整 API 清单并等待迁移：

```bash
kubectl apply --filename=deploy/kubernetes/weaveoffice-api.yaml

kubectl --namespace weaveoffice wait \
  --for=condition=complete \
  --timeout=300s \
  job/weaveoffice-database-migrate-v0008

kubectl --namespace weaveoffice logs \
  job/weaveoffice-database-migrate-v0008
```

如果 DBA 已执行完整 DDL，并且运行期账号只有 DML 权限，则跳过 YAML 中的迁移 Job，只应用带
`component=api` 标签的 API Deployment 和 Service：

```bash
kubectl apply \
  --filename=deploy/kubernetes/weaveoffice-api.yaml \
  --selector=app.kubernetes.io/component=api
```

只有应用迁移成功或 DBA 确认 DDL 完成后，才启动其余服务：

```bash
kubectl apply --filename=deploy/kubernetes/weaveoffice-collaboration.yaml
kubectl apply --filename=deploy/kubernetes/weaveoffice-collaboration-shards.yaml
kubectl apply --filename=deploy/kubernetes/weaveoffice-conversion.yaml
kubectl apply --filename=deploy/kubernetes/weaveoffice-web.yaml

kubectl --namespace weaveoffice rollout status deployment/api
kubectl --namespace weaveoffice rollout status statefulset/collaboration
kubectl --namespace weaveoffice rollout status deployment/conversion
kubectl --namespace weaveoffice rollout status deployment/web
```

查看状态：

```bash
kubectl --namespace weaveoffice get pods,services,jobs
```

## 8. 接入内网 Ingress

把内网 HTTP 域名或入口地址的全部路径转发到：

```text
Service: web
Namespace: weaveoffice
Port: 8080
```

网关必须保留以下请求头和能力：

- `Host`、`X-Forwarded-For`、`X-Forwarded-Proto`；
- WebSocket `Upgrade` 和 `Connection`；
- `/collaboration/` 连接读写超时至少 3600 秒；
- 请求体限制至少 110 MiB。

Web 容器内 Nginx 会继续将 `/api/` 转发到 `api:3000`，将 `/collaboration/` 按 `roomKey` 固定转发到
对应协同实例。内部路由 `collaboration-router:8081` 不暴露给浏览器；Ingress 只转发 Web 的 8080。

没有 Ingress 时可以临时检查：

```bash
kubectl --namespace weaveoffice port-forward service/web 8080:8080
curl http://127.0.0.1:8080/healthz
curl http://127.0.0.1:8080/api/v1/status
```

## 9. 部署后验证

检查 API 依赖：

```bash
kubectl --namespace weaveoffice exec deployment/api -- \
  node --env-file=/etc/weaveoffice/server.env \
  --import tsx packages/database/src/check.ts

kubectl --namespace weaveoffice exec deployment/api -- \
  node --env-file=/etc/weaveoffice/server.env \
  --import tsx packages/object-storage/test/verify-object-storage.ts
```

对象存储验证会在 `verification/` 前缀创建临时对象，完成后自动删除。继续检查：

1. 注册用户并创建空白表格；
2. 两个浏览器同时打开并互相编辑；
3. 插入图片，刷新后确认图片仍能加载；
4. 保存手动版本并打开版本预览；
5. 删除所有浏览器连接并重启 Collaboration Pod，再次打开确认文档恢复；
6. 检查 QingStor 中存在图片、版本或自动快照对象，MySQL 中只存在对象键和 Yjs 增量。
7. 分别导入 XLSX/DOCX；双浏览器连续编辑后立即导出，检查最新内容、空白样式和图片保留。
8. Conversion 不可用或满额时导入导出明确报错，普通编辑/协作仍可用；MySQL 保存失败时拒绝导出。

## 10. 配置变更与发布

在可视化平台修改 `weaveoffice-config` 后，重启绑定了对应文件的服务：

- 修改 `server.env`：重启 API 和 Collaboration；
- 修改 `nginx.conf` 或 `runtime-config.json`：重启 Web。
- 修改分片 JSON/upstream、实例数或分片地址：走完整停机流程，不能分别滚动修改；参见固定分片说明。
- 修改 `conversion.env`：重启 Conversion；改转换 token 时同时更新并重启 API。

服务端配置在进程启动时读取，不热加载；Web 运行时配置在浏览器重新加载页面时读取。

新版本发布顺序为：备份 MySQL 和 QingStor → 导入四个同版本镜像 → 有 Schema 变化才运行迁移 →
按固定分片维护流程停止旧连接/协同 Pod → 更新配置并启动 Conversion/API/Collaboration → 发布 Web → 双客户端回归。首次引入保存确认协议需协调更新
Web/API/Collaboration，不能混用旧服务。本次不需要 DDL 变更。数据库迁移只向前执行，回滚前必须
确认旧代码兼容新 Schema。

## 11. 数据备份责任

完整恢复必须同时具备：

- MySQL 一致性备份；
- QingStor Bucket 对应时间点的数据；
- 当前四个镜像的版本号；
- `server.env`、`conversion.env` 中非临时配置的安全备份。

只备份 MySQL 会缺少自动快照、文档版本、图片和原始导入文件；只备份 QingStor 会缺少用户、权限、
文档元数据和快照后的 Yjs 增量。两者应由内网备份系统按相同恢复点管理。
