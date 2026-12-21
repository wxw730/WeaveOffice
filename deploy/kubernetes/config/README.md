# 内网 ConfigMap 配置中文说明

`server.env.example`、`conversion.env.example` 和 `../../container/nginx.conf` 已逐项添加中文注释。
保持原配置项名称，只替换值；env/Nginx 注释使用独立的 `#` 行，不要把说明文字混入配置值。

## GDT 登录密钥

使用 GDT 登录时，在每个环境的命名空间创建 Secret `weaveoffice-gdt`，键名为
`GDT_SECRET_KEY_BASE64`。平台的明文输入框填写宿主提供的 Base64 字符串，解码后应为 16 字节。
`weaveoffice-api.yaml` 已给 API 容器添加可选的 Secret 引用。已有工作负载需同步添加环境变量引用。
更换密钥后滚动重启 API，具体步骤见 [GDT 登录说明](../../../docs/gdt-token-decryption.md)。

## 文件与挂载

| 来源 | ConfigMap Key | 绑定服务 | 容器内挂载路径 |
| --- | --- | --- | --- |
| `server.env.example` | `server.env` | API、Collaboration | `/etc/weaveoffice/server.env` |
| `conversion.env.example` | `conversion.env` | Conversion | `/etc/weaveoffice/conversion.env` |
| `../../container/nginx.conf` | `nginx.conf` | Web | `/etc/nginx/nginx.conf` |
| `collaboration-shards.json` | `collaboration-shards.json` | API、Collaboration | `/etc/weaveoffice/collaboration-shards.json` |
| `collaboration-upstreams.conf` | `collaboration-upstreams.conf` | Web | `/etc/nginx/collaboration-upstreams.conf` |
| `runtime-config.json` | `runtime-config.json` | Web | `/usr/share/nginx/html/runtime-config.json` |

转换参考 YAML 使用 ConfigMap `weaveoffice-conversion`，其余参考 YAML 使用 `weaveoffice-config`。
可视化平台可以分成多个 ConfigMap，确保绑定服务、文件 Key 与容器路径对应即可。
不要把整个 ConfigMap 覆盖静态资源目录或 `/etc/nginx`。本说明文件供部署人员阅读，**不用挂载**。

## 与之前内网单实例部署的差异

仍复用 Web 镜像内的 Nginx，不额外部署一套 Nginx，也不增加第五种业务服务。
原 `weaveoffice-config` 的三个 Key 更新为五个；独立的 `weaveoffice-conversion` 不变。

| ConfigMap Key | 本次操作 |
| --- | --- |
| `server.env` | 保留内网实际数据库、对象存储、内部令牌及其他参数；修改协同内部地址，新增分片文件路径，见下方两行。不要用 example 中的占位值覆盖原凭据。 |
| `nginx.conf` | 使用 `deploy/container/nginx.conf` 更新原 Key：增加同一哈希环的 WebSocket/内部请求路由，内部端口为 8081。 |
| `runtime-config.json` | 内容无需修改，继续保留同源 `/collaboration`。 |
| `collaboration-shards.json` | 新增，取本目录同名文件；API 与全部协同实例挂载同一份。 |
| `collaboration-upstreams.conf` | 新增，取本目录同名文件；只挂到 Web 的 `/etc/nginx/collaboration-upstreams.conf`。 |

合并到原 `server.env` 的配置：

```dotenv
COLLABORATION_INTERNAL_URL=http://collaboration-router:8081
COLLABORATION_SHARDS_FILE=/etc/weaveoffice/collaboration-shards.json
```

**不要把 `deploy/container/collaboration-upstreams.conf` 上传到内网双实例配置中：那个文件用于
单实例 Compose；K8s 必须使用 `deploy/kubernetes/config/collaboration-upstreams.conf`。**

更新 ConfigMap 之外，还需要同步以下部署设置：

| 之前 | 现在 |
| --- | --- |
| 协同 Deployment 单副本 | 协同 StatefulSet，默认两个固定身份 Pod，`OnDelete` 更新策略 |
| 普通 `collaboration:1234` Service | `collaboration-0:1234`、`collaboration-1:1234` 各自只选一个 Pod；另有 StatefulSet 使用的 headless Service |
| API 内部请求直连协同 Service | 文档级请求经 `collaboration-router:8081`，与浏览器 WebSocket 使用相同哈希环；会话撤销直接通知所有实例 |
| Web 只挂载主配置和运行时配置 | 新增 upstream 挂载；API/协同新增分片 JSON 挂载，协同 Pod 名通过 Downward API 注入 |

外部访问地址、域名/端口、Ingress 指向 `web:8080` 的方式保持不变；8081 不暴露给浏览器。
MySQL 表结构、Bucket、图片访问方式不变，不需要清库或迁移数据。
本次需要更新 Web、API、Collaboration 三个镜像；Conversion 镜像和 `conversion.env` 无需因分片改造更新。

首次切换须停流量、确认持久化健康、停止旧协同 Deployment 并等待旧 Pod 全部退出，再更新配置、
创建新 Service 和 StatefulSet，启动 API/Web 后验收。不能只更新 ConfigMap 或只把旧 Deployment 改成两个副本。
已有 StatefulSet 后，改镜像或扩缩容也遵循停机流程；`OnDelete` 不会因 `apply` 自动替换旧 Pod。
完整步骤见[固定分片运维说明](../../../docs/collaboration-fixed-shards.md)。

## 固定多实例配置

K8s 默认两个协同实例，`collaboration-shards.json` 是 API、协同服务的共同分片表。
`collaboration-upstreams.conf` 根据该表生成，Nginx 使用相同规则路由 WebSocket 和内部控制请求。
两者不含用户密码/存储密钥，但必须同版本交付；不能只修改其中一个。

在项目根目录执行 `npm run configure:collaboration-shards -- --replicas 2` 生成默认配置；
改为 3 个时使用 `--replicas 3`，并在完整停机期间应用 ConfigMap、专属 Service 与 StatefulSet 清单。
`npm run configure:collaboration-shards -- --check` 可离线检查配置同步。
实例 ID 由 Pod 名注入，不能在共用 env 中固定成一个值。

API 内部地址为 `http://collaboration-router:8081`；公开 Web Service 仅暴露 8080。
8081 只供集群内 API 使用。不要把 upstream 改为负载均衡到全部协同副本的普通 Service，
不要启用失败转发，也不要只改副本数或配置 HPA。
具体首次切换、2→3 和故障行为见[固定分片运维说明](../../../docs/collaboration-fixed-shards.md)。

## runtime-config.json 字段说明

文件通过浏览器标准 JSON 解析器读取，**不能直接添加 `//`、`#`、`/* */` 注释或尾随逗号**。
因此在此处提供中文字段说明，原 JSON 文件保持可直接部署的合法格式，不添加额外字段。

| 字段 | 示例值 | 含义与填写规则 |
| --- | --- | --- |
| `collaboration` | JSON 对象 | 协作连接与详情页无操作离房设置的分组，不是启用/关闭协作的开关。 |
| `collaboration.roomIdleTimeoutMinutes` | `3` | 详情页无操作自动离房的分钟数，必须填写大于 0 的 JSON 数字，可为小数。`0`、负数、字符串或缺失值会回退默认 3 分钟，不能用 `0` 表示关闭。 |
| `collaboration.webSocketUrl` | `"/collaboration"` | 浏览器访问的 WebSocket 基础地址。保留同源路径时自动使用当前页面主机和端口：HTTP 页面走 `ws://`，HTTPS 页面走 `wss://`。原生协作客户端会附加具体房间路径。 |

可直接部署的示例：

```json
{
  "collaboration": {
    "roomIdleTimeoutMinutes": 3,
    "webSocketUrl": "/collaboration"
  }
}
```

填写注意事项：

- 内网只有 HTTP 时无需改为 HTTPS，通常保持 `"/collaboration"` 即可，由 Web 的 Nginx 转发。
- 浏览器不能直接解析 K8s 内部 Service 名，所以不要填 `"ws://collaboration:1234/collaboration"`。
- 如确需独立协作入口，可填浏览器能够访问的完整 `ws://主机:端口/collaboration` 或 `wss://...`。
  不能填 `http://`/`https://`，也不要附加房间 ID、账号密码、查询参数或片段。
- 相对路径以单个 `/` 开头，不能填 `//主机/...`；非法地址会回退同源默认值。
- 该文件公开给浏览器读取，不放数据库密码、内部令牌或对象存储凭据。
- 无操作离房是前端会话行为，不等同于 Nginx WebSocket 超时或转换服务超时；持久化异常暂停
  房间时，沿用已有的暂停自动离房规则。

## 修改后如何生效

- `server.env`：更新 ConfigMap 后重启 API、Collaboration。
- `conversion.env`：更新 ConfigMap 后重启 Conversion；变更转换内部令牌时同时更新 API 并重启。
- `nginx.conf`：更新 ConfigMap 后重启 Web，或按平台支持的流程更新挂载并重新加载 Nginx。
- 分片 JSON、upstream：必须完整停机后同步更新，并重启 API、全部协同实例和 Web，不能单独热切环。
- `runtime-config.json`：确保 Web 挂载已更新后刷新浏览器。K8s `subPath` 文件挂载不会自动更新，
  使用参考 YAML 的 `subPath` 挂载时先重建/重启 Web Pod，再刷新页面。
- 服务端同名环境变量优先于 env 文件；排查配置未生效时检查平台是否还单独注入了旧值。

在已经运行支持固定分片的新代码版本后，仅调整这些配置不需要重建镜像；首次引入本次改造仍须更新
Web、API、Collaboration 镜像与部署清单。配置默认值与 AUD-09 预算详见
[独立转换服务](../../../docs/office-conversion-service.md)。

## 宿主登录配置补充（2026-10-20）

`server.env.example` 增加默认关闭的 `AUTH_MODE` 和宿主会话有效期、过期清理配置，说明见
[`docs/host-login.md`](../../../docs/host-login.md)。该接口信任前端传入的身份，不验证宿主凭证；
只有明确接受冒用风险的宿主场景才能启用。原普通部署保持 `AUTH_MODE=local`。

此次本地用户表为 `sys_user`，字段为 `user_name`（ID）、`real_name`（姓名）、`status`（1 正常）。
已有库依次执行字段迁移 0009、表名迁移 0010，全新空库使用 `deploy/kubernetes/mysql/weaveoffice-schema-v0010.sql`。
先停止 API/Collaboration，执行迁移并更新两个镜像再启动；不清库，不对宿主原表套用本地迁移。
宿主登录后续增加了登录页手动测试按钮，使用该按钮还需更新 Web；Conversion 无需更新。
修改 ConfigMap 后 API 必须重启才读取新认证模式，Web 从 API 读取开关，不需要另配前端环境变量。
