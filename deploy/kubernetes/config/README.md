# 内网 ConfigMap 配置中文说明

`server.env.example`、`conversion.env.example` 和 `../../container/nginx.conf` 已逐项添加中文注释。
保持原配置项名称，只替换值；env/Nginx 注释使用独立的 `#` 行，不要把说明文字混入配置值。

## 文件与挂载

| 来源 | ConfigMap Key | 绑定服务 | 容器内挂载路径 |
| --- | --- | --- | --- |
| `server.env.example` | `server.env` | API、Collaboration | `/etc/weaveoffice/server.env` |
| `conversion.env.example` | `conversion.env` | Conversion | `/etc/weaveoffice/conversion.env` |
| `../../container/nginx.conf` | `nginx.conf` | Web | `/etc/nginx/nginx.conf` |
| `runtime-config.json` | `runtime-config.json` | Web | `/usr/share/nginx/html/runtime-config.json` |

转换参考 YAML 使用 ConfigMap `weaveoffice-conversion`，其余参考 YAML 使用 `weaveoffice-config`。
可视化平台可以分成多个 ConfigMap，确保绑定服务、文件 Key 与容器路径对应即可。
不要把整个 ConfigMap 覆盖静态资源目录或 `/etc/nginx`。本说明文件供部署人员阅读，**不用挂载**。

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
- `runtime-config.json`：确保 Web 挂载已更新后刷新浏览器。K8s `subPath` 文件挂载不会自动更新，
  使用参考 YAML 的 `subPath` 挂载时先重建/重启 Web Pod，再刷新页面。
- 服务端同名环境变量优先于 env 文件；排查配置未生效时检查平台是否还单独注入了旧值。

以上均不需要重建镜像。配置默认值与 AUD-09 预算详见
[独立转换服务](../../../docs/office-conversion-service.md)。
