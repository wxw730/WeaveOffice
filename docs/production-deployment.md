# WeaveOffice 腾讯云单机部署

本文档用于当前阶段的首版生产部署。目标结构：

```text
Internet
  └── HTTPS / WSS :443
        └── Nginx
              ├── /                  -> dist/web 静态文件
              ├── /api/*             -> 127.0.0.1:3000 Express API
              └── /collaboration/*   -> 127.0.0.1:1234 Yjs WebSocket

Express API + Collaboration Service
  └── MySQL 8 127.0.0.1:3306
  └── MinIO / S3 compatible object storage

API → Conversion Service 127.0.0.1:3001
Conversion → API 127.0.0.1:3000（图片回调，不直连 MySQL/S3）
```

当前单机版不引入 Docker、Redis 或多实例。API、协作、转换服务、MySQL 和 MinIO API 不向公网开放，
腾讯云安全组只放行 SSH、HTTP 和 HTTPS。

## 1. 前置条件

- Ubuntu Server 24.04 LTS。
- Node.js 24 LTS、npm 10 或更高版本。
- MySQL 8。
- Nginx、Git、Certbot。
- 已解析到服务器公网 IP 的域名，例如 `office.example.com`。
- 腾讯云安全组入站只开放 `22`、`80`、`443`。

生产环境必须使用域名和 HTTPS。API 在 `NODE_ENV=production` 时签发带 `Secure` 属性的会话
Cookie；通过公网 IP 的 HTTP 页面测试时，浏览器不会发送该 Cookie。

如果暂时只有公网 IP，可以先部署 HTTP 测试环境：将 `SESSION_COOKIE_SECURE` 设为 `false`，
前端构建变量改成 `ws://公网IP/collaboration`，Nginx 的 `server_name` 改成公网 IP。HTTP 会明文
传输登录凭据和文档数据，只适合临时验收；取得域名后必须切换 HTTPS/WSS，并把该变量恢复为
`true`。

## 2. 创建系统用户和目录

```bash
sudo useradd --system --create-home --shell /usr/sbin/nologin weaveoffice
sudo mkdir -p /opt/weaveoffice /etc/weaveoffice
sudo chown -R weaveoffice:weaveoffice /opt/weaveoffice
sudo chown root:weaveoffice /etc/weaveoffice
sudo chmod 750 /etc/weaveoffice
```

将仓库克隆到固定目录：

```bash
sudo -u weaveoffice git clone git@github.com:wxw730/WeaveOffice.git /opt/weaveoffice/app
cd /opt/weaveoffice/app
sudo -u weaveoffice npm ci
```

私有仓库需要为 `weaveoffice` 用户配置只读 Deploy Key；公开仓库可以改用 HTTPS 克隆地址。

## 3. 配置 MySQL 8

安装并启动 MySQL，然后进入管理终端：

```bash
sudo apt update
sudo apt install mysql-server
sudo systemctl enable --now mysql
sudo mysql
```

```sql
CREATE DATABASE weave_office
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER 'weaveoffice'@'127.0.0.1'
  IDENTIFIED BY '请替换为高强度随机密码';
GRANT ALL PRIVILEGES ON weave_office.* TO 'weaveoffice'@'127.0.0.1';
EXIT;
```

MySQL 仅监听 `127.0.0.1`，不要在腾讯云安全组开放 `3306`。

## 4. 配置服务端环境变量

复制模板：

```bash
sudo cp deploy/weaveoffice.env.example /etc/weaveoffice/weaveoffice.env
sudo chown root:weaveoffice /etc/weaveoffice/weaveoffice.env
sudo chmod 640 /etc/weaveoffice/weaveoffice.env
sudo editor /etc/weaveoffice/weaveoffice.env
```

必须替换 `DATABASE_URL`、`COLLABORATION_INTERNAL_TOKEN` 和对象存储凭据。API 与协作服务读取
同一环境文件，因此使用同一个内部令牌；`/internal` 不配置到 Nginx。MySQL 协作持久化、文档版本
存档、稳定图片和原始导入文件都要求将 `OBJECT_STORAGE_ENABLED` 设置为 `true`。该文件不能提交到 Git。

2026-10-05 起还须部署独立转换服务，导入/导出不在 API 进程执行。API 配置
`CONVERSION_INTERNAL_URL=http://127.0.0.1:3001`、`CONVERSION_INTERNAL_TOKEN`，然后复制专用文件：

```bash
sudo cp deploy/kubernetes/config/conversion.env.example /etc/weaveoffice/conversion.env
sudo chown root:weaveoffice /etc/weaveoffice/conversion.env
sudo chmod 640 /etc/weaveoffice/conversion.env
sudo editor /etc/weaveoffice/conversion.env
```

在专用文件中改为 `CONVERSION_HOST=127.0.0.1`、`CONVERSION_API_INTERNAL_URL=http://127.0.0.1:3000`，
token 与 API 一致；不复制数据库/S3 凭据。转换预算、一次性导出保存确认及四服务回归见
[独立转换服务](office-conversion-service.md)。本次不新增数据库迁移。

执行迁移：

```bash
cd /opt/weaveoffice/app
sudo -u weaveoffice /usr/bin/node \
  --env-file=/etc/weaveoffice/weaveoffice.env \
  --import tsx \
  scripts/migrate-database.ts
```

`DATABASE_URL` 中的用户名和密码需要按 URL 规则编码。例如密码中的 `@` 应写成 `%40`，避免
连接字符串被错误拆分。

## 5. 构建前端

前端默认通过同源 `/collaboration` 连接协作服务，不再要求把最终域名写入构建产物：

```bash
cd /opt/weaveoffice/app
sudo -u weaveoffice npm run build
```

REST API 使用同域相对路径 `/api`。Nginx 分别代理 `/api` 和 `/collaboration`，同一份前端构建产物
可以部署到不同域名。

### 前端运行时配置

协作地址和无操作自动退出时间都属于运行时配置。前端每次启动页面时会读取
`/runtime-config.json`，默认配置位于 `apps/web/public/runtime-config.json`：

```json
{
  "collaboration": {
    "roomIdleTimeoutMinutes": 3,
    "webSocketUrl": "/collaboration"
  }
}
```

超时时间必须是大于 `0` 的分钟数；WebSocket 可以使用 `/collaboration` 相对路径或完整的
`ws://`/`wss://` 地址。配置缺失、无法读取或格式错误时，前端会安全回退到同源协作地址和 3 分钟。
它是浏览器可以读取的公开配置文件，禁止在其中放置密码、密钥等敏感信息。

当前单机部署可直接修改构建目录中的文件，用户刷新页面后生效，不需要重新构建：

```bash
sudo editor /opt/weaveoffice/app/dist/web/runtime-config.json
```

未来将前端打包成镜像时，把外部配置文件只读挂载到 Nginx 静态站点根目录即可。例如镜像静态
根目录为 `/usr/share/nginx/html` 时：

```bash
docker run \
  --mount type=bind,src=/etc/weaveoffice/runtime-config.json,dst=/usr/share/nginx/html/runtime-config.json,readonly \
  weaveoffice-web:版本号
```

Kubernetes 中可使用 ConfigMap 以 `subPath` 挂载同一文件。Nginx 模板已对该地址设置
`Cache-Control: no-store`，所以替换 ConfigMap/挂载文件后只需刷新页面，不需要重建镜像。

## 6. 安装 systemd 服务

```bash
sudo cp deploy/systemd/weaveoffice-api.service /etc/systemd/system/
sudo cp deploy/systemd/weaveoffice-collaboration.service /etc/systemd/system/
sudo cp deploy/systemd/weaveoffice-conversion.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now weaveoffice-conversion weaveoffice-api weaveoffice-collaboration
```

检查状态和本机就绪探针：

```bash
sudo systemctl status weaveoffice-conversion weaveoffice-api weaveoffice-collaboration
curl --fail http://127.0.0.1:3000/ready
curl --fail http://127.0.0.1:1234/ready
curl --fail http://127.0.0.1:3001/ready
```

查看日志：

```bash
sudo journalctl -u weaveoffice-conversion -u weaveoffice-api -u weaveoffice-collaboration -f
```

## 7. 配置 Nginx 和 HTTPS

复制配置并替换域名：

```bash
sudo cp deploy/nginx/weaveoffice.conf.example /etc/nginx/conf.d/weaveoffice.conf
sudo editor /etc/nginx/conf.d/weaveoffice.conf
sudo nginx -t
sudo systemctl reload nginx
```

配置模板会为 JavaScript、CSS、JSON、SVG 等文本资源启用 gzip。部署后可选择一个实际构建出的
带哈希静态文件，确认响应包含 `Content-Encoding: gzip`：

```bash
curl --head \
  --header 'Accept-Encoding: gzip' \
  https://office.example.com/assets/StandaloneSpreadsheet-构建哈希.js
```

该 gzip 配置只作用于普通 HTTP 响应。Yjs WebSocket 消息由协作服务的标准
`permessage-deflate` 扩展独立压缩，默认压缩 1024 字节及以上的消息，可通过
`COLLABORATION_WEBSOCKET_COMPRESSION_ENABLED` 和
`COLLABORATION_WEBSOCKET_COMPRESSION_THRESHOLD_BYTES` 配置。浏览器会自动协商扩展；不支持
压缩的客户端会回退到未压缩连接，不改变 Yjs 协议内容。

部署后先检查健康接口中的实际配置：

```bash
curl --silent http://127.0.0.1:1234/health
```

再在浏览器开发者工具的协作 WebSocket 握手响应中确认存在
`Sec-WebSocket-Extensions: permessage-deflate`。如果客户端没有发送压缩扩展，连接仍应正常
完成首次同步。

签发证书并启用 HTTPS 重定向：

```bash
sudo certbot --nginx -d office.example.com --redirect
```

确认自动续期：

```bash
sudo systemctl status certbot.timer
sudo certbot renew --dry-run
```

## 8. 上线验收

```bash
curl --fail https://office.example.com/
curl --fail https://office.example.com/api/v1/status
```

浏览器验收：

1. 注册或登录账号。
2. 新建文档并刷新，内容仍在。
3. 两个浏览器窗口打开同一文档，双向修改能够实时同步。
4. 在线人数、只读权限、成员移除和分享链接正常。
5. 上传 XLSX 后可以打开，导出 XLSX 可以下载。
6. 暂时断网再恢复，文档最终收敛。
7. 编辑者使用保存按钮或 `Ctrl/Command + S` 生成版本，viewer 可预览，owner 可切换和删除；两个
   在线窗口在切换后自动重载为目标版本。

## 9. 后续发布

在服务器拉取明确的提交后执行：

```bash
cd /opt/weaveoffice/app
sudo -u weaveoffice git pull --ff-only
sudo -u weaveoffice npm ci
sudo -u weaveoffice /usr/bin/node \
  --env-file=/etc/weaveoffice/weaveoffice.env \
  --import tsx \
  scripts/migrate-database.ts
sudo -u weaveoffice npm run build
sudo systemctl restart weaveoffice-conversion weaveoffice-api weaveoffice-collaboration
sudo systemctl reload nginx
```

从 MySQL 二进制快照迁移到对象存储的首次发布，必须先停止 API 和协作服务，再执行迁移；迁移器会
先上传并校验所有旧快照，成功后才删除 MySQL `snapshot` 列。对象存储不可用或任一对象写入失败时
迁移会终止，不会删除尚未迁移的快照。其他数据库迁移仍必须在服务重启前执行。正式上线前还需要
同时建立 MySQL 与对象存储备份，并把备份复制到服务器之外的位置。
