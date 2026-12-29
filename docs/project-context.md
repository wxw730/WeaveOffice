# WeaveOffice 项目长期记忆

首轮整理于 2026-12-29。项目已从空仓库发展为可私有部署的协同表格与 Word 编辑系统。表格和 Word 共享账号、成员、分享、文档生命周期、版本、实时连接和存储。仅使用 Univer OSS。原始目标为单文档 20 人流畅编辑、50 人在线，最近在做百人高频编辑实验。容量承诺需要单独验收。

## 接手一个任务

1. 读 [当前进度](current-progress.md)，执行 `git log -1 --oneline`、`git status --short`、`git diff --stat`。核对目标文件的工作区和暂存区差异。单独检查未跟踪源码，保留用户已有修改。
2. 按 [AGENTS.md](../AGENTS.md) 阅读 [原始设计](collaborative-sheet-plan.md) 和 [路线图](development-roadmap.md)。初始化步骤已完成。路线图按日期累积，开头有比第 6 节更新的记录，历史待办可能已经交付。
3. 查下表对应的专题和代码。遇到冲突，按最新用户决定判断目标，按当前源码、迁移、配置和可复现实验判断现状。线上实际版本以部署证据为准。没有证据的结论保留为待核实。
4. 开发前概述影响范围和关键取舍。交付时说明变更、验证、剩余风险，列出要更新的镜像、配置、数据库及宿主调用方。提交、推送、部署沿用当次用户指令。

| 需要回答的问题 | 入口 |
| --- | --- |
| 现在做到哪一步，哪些尚未发布 | [当前进度与交接](current-progress.md) |
| 为什么这样设计，什么行为要保留 | [架构与产品决策](architecture-decisions.md) |
| 某功能何时引入，找哪个提交 | [开发历程及证据来源](development-history.md) |
| 之前踩过什么坑，哪些问题暂缓 | [已知问题与回归清单](known-issues.md) |
| 压测怎么比，断线怎么看，窗口怎么选 | [性能历史与验收方法](performance-history.md) |

## 从需求定位到代码

| 需求 | 首先查看 | 联动检查 |
| --- | --- | --- |
| 页面、详情进入、连接销毁 | [Web 功能目录](../apps/web/src/features/)、[公共库](../apps/web/src/lib/) | `auth`、`documents`、`document-versions`，以及两种编辑器各自的 `components`、`services` |
| 表格编辑与多端回放 | [表格适配器](../apps/web/src/features/collaborative-sheet/adapters/)、[工作簿模型和会话](../apps/web/src/features/collaborative-sheet/collaboration/) | [共享协议](../packages/shared/src/)、[导入](../packages/spreadsheet-import/src/)、[导出](../packages/spreadsheet-export/src/) |
| Word 正文、段落、列表、图表与页眉页脚 | [Word 模型](../apps/web/src/features/collaborative-document/collaboration/)、[Word 适配器](../apps/web/src/features/collaborative-document/adapters/) | [DOCX 导入](../packages/document-import/src/)、[DOCX 导出](../packages/document-export/src/)、[列表元数据](document-list-metadata.md) |
| 登录、成员、分享、回收站、文件、版本 | [API 路由](../apps/api/src/routes/) | [共享包](../packages/) 中的 `auth`、`documents`、`sharing`、`files`、`document-versions`、`object-storage` 及 [MySQL 迁移](../packages/database/migrations/mysql/) |
| 握手、心跳、广播、只读、撤权 | [协作服务](../apps/collaboration/src/) | `main.ts`、`read-only-websocket-connection.ts`、`connection-access-controller.ts`、`broadcast-room.ts`、`broadcast-writer.ts` |
| 保存、恢复、积压、快照 | [房间持久化](../packages/collaboration-core/src/persistence/)、[协作配置](../apps/collaboration/src/config.ts) | [保存异常](collaboration-persistence-recovery.md)、[合并预算](collaboration-compaction-plan-a.md)、[文档诊断](collaboration-document-diagnostics.md) |
| 文件转换、资源限制 | [转换服务](../apps/conversion/src/)、[内部协议和预检](../packages/office-conversion/src/) | [转换流程](office-conversion-service.md)、API 导入导出路由、对应格式的转换包 |
| 内网交付 | [容器](container-deployment.md)、[K8s](kubernetes-intranet-deployment.md)、[固定分片](collaboration-fixed-shards.md) | [Dockerfile](../Dockerfile)、[部署配置](../deploy/)、[宿主对接](host-integration-api-brief.md) |

应用间通过 HTTP 或 WebSocket 通信。共享逻辑放入 `packages/`，浏览器使用跨端安全的协议。不要跨应用导入内部源码。根目录的宿主示例与独立压测工具各有自己的运行环境，不要把它们当成 Vue 3 主应用。

## 本地开发与验证

- 根工程使用 npm workspaces 和根锁文件。以 [package.json](../package.json) 和 [README](../README.md) 为准。建议与镜像对齐使用 Node 24、npm 10。干净目录用 `npm ci`，保留 postinstall 的五组 Univer 补丁。已有工作区先核对依赖和本地改动。
- 完整环境要配置本地 MySQL 8、S3 兼容存储、API 与内部服务相匹配的配置。迁移前先确认目标库和备份。按 README 准备开发库，避免对现有业务库执行初始化、重置或测试种子脚本。
- 分终端运行 `npm run dev:api`、`npm run dev:collaboration`、`npm run dev:conversion`、`npm run dev:web`。本地常用端口依次为 3000、1234、3001、5173。浏览器经同源代理访问 API 和协作服务。Conversion 只对内部开放。
- `npm run build` 已串联 `npm run typecheck`、`npm run typecheck:server` 和 Vite 生产构建。根工程暂无统一 lint 或 test 脚本。按 [回归清单](known-issues.md) 选专项，记录未覆盖环境。涉及数据的测试使用隔离实例。
- 跨端变更至少区分同文档与不同文档、编辑者与查看者、本地与远端、在线与重连。检查刷新、新连接、持久化冷读及监听器销毁。模型测试无法证明浏览器绘制正确。

## 维护方式

保持本页短小。新决定写入决策页，注明缘由、适用边界和替代关系。重要里程碑附日期及提交，问题附复现和回归入口，性能数据附环境和口径。阶段收尾同步路线图和当前进度。保留失败记录，后续修复另记证据。无需将原对话、图片或大段终端输出带入新会话。
