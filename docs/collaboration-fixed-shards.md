# 协同服务固定多实例部署（默认 2 个）

## 适用范围

本方案让不同文档分布到不同 Collaboration 实例，同一文档的全部连接仍在一个实例中。
表格、Word 共用这套路由。仍是 Web、API、Collaboration、Conversion 四种服务，不引入 Redis、
跨实例 Y.Doc/Awareness 广播、数据库表变更或第五个业务服务。

**扩缩容、变更分片地址和首次切换必须停机。不支持 HPA，也不能只改 `replicas`。**
多个实例提高的是多个房间的总承载量，不能拆分一个热门房间的 CPU/内存负载；哈希不保证实时人数均分。
本地普通启动和现有单副本 Compose 不配置分片变量，保留原单实例方式。

## 请求链路

```text
浏览器 WebSocket ── Web:8080 /collaboration/?roomKey=… ─┐
API 导出确认/恢复/文档权限通知                         ├─ Nginx 同一哈希环
             └── collaboration-router:8081 /internal/ ┘      ├─ collaboration-0:1234 → Pod collaboration-0
                                                             └─ collaboration-1:1234 → Pod collaboration-1
API 会话退出/失效通知 ── 有界并发直接通知每个 collaboration-N:1234

全部协同实例 ── 同一 MySQL 增量表 + 同一私有对象存储 Bucket
```

- `roomKey` 是经过统一校验、转小写的 ASCII `collaborationKey`，不是登录用户、客户端 IP 或随机数。
  当前创建文档时 `documents.id` 与 `collaboration_key` 通常取同一个 UUID，但语义不同：路由使用协同标识。
- Nginx 使用 `hash $arg_roomKey consistent`；相同实例列表、相同 key 得到相同实例。
  WebSocket、一次性导出快照票据、版本恢复、文档权限通知必须经过同一份上游配置。
- 每个 StatefulSet Pod 有一个专属 **ClusterIP Service**，按
  `statefulset.kubernetes.io/pod-name` 精确选择一个 Pod。不能换成选择所有副本的普通 Service。
  Pod IP 重建改变不会改变 Nginx 的上游身份，也不依赖动态 DNS 刷新。
- `collaboration-headless` 只用于 StatefulSet 稳定身份，不作为哈希上游。
- 上游 `max_fails=0`，代理 `proxy_next_upstream off`：实例不可用时明确失败，**不转给其他分片**。
  该实例的房间需要等待它恢复，其他实例的房间可继续使用。
- 后端按 Nginx 等权哈希算法检查归属。错误、缺失、重复、编码变形或与文档不匹配的 key 拒绝；
  请求打错实例返回 409，不创建第二个同名在线房间。校验只在建连/控制请求发生，不逐次编辑查询数据库。
- 会话撤销没有文档 key，因此 API 直接通知全部分片，最多 4 个并发、共用现有 8 秒期限；部分失败仍报错，
  不把“仅通知成功一个实例”当成整体成功。文档级权限变更只通知所属实例。
- 8081 仅提供集群内部路由；公开 Web Service/Ingress 只开放 8080，公开监听上的 `/internal/` 返回 404。
  内部调用仍必须携带原内部令牌，不依赖“端口不公开”代替认证。

Nginx 算法依据：[官方 hash 模块源码](https://github.com/nginx/nginx/blob/master/src/http/modules/ngx_http_upstream_hash_module.c)。
当前只支持等权节点，不要手工添加 `weight`、`backup`、`down` 或改成其他哈希键。

## 配置来源与默认值

源文件：`deploy/kubernetes/config/collaboration-shards.json`，默认内容：

```json
[
  { "id": "collaboration-0", "url": "http://collaboration-0:1234" },
  { "id": "collaboration-1", "url": "http://collaboration-1:1234" }
]
```

在项目根目录执行：

```bash
npm run configure:collaboration-shards
npm run configure:collaboration-shards -- --check
```

脚本只生成/检查本地配置，不连接集群。同步维护：

| 文件 | 作用 |
| --- | --- |
| `config/collaboration-shards.json` | API 与 Collaboration 共用分片表 |
| `config/collaboration-upstreams.conf` | Web/Nginx 等权哈希上游 |
| `weaveoffice-collaboration-shards.yaml` | 每个 Pod 的专属 Service |
| `weaveoffice-collaboration.yaml` | StatefulSet 副本数 |

以上路径均相对于 `deploy/kubernetes/`。自定义 namespace/Service 名称时，需要同步修改清单与配置，
重新生成后检查全部差异；默认生成命令按 `weaveoffice` 命名空间、`collaboration-N:1234` 生成。
不支持在上游 URL 中加路径、凭据、查询参数或省略端口。

服务端配置：

```dotenv
COLLABORATION_PERSISTENCE=mysql
COLLABORATION_INTERNAL_URL=http://collaboration-router:8081
COLLABORATION_SHARDS_FILE=/etc/weaveoffice/collaboration-shards.json
```

API 与全部 Collaboration 挂载同一个 JSON，协同 Pod 的 `COLLABORATION_INSTANCE_ID` 由
Downward API 注入 Pod 名，不要写死在共用 `server.env` 中。启动时校验自身位于分片表。
测试可用 `COLLABORATION_SHARDS` 内联 JSON 代替文件；二者不能同时设置。

ConfigMap `weaveoffice-config` 新增两个 Key：

| Key | 绑定位置 |
| --- | --- |
| `collaboration-shards.json` | API、Collaboration `/etc/weaveoffice/collaboration-shards.json` |
| `collaboration-upstreams.conf` | Web `/etc/nginx/collaboration-upstreams.conf` |

保留原 `server.env`、`nginx.conf`、`runtime-config.json`。完整文件对应见
[ConfigMap 说明](../deploy/kubernetes/config/README.md)。生产环境凭据建议使用 Secret。
ConfigMap 文件不会热更新进程中的哈希环；必须按维护流程重启相关服务。

## 首次从旧单实例切换

1. 构建/导入同一代码版本的 **Web、API、Collaboration 三个镜像**，修改对应镜像标签。
   Conversion 算法和协议未改，本次无需为它单独更新镜像，也不需要清空 MySQL/对象存储。
2. 停止入口流量，提示用户完成保存并退出；检查各实例 `/health` 的
   `persistence.pendingUpdates=0`、`pausedRooms=0`。异常暂停房间先按现有流程处理，不能假定未落库内容已保存。
3. 停掉 Web/API 和旧 Collaboration Deployment，等待旧协同 Pod **全部退出**。
   旧 Deployment 与新 StatefulSet 不能同时运行。确认旧控制器不再重建 Pod 后移除/停用旧 Deployment；
   如要清理旧普通 `collaboration` Service，也仅在确认旧控制器停用后进行。
4. 生成默认双分片配置，更新 ConfigMap；创建 headless 和专属 Service，再启动 StatefulSet。
5. 等待两个 Pod `/ready` 成功，检查 `/health.routing` 的 `instanceId` 为各自 Pod 名、
   `shardCount=2`，`configurationId` 完全相同。
6. 启动 API、Web，确认 API 内部地址指向 `collaboration-router:8081`，Web 挂载生成的双实例 upstream。
   开放入口后按下面的清单验证。

新建空环境时可直接应用参考清单；已有环境请不要盲目 `apply` 后让两套旧/新协同控制器并存。

## 后续从 2 个改为 3 个

生成命令：

```bash
npm run configure:collaboration-shards -- --replicas 3
npm run configure:collaboration-shards -- --check
```

然后在维护窗口：

1. 阻止新进入，停止 Web/API 流量；让用户保存退出，确认无待保存/异常房间。
2. 把当前 StatefulSet 缩为 0，等待所有旧 Pod 退出，而不是只退出新增/移除的那个实例。
3. 更新两个生成配置文件到 ConfigMap；应用生成的专属 Service 清单。
4. 应用新的 StatefulSet 清单（`replicas: 3`），等待三个 Pod 就绪且配置指纹一致。
5. 重启 API 与全部 Web Pod，确保新挂载/新进程全部使用三节点配置，再开放流量。
6. 重新进入旧文档，验证内容恢复、双浏览器编辑、导出、权限撤销和版本恢复。

缩容也按同样顺序生成较小的列表并停掉全部旧 Pod；多余的旧专属 Service 可在新列表生效后按名称清理。
**不要边保留旧连接边改环，不要只 `kubectl scale ... --replicas=3`，不要使用自动扩缩容。**
StatefulSet 使用 `OnDelete`，不是自动滚动升级；仅修改镜像后 `apply` 不会自动替换已有 Pod，版本发布同样
执行上述停机收尾流程。此方式不提供无停机发布或崩溃时内存数据零丢失保证。

## 保存、重启和故障行为

- 正常编辑仍按原队列有序写 MySQL，阈值/空房间回收时合并快照到对象存储。
- 固定分片服务停机先禁止新写入、关闭旧连接，等待已接收的增量收尾及已在途合并；
  不再对每个房间额外串行创建最终快照，避免批量停机被慢 S3 上传拖长。
  已落库而未合并的增量保留在 MySQL，重启/换归属后用“旧对象快照 + MySQL 增量”恢复。
- MySQL 保存失败时仍沿用房间暂停、手动重试、保留连接与最后退出清理内存策略；本次没有增加自动重试。
  对象存储合并失败不删除有效 MySQL 增量，后续触发可重新合并。
- 节点硬故障/SIGKILL 可能丢失尚未落库的内存增量；维护前需检查持久化健康。
  实例重启使内存中的一次性导出票据失效，重新点击导出即可，不应转到别的实例读取。
- 资源上限均按实例计算：两个实例各有连接池和合并并发额度，需核对 MySQL 最大连接数、S3 带宽以及节点资源。
  当前清单 requests 为每个协同 Pod 500m/512Mi、limits 为 4 CPU/4Gi，不代表任何人数延迟 SLA。

## 验收与排查

1. 多建几个文档，确认两个实例均有在线房间；同一文档的浏览器在同一实例，两边连续编辑、远端选区正常。
2. 分别导入 XLSX/DOCX（含图片），刷新、保存版本、立即导出，确认结果与现有单实例行为一致。
3. 修改成员角色/撤销分享，只有目标连接失效；退出一个跨多个房间登录的用户，所有实例的该会话连接均失效。
4. 恢复历史版本后，同房间旧连接关闭并进入新 generation，不影响另一实例的文档。
5. 停一个实例，其所属文档连接失败，另一个实例的文档仍能编辑；恢复原实例后可重连并加载已保存内容。
6. 按完整维护流程进行 2→3，确认改变归属的旧文档恢复正常。

仓库自动测试：

```bash
WEAVE_TEST_NGINX_BIN=/实际路径/nginx npm run verify:fixed-shards
WEAVE_TEST_SHARDS_BROWSER=true WEAVE_TEST_NGINX_BIN=/实际路径/nginx npm run verify:fixed-shards
WEAVE_AUTH_E2E=true npx playwright test --config playwright.detail-regression.config.ts
npm run configure:collaboration-shards -- --check
npm run build
```

第一项必须提供真实 Nginx OSS 可执行程序，使用隔离的独立协同进程、临时端口及专用测试用户，连接 `.env`
中的 MySQL/S3，结束只清理本次夹具；不会模拟路由，也不会停掉现有四个开发服务。
真实 K8s Service/EndpointSlice、Ingress、节点故障行为仍需部署后验收。

`WEAVE_TEST_SHARDS_BROWSER=true` 会在完成 2→3 后额外启动隔离的 API、Conversion、Vite，
把现有五项详情页浏览器回归实际接到三分片 Nginx 上；不使用平时的单实例测试代理。

排查时优先对比各 Pod `/health.routing.configurationId`、分片 JSON、Web 实际 upstream、专属 Service
的 Pod 选择器。出现 409 不要开启跨节点重试，先解决配置/目标实例不一致。

本次已执行测试与环境边界见[验证记录](collaboration-fixed-shards-verification.md)。
