# 协作服务 CPU Profile 采集

适用场景：单文档多人编辑时事件循环延迟高，需要确定现有 Node 主进程的耗时函数。
单文件工具：`tools/collaboration-cpu-profile.mjs`，无第三方依赖，不需要修改镜像、业务代码或数据库。
在协作容器内用镜像自带的 Node 运行（当前默认 Node 24；工具要求 Node 22 或以上）。

## 先确认采集目标

2026-12-16 提供的 `aaa.txt` 指向 `collaboration-1`、主进程 `pid=1`。
下面以此为例，命名空间示例为 `weaveoffice`，请替换为实际命名空间。
后续新文档可能分到另一个 Pod，须以那次 `collaboration_persistence_backlog.instanceId` 为准。

必须采集**运行中的协作服务进程**。直接启动一个新的 `node --cpu-prof`，或在辅助进程里使用
`new inspector.Session().connect()`，采到的是新进程自身，不能解释现有服务的热点。
本工具通过 Inspector 协议连接现有进程，并在开始前校验实际 PID；不会自行发送进程信号。

## 1. 把脚本放进目标 Pod

在可以运行 kubectl 的电脑上，从项目根目录执行：

```bash
kubectl cp -n weaveoffice tools/collaboration-cpu-profile.mjs collaboration-1:/tmp/collaboration-cpu-profile.mjs -c collaboration
```

如果已经通过平台把该文件放入容器 `/tmp`，可跳过此步。
`/tmp` 在本项目部署模板里是可写卷；不需要修改只读根文件系统设置。

## 2. 在该 Pod 的终端开启现有 Node 的 Inspector

确认本次日志中主进程仍是 `pid=1`。进入 `collaboration-1` 的 `collaboration` 容器终端执行：

```bash
node --version
node -e 'process.kill(1, "SIGUSR1")'
```

SIGUSR1 在 Node 中用于开启调试监听，不是停止服务。默认监听 `127.0.0.1:9229`。
不需要新增 Service、Ingress、对外端口或使用 `--inspect-brk`。
Inspector 具有执行代码的权限，保持为 Pod 回环地址，不改成 `0.0.0.0`。
Node 官方说明：https://nodejs.org/en/learn/getting-started/debugging

## 3. 开始压测并采集 30 秒

使用新的压测文档，单文档 100 人，其他压测任务停止。
在脚本提示 100 人已经连接并开始预热/编辑时，立即在上述 Pod 终端执行：

```bash
node /tmp/collaboration-cpu-profile.mjs --pid 1 --seconds 30 --output /tmp/collaboration-1-100users.cpuprofile --close-inspector
```

工具先输出目标 PID、Node 版本和辅助进程 PID，再输出 `CPU profiling started`。
看到这行后保持压测运行及终端连接，等待 `Saved ... samples` 和文件路径。
如果页面在采样期间暂停，让采集完成即可；记录暂停时间，以便与同轮服务日志关联。
不要等脚本退出、CPU 降下来后才开始采集。

输出文件采用独占创建，不覆盖已有采样。重复采集请换一个文件名。
可用 `--seconds 60` 延长窗口，上限 120 秒。Ctrl+C/SIGTERM 会提前结束采样并尝试保存当前结果。
采样有开销，这轮用于定位函数热点，不把它作为正式容量验收。

`--close-inspector` 会在结束后关闭现有进程的 Inspector 监听，服务继续运行；
若该 Inspector 原本就有其他人在调试，省略此选项。自动关闭监听要求目标 Node >=22.3
或 >=20.16，项目默认 Node 24 满足。不要同时用其他工具采同一个进程的 CPU Profile。

## 4. 导出文件

在有 kubectl 的电脑上执行：

```bash
kubectl cp -n weaveoffice collaboration-1:/tmp/collaboration-1-100users.cpuprofile ./collaboration-1-100users.cpuprofile -c collaboration
```

也可通过平台的文件导出功能取出。务必在删除/重建 Pod 前导出，临时卷文件可能随 Pod 删除。
如果 `kubectl cp` 提示容器里没有 tar，可在类 Unix 终端使用二进制安全的直接输出：

```bash
kubectl exec -n weaveoffice collaboration-1 -c collaboration -- cat /tmp/collaboration-1-100users.cpuprofile > collaboration-1-100users.cpuprofile
```

## 如何查看

把 `.cpuprofile` 导入 Chrome/Edge DevTools 的 Performance（性能）面板，
查看 Bottom-up（自底向上）里耗时占比最大的函数和调用栈。
Chrome 官方导入说明：https://developer.chrome.com/blog/profiling-cpu
也可以直接把文件交给本项目维护者，配合同轮日志分析。
它用于定位主 JavaScript 线程的热点，不直接显示 GreatDB 内部执行、所有压缩工作线程、
CPU 配额或节点调度的详情；这些仍需结合数据库和 Kubernetes 指标。

Inspector Profiler API：https://nodejs.org/api/inspector.html#cpu-profiler

## 2026-12-16 日志与监控的已知事实

`aaa.txt` 为用户提供的日志附件，原文件未纳入仓库。以下时间均为北京时间：

- 14:09:05—14:10:24，约 101～102 条连接，事件循环延迟反复达到秒级，最高约 3148ms；
  多个窗口的事件循环利用率为 1。部分百条增量批次保存耗时约 4.67～14.35 秒。
- 14:10:24，最旧待保存增量 45135ms，触发 45000ms 年龄限制；收到 2192 条，确认保存 932 条，
  尚有 1260 条约 109KiB。此时处于增量 save/commit，未运行快照。
- 14:10:26，连接数降至 2；14:10:31 降至 1，队列归零：累计接收和确认保存均为 2192 条、28 个保存批次。
  后一窗口完成 12 批/1160 条增量，批次保存均值约 129ms；事件循环 P99 约 43ms。
- 整段压测期间没有快照开始事件；唯一快照发生在后续房间释放时，14:25:32 成功结束，约 500ms，
  读取 SQL 增量 30 行。14:17:36 的房间已是新的生命周期，计数不能与旧房间直接相减。
- CPU 图显示繁忙副本峰值约 1000～1100m，即约 1～1.1 核，而非四核全部使用；
  与主线程繁忙相符，但聚合 CPU 曲线不能定位具体函数，也不能单独排除调度影响。

因此，优先采集协作主进程热点。上述日志确认本轮已接收的 2192 条增量后来均获保存确认，
不代表脚本未发送、编辑器未提交的内容也已保存，也不替代进程重启后的恢复验证。

随后提供的分段 Profile 已完整还原，主要热点为 Awareness/内容的广播发送链路。
具体校验、样本占比、调用链和边界见 [2026-12-16 CPU Profile 分析](./collaboration-cpu-profile-analysis-2026-12-16.md)。

## 工具验证

```bash
node --test tools/collaboration-cpu-profile.test.mjs
```

测试使用独立本机 Node 子进程和回环 Inspector，验证实际热点属于目标进程、PID 不匹配时拒绝采样、
已有文件不被覆盖、文件权限、关闭 Inspector 后目标服务仍运行。不连接内网或现有服务。
本机 Node 24 的完整 SIGUSR1 流程及提前结束采样回归通过，类型检查与生产构建通过。
测试为稳定核对函数身份，仅对合成测试子进程禁用 V8 优化；真实采集命令不会改变服务的优化参数。
