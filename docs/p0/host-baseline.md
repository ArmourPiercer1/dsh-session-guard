# P0 固定宿主与隔离基线

2026-12-30。本阶段只验证真实宿主接口，不发布产品、不迁移 Team 运行时代码。下列指纹来自
`node scripts/p0-host.mjs fingerprint`，完整 JSON 留在忽略的
`tests/homes/p0/evidence/host-fingerprint.json`；仓库只保存可复现命令、关键摘要和结论。

## 锁定对象

| 项 | 值 |
| --- | --- |
| 安装包 | `@deepseek-ai/dsh@0.3.0-rc.1`，安装到忽略目录 `tests/homes/p0/install` |
| 源码锁定提交 | [`bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87)（0.3.0-rc.1 发行合并） |
| 环境 | Node v24.21.0、npm 11.19.0、Linux x64；宿主声明 `engines.node: ^24.22.3 \|\| >=26.13.1` |
| 传递依赖锁 | `tests/p0/host-lock.json` 固定完整 npm 树；安装脚本以它执行 `npm ci`，不在每次安装时重新解析传递版本 |
| 安装树 | 389 个 `@deepseek-ai/*` 包（由固定锁实际安装；npm 跳过了一个 optional LibreOffice 平台包）；各包版本与公开导出子路径写入指纹 JSON |
| 安装摘要 | `package-lock.json` SHA-256 `e290539aed8e5ffb702e5401bc75044ff42c2c8bb46dd9856d9d91b6bbe8f592`（与固定锁一致） |
| `lib/bin.js` | SHA-256 `d35e3bd512c438ff509e4b0d0a39fc63d07076d340ea9d6a2a848c3a7c7e74ce` |
| 包完整性 | `sha512-phmaf91dmom0fQ7aHhLz37fV8jl6NAbpZYCUd3/g8AJ6ifwRvly5bWRr9nzgoAFPJ/n0SGiGgJG9ksaSLmWPKA==`（来自 package-lock） |

Node v24.21.0 低于该包的 engines 声明；本次全部实验仍正常完成，安装只产生 `EBADENGINE` 警告，
没有引擎版本闸门。CI 应至少沿用 Node 24 最新版本；在下次宿主升级前记录这一差异，不修改宿主。

## 隔离与重放

- `npm run p0:install` 只把固定版本装进 `tests/homes/p0/install`；`npm run p0:fingerprint` 只写
  忽略的 `tests/homes/p0/evidence/`。两者都不写入宿主源码树或日常 `~/.dsh`。
- 实验子进程只拿到允许列表环境：`PATH`、隔离的 `HOME`/`DSH_HOME`/`DSH_AGENTS_HOME`/`TMPDIR`、
  `DSH_TELEMETRY_DISABLED=1` 与测试通道变量。真实凭据、`DEEPSEEK_*`、`NODE_OPTIONS` 和日常
  `DSH_HOME` 都不传入。每个场景在 `tests/homes/p0/worlds/` 创建独立工作区和空 profile，结束后
  默认删除并检查目录消失；证据留在 `tests/homes/p0/evidence/`。
- 模型只替换最外层 LLM 适配器（`ctx.llm.registerAdapter` 的公开接口，零依赖插件），会话、
  工具、preset、持久化和审批仍是真实宿主。关闭 session-title-llm、DeepSeek 适配器与 HMR，
  避免额外模型调用与网络访问。A 实验在本机 `unshare -rn` 无网络命名空间中通过 102 项检查；D 在 Team 发布包缓存后以仅 loopback 的同一方式通过 39 项。
- Web 实验使用同一个隔离世界与 3181–3199 端口，真实 Firefox headless 只通过允许列表环境启动；
  启动 token 仅在内存中使用，日志、报告与 stdout/stderr 都先脱敏再写入；场景结束删除 world。
- 重放命令：`npm run p0:install && npm run p0:fingerprint && npm run p0:a && npm run p0:b && npm run p0:browser && npm run p0:c && npm run p0:team && npm run p0:d`。可加 `-- --keep` 保留场景目录排查；否则脚本验证清理完成。

## 已确认的公开接口事实（A–D 实测与调研）

1. **agent preset 是公开的 Cordis 插件行**：`@deepseek-ai/dsh-agent-preset` 的 `config.id/plugins`
   经 `ctx.agentPresets.register` 生效；重复 ID 被宿主拒绝（实测消息 `Duplicate agent preset: p0-guard`）。
   preset 的插件在隔离作用域中运行，仍可通过 `inject` 使用宿主公开服务；`ctx.agentPresets.composedPreset(agent.ctx)`
   可识别会话当前组合，`serviceFor` 可读隔离服务。
2. **工具可见性在每一步开始时冻结**：`AgentLoop` 在 `agent/pre-step` 前捕获 `ToolStep`。要让受管会话从
   第一步就只有受控工具，应让 preset 只声明受控工具并限制宿主平面遗留工具，而不是在调用后临时过滤。
   宿主平面的工具会进入每个 preset；A 的 SDK 组合中只剩模拟 Team 的协作工具，Web 组合还需逐项处理。
3. **绑定时机**：`agent/created` 事件带 `source: startup | resume`，且先于首步捕获工具、在创建/恢复
   完成前被等待。`ctx.agents.get(sessionId) === agent` 可确认主机身份。A 的 Guard 测试垫片在这两个
   来源绑定；绑定失败则受控工具拒绝调用，不会退回原生工具。
4. **唯一执行接入与失联封闭**：受管 preset 的工具插件 `inject` Guard 服务。Guard 服务卸载时依赖
   插件自动卸载，受控工具消失；在途调用因关闭标志失败，后续步骤没有原生工具可退回。Guard 缺席时
   会话创建直接失败（`waiting for p0Guard`），而不是降级到原生工具。
5. **审批与子会话（B 已实测）**：`ctx.approval` 的 `ask` 在无 answerer 时返回 `unavailable` 并拒绝；
   没有内置超时，只有 `signal` 取消。子会话的审批被宿主固定为 `never`，sandbox 只继承父级显式 override，
   父级 `danger-full-access` 会复制到子会话；Guard 必须在子会话首步前写入 `read-only` 才能关闭继承。
   子会话可用 in-process `spawn` 申请独立 preset 和 `outputSchema`，`fork`/外部后端拒绝；结构化结果
   由宿主校验。见[实验 B](experiment-b.md)。
6. **原生 sandbox 只约束写入**：0.3.0-rc.1 不承诺读取、网络、凭据或宿主 socket 隔离。因此 A 的
   “grep 读某目录、bash 不能读同目录”不能靠修改宿主原生配置实现；Guard 必须自己持有受控执行工具，
   用公开的 preset/工具注册服务替换受控工具。A 已用真实文件读取和真实子进程验证这条接入路径；
   真正的 FS/PTY/Web 执行后端仍属 P1/P2。
7. **普通会话的人类入口（C 已实测）**：`ctx.connection.fetch` 的管理路由只有 owner Peer 可达；
   页面 nonce 由 `webserver/index-inject` 的 answer Peer 注入，模型工具和裸 HTTP 无法取得。侧栏用
   `ctx.sidebarRightTabs` + `sidebar.right.pane.tab`，审批摘要用独立的 `conversation.view`，会话切换
   由严格 session 作用域组件自动重挂。过期卡片按 session/revision 拒绝，重复决定返回冲突，面板
   不抢焦点。见[实验 C](experiment-c.md)。
8. **原生 Team v0.4.0 的独立性（D 已实测）**：Team 以独立 bundle 安装到空 Web profile 即可运行，
   不需要也不会自动安装 Session Guard；安装从 v0.4.0 发布附件进行（标签提交
   `67957acd751c8b33e0b2863cdf277aed9ffc1b24`，附件摘要见[实验 D](experiment-d.md)）。Team 创建
   `dsh-team-v040` Leader/Member Agent，其宿主权限为 workspace-write；角色目录只暴露受管 read 到
   工作区，成员读取工作区外文件由 Team 返回 `managed read refused`。`team_delegate` 只返回 work
   id/acknowledged，结果要由调用方的 `team_collect` 获取；`team_report_progress` 和
   `team_send_message` 走 Team 的消息队列。非空 `teamHardEnvelope.rules` 的蓝图会被 Team 在预览时
   拒绝（`TEAM_POLICY_UNAVAILABLE`），不会静默删规则降级；正常示例团队在未装 Guard 时仍保持
   受管权限。Team 数据需 DSH_HOME 0700，Team 插件安装调用 `pnpm`。

## 尚未证明（不在本轮 PR 声明范围）

- Officer 的独立只读子会话、压缩、结构化结果和销毁在 B 已通过接口验收（见[实验 B](experiment-b.md)）；
  但受约束短进程、OS 级网络/凭据隔离和真实人类接管通道仍待 P1/P2/C。公开宿主 sandbox 只约束写入，
  不能提供这些边界。
- 内建 Trajectory 视图没有加入 Guard 审批记录；C 使用新增的 Guard Audit 会话视图。真实 Web
  user-approval 卡片与多用户 nonce 隔离未在 C 覆盖（B 覆盖审批接口，P2/P4 覆盖产品通道）。
- 原生 Team D 使用正式发布附件、模拟模型和 Firefox；未做 Team 旧库（v0.3.6）迁移、真实模型、
  外部工具、蓝图审批通道和重启恢复；Operator 角色只观察目录。Team 自己的执行层不等于 Guard
  执行后端；P5 仍需把新 Team 接到 Guard 服务。
- P0 的 Guard、Officer、审批代理和 Web 面板是测试垫片，只证明公开接口和生命周期；产品策略、
  Approval 状态机与执行后端没有在此实现。阶段 PR 不发布插件，不修改 Team。
