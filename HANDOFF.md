# 开发交接

## P5 复核 · 单预设与 Agent 工具注册表

[Issue #16](https://github.com/ArmourPiercer1/dsh-session-guard/issues/16) 的[复跑入口和证据](tests/p5/scoped-root/README.md)提供了一条可以继续验证的路径。Guard 独占执行，协作工具固定，按 Agent 和定义对象发布。下一步用真实 Team 做 Leader 与 Member 最小闭环，保持任意 provider 注入和通用 adopt 禁用。实验补丁只用于隔离副本，主线服务没有新增能力。P4 遗留、P5 验收和 P6 仍未完成。

2026-12-30，工程准备阶段。用户本轮优先要求建仓、约束、设计和可接手 PR。暂不迁移运行代码、不改变 Team 行为、不发布产品。

## 已知基线

- [Team v0.4.0](https://github.com/ArmourPiercer1/dsh-agent-team/tree/67957acd751c8b33e0b2863cdf277aed9ffc1b24) 是只读移植来源。独立安装的旧 Guard 仍由 Team 仓库构建。新仓库不能依赖相邻目录或要求用户克隆 Team。
- [DSH 0.3.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87) 是本轮验证基线。若变更版本先复验公开契约。
- [Team #1094](https://github.com/ArmourPiercer1/dsh-agent-team/issues/1094) 记录脚本并发变化问题。用户明确暂缓。禁止把单次命令授权解释为对脚本内容的不可变保证。

## 下一步

依次读[体验](docs/product.md)、[架构](docs/architecture.md)和[计划](docs/plan.md)。P0 实验 A、B、C、D 已通过并合入 main；P1 基线（PR #7）、P2 服务/审批（PR #8，merge `18852dc`）和 P3 只读 Officer（PR #9，merge `e82774b`）已合入 main。P4a 权限详情/面板（[PR #10](https://github.com/ArmourPiercer1/dsh-session-guard/pull/10)，merge `16f11e8`）已合入 main；P4 其余工作（信任作用域、候选预检/写入、右侧栏面板、ask→Officer、持久修改）在 `p4b/permissions`（[PR #11](https://github.com/ArmourPiercer1/dsh-session-guard/pull/11)，草稿）继续；当前阶段不发布产品。

每轮交接在此追加 PR、提交、验证命令、证据与未解决项。机器生成日志留在忽略目录。

## 2026-12-30　首轮交付

- [PR #1](https://github.com/ArmourPiercer1/dsh-session-guard/pull/1) 合入 c61c956。工程 CI 和导入检查反例见 [Actions](https://github.com/ArmourPiercer1/dsh-session-guard/actions/runs/52560233478)。只验证工程基础。
- [PR #2](https://github.com/ArmourPiercer1/dsh-session-guard/pull/2) 的设计提交 91d003d、3dc5c92。Team 仓库没有本轮运行时代码改动。没有新产品标签。
- 接手时从 main 创建独立分支。Node 24 下运行 `npm ci --ignore-scripts`、`npm test`。记录 P0 宿主指纹与公开服务列表，随后跑最小双插件实验。不要沿用上次机器的绝对路径和配置。不要预先批准协议，也不要把旧 Team 中的共享代码当作已迁入。

## 2026-12-30　P0 实验 A

- [PR #3](https://github.com/ArmourPiercer1/dsh-session-guard/pull/3)，分支 `p0/host-verification`，提交 2491ffe。新增固定宿主安装/指纹脚本、隔离测试驱动、模拟 Team/Guard/preset 插件、实验 A 和 P0 CI 工作流；没有运行时代码迁入，没有发布插件，不改 Team。
- 宿主基线：`@deepseek-ai/dsh@0.3.0-rc.1` 装入忽略的 `tests/homes/p0/install`；源码锁定 `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`；390 个 `@deepseek-ai/*` 包。指纹见 [宿主基线](docs/p0/host-baseline.md)，完整 JSON 留在 `tests/homes/p0/evidence/`。
- 验证命令：`npm test`（5 项通过）、`npm run p0:install`（干净重装成功）、`npm run p0:fingerprint`、`npm run p0:a`、`node scripts/check.mjs`。实验 A **102 项检查全部通过**，同一实验在 `unshare -rn` 无网络命名空间中也通过。
- 实测要点：受管 preset 只暴露 Guard 工具与模拟协作工具；grep 真实读取允许目录，受控 bash 被策略拒绝读取同目录，普通会话原生 bash 可读（负向对照）；撤权、调用中卸载、Guard 缺席均关闭受控执行且不退回原生工具；`startup`/`resume` 都先绑定；重复 preset/绑定、伪造身份、协议不兼容被拒绝；`danger-full-access` 不扩大受管范围。详见[实验 A](docs/p0/experiment-a.md)。
- 未决：实验中的 Guard 是接口测试垫片，真实 FS/PTY/Web 执行后端、策略和审批状态机未实现；宿主原生 sandbox 只约束写入，逐工具读权限必须由 Guard 接管执行；B（审批/Officer 子会话）、C（Web 侧栏与人类通道）、D（原生 Team）待验；父子 Agent 继承在 B/D 验证。Node v24.21.0 低于宿主 engines 声明但本轮全部通过。

## 2026-12-30　P0 实验 B

- [PR #4](https://github.com/ArmourPiercer1/dsh-session-guard/pull/4)，叠在 PR #3 的分支 `p0/approval-session`，提交 a8b9b13（实验 B 主体）及 9e91869（交接记录）。只增加测试/证据与 CI 调整，没有运行时代码迁入、没有发布插件、不改 Team。CI 触发器改为所有 pull_request，以便叠层 PR 也运行工程检查与 P0 A/B。
- 验证命令：`npm run p0:b`（**93 项检查全部通过**）、`npm run p0:a`（102 项仍通过）、`npm test`、`unshare -rn npm run p0:b`。证据见[实验 B](docs/p0/experiment-b.md)。
- 实测要点：独立 `p0-officer` 首步只含 `read_script, skill, structured_output`；读取两层脚本、加载登记技能、真实压缩事件与压缩模型请求、提交经宿主校验的结构化决定；父请求者阻塞期间 Officer 完成；父级 `danger-full-access` 会复制到子会话的 delegation 事件，Guard 在首步前追加 `sandbox/mode: read-only` 关闭继承；子审批钉 `never`，递归审批被拒绝；越界读/隐藏 write/bash/web_fetch/未登记技能/伪造凭据均被拒绝；取消、超时、用户接管丢弃迟到结果并移除子 Agent；SDK 拒绝直接 resume 子会话。
- 未决：宿主 sandbox 只约束写入；P0 Officer 故意不挂 bash/Web，受限短进程与 OS 级网络/凭据隔离留 P1/P2；真实 Web 人类通道在 C；父级 Auto 未在 sdk-preset 挂载；Officer/审批代理为测试垫片。

## 2026-12-30　P0 实验 C

- [PR #5](https://github.com/ArmourPiercer1/dsh-session-guard/pull/5)，分支 `p0/human-entry`，提交 c57147b，已合入 main（merge 9e71bf9）。PR #3（A）和 PR #4（B）也在 2026-12-29T18:40Z 左右合入 main；本 PR 带 C 与跨 A/B/C 硬化。没有运行时代码迁入、不发布插件、不改 Team。
- 验证命令：`npm run p0:a`（102 项）、`npm run p0:b`（95 项）、`npm run p0:c`（**44 项**）、`npm test`、`node scripts/check.mjs`；A/B 曾在本机无网络命名空间中通过，C 在只开 loopback 的 `unshare -rn` 中通过。证据见[实验 C](docs/p0/experiment-c.md)。
- 宿主摘要在 `tests/p0/host-lock.json` 固定完整传递依赖；`npm run p0:install` 用 `npm ci` 重放并核对 lock SHA `e290539a…`、bin SHA `d35e3bd5…`，实际安装 389 个 `@deepseek-ai/*` 包（npm 跳过一个 optional LibreOffice 平台包）。
- 实测要点：新建会话选择“强化管控”；右侧栏 Guard 面板随会话切换显示 A=guard-strict / B=standard 与对应权限/工具集；待办出现和配置变更不抢焦点；等待期间可操作/新建 B，A 待办保留；Allow 后模型继续；重复决定 409、跨会话 409、配置 revision 变更后 stale 卡片 409 且 UI 报错；管理端点 401（无 Cookie）/403（Cookie 无页面 nonce）/200（页面 nonce）；标准会话模型直接调用 `guard_decide` 为 unknown tool，bash curl 为 HTTP:401；启动 token 未落盘。
- 未决：本机 Chromium headless 对宿主 Web UI 主线程不可响应，真实浏览器验收使用 Firefox headless（真实 Firefox）；正式浏览器组合留 P4/P6。C 的 nonce 是进程级页面能力，不是每名人强认证；内建 Trajectory 未改，审批摘要是同 view 环的 Guard Audit 视图；真实 Web user-approval 卡片与多用户 nonce 隔离留 P2/P4。管理、面板、审批状态机是接口测试垫片。

## 2026-12-30　P0 实验 D

- [PR #6](https://github.com/ArmourPiercer1/dsh-session-guard/pull/6)，分支 `p0/native-team`，提交 5cd9684。Team 固定 v0.4.0 正式发布附件（标签 `v0.4.0`，提交 67957acd751c8b33e0b2863cdf277aed9ffc1b24，附件 SHA-256 `304796e8…`）；Team 包只下载到忽略目录，不导入本仓运行时代码。没有 Guard 产品包、没有发布、不改 Team。
- 验证命令：`npm run p0:team`、`npm run p0:d`（**39 项通过**；Team 包缓存后在仅 loopback 的 `unshare -rn` 重跑通过）、`npm test`（5 项）、A/B/C 重跑（102/95/44 通过）。CI 需要 `pnpm` 完成 Team profile 安装，工作流已装 pnpm 11.28.5。
- 实测要点：profile 只装 `dsh-agent-team@0.4.0`；非空 `teamHardEnvelope.rules` 蓝图被 Team 以 `TEAM_POLICY_UNAVAILABLE` 拒绝，同蓝图空规则可预览，取消后正常建团；原生 Team 建团/加 Researcher/Leader `team_delegate`/成员 progress+send_message+`team_finish`/Leader `team_collect` 得到 `P0 finished`；成员越界 `read` 返回 `managed read refused`；Team Leader/Member 的宿主 permission 都是 workspace-write、无 Full access；角色/实际模型工具无 bash/write/plugin/cordis/subagent 等；Team 事件有 assign/finish 和 message.delivered。
- 未决：Team v0.4.0 是独立产品，D 不是新 Guard 已接管 Team（P5）；未构造/导入 Team v0.3.6 旧库或旧 Guard 强化团队数据；未覆盖 Team 蓝图审批通道、外部工具/网络、多成员并发、Operator 实例和重启恢复；Team 自己的执行层不是 Guard 执行后端。

## 2026-12-30　P1 独立运行基线

- [PR #7](https://github.com/ArmourPiercer1/dsh-session-guard/pull/7)，分支 `p1/independent-baseline`，提交 c9e4f16。从 Team v0.4.0 固定提交 `67957acd751c8b33e0b2863cdf277aed9ffc1b24` 移植 policy、execution、dsh-adapter、session-guard 及 C launcher；包作用域改为 `@dsh-session-guard/*`，移除 Team 产品/角色/Team 工具/技能/外部工具/提问分支；Team 原仓库未改，没有运行时代码从 Team 目录导入。
- 验证命令：`npm ci --ignore-scripts`、`npm run typecheck`（37 个源文件严格通过）、`npm run build`（通过；tarball SHA-256 `0939f1a3…`，静态 helper SHA-256 `9c748cfd…`）、`npm run p1:unit`（配置保护/信任/backend 3 组通过）、`npm run p1:ordinary`（**21 项通过**）、`npm test`。P1 的 CI job 通过；P0 job 仍同 PR 重跑。详见[P1 独立运行基线](docs/p1/independent-baseline.md)。
- 普通会话回归：真实构建的 Guard tarball 安装到隔离 Web profile，真实 Firefox 选择“受限会话”（`dsh-guard-v040`），确认 `.dsh-guard/policy.yaml` 信任预览；模型工具集只有 `bash/grep/read`，允许 read 成功，workspace 未允许文件与策略文件 read 被 Guard 拒绝，bash 读未允许文件被沙箱拒绝（`No such file or directory`），未配置 write/edit/web 等工具不出现；宿主 permission 为 workspace-write，无 Full access。证据不含 launch token。
- 未决：P1 版本 `0.0.0-p1`，不发布标签/附件；现有可安装版本仍是 Team 仓库 v0.4.0 的 Guard 包。P2 已合入 main（[PR #8](https://github.com/ArmourPiercer1/dsh-session-guard/pull/8)，merge `18852dc`）；P3 Officer 已合入 main（[PR #9](https://github.com/ArmourPiercer1/dsh-session-guard/pull/9)，merge `e82774b`）；P4a 权限详情已合入 main（PR #10，merge `16f11e8`）；P4b（候选/编辑/保存/右侧栏/人工与建议性自动 Officer 审查）已合入 main（[PR #11](https://github.com/ArmourPiercer1/dsh-session-guard/pull/11)，merge `6ed3869`）；NH3 信任作用域已由后续 `p4/trust-scope` 增量实现，但 H5 配置范围等残余仍开放，不能宣称完整 P4。P5 Team 消费者尚未实现（P5 架构调研完成，Guard 协议切片 [PR #13](https://github.com/ArmourPiercer1/dsh-session-guard/pull/13) 进行中）；P6 独立发布尚未开始。`packages/session-guard` 暂不入根 workspaces，避免开发树中插件管理器解析到未构建本地符号链接；真实安装测试用构建 tarball。

## 2026-12-30　P2 审批与服务

- 分支 `p2/service-approval`，[PR #8](https://github.com/ArmourPiercer1/dsh-session-guard/pull/8)，已合入 main（merge `18852dc`），从 P1 合并提交 `40305f8` 起。工作树 `.artifacts/worktrees/p2-approval`。
- 已实现：`packages/approval` 状态机（单次消费、重复消费唯一胜者、过期、执行期限后 `unknown`、callId 绑定、拒绝/取消/撤回、审计）；`ASK_EFFECTS` 共享支持表 + adapter 参数映射不变式；普通会话 ask 配置（`read`/`write` ask 路径、`execute`/`web` ask；不支持/冲突/无法映射参数时配置期或运行时拒绝）；审批/执行双快照；Guard `tools/pre-execute` 经宿主 `ctx.approval.request` 的用户审批与 `tools/guard` 一次性授权；`sessionGuard` 版本化服务（`establish`/`update`/`revoke`/`close`，只接受已信任会话、工具天花板、预期 revision 冲突、关闭后阻断并允许新 `establish`）；真实 Web 审批卡片 Allow once/Reject、不可用/取消/恶意 pre-execute 短路负例。
- 当前验证：`npm run typecheck`（41 个源文件）、`npm run build`、`npm run p1:unit`、`npm run p2:unit`（approval 8 + config ask 3 + ask 支持面 3）、`npm run p1:ordinary`（21 项）、`npm run p2:gate`（31 项）、`npm run p2:service`（26 项）；P2 集成使用真实 Guard tarball、真实 Web 宿主、真实 approval/request、真实人类审批卡片、真实工具执行和 Firefox。CI `.github/workflows/p2-guard.yml` 已加入，p2-guard、p1-guard、boundaries 与 experiment-a 在本分支全绿。
- 独立审查（qiyuan-self/deepseek-v4.1-flash-1017，报告 `.artifacts/research/review-p2.md`，复审 `.artifacts/research/review-p2-followup.md`）已按发现修复并经复审“无残余 Blocker/High，可合入”：审批展示 command/file_path/url/pattern 并用 displayReason；真实 Web 卡片；共享 ask 表和参数映射不变式；guard 承重绕过负例；服务 trusted 校验、revoke/close 重建语义与更严格断言；文档不实表述。保留的边界：`revoke` 是消费者租约撤权，不删除用户策略信任；消费者天花板只拒绝调用、不隐藏模型工具列表；执行层按调用 grant 仍为后续硬化项，P2 采用 architecture 记录的 adapter pre-execute+guard 双闸，同进程受信插件直接调用工具定义属于第一版不防范围；跨进程并发消费、真实慢命令的过期/unknown 端到端尚缺，状态机单测覆盖到期与未知；批准文本截断、消费者崩溃时租约不自动释放、re-arm 恢复路径作为非阻塞遗留记录在 P2 文档。
- 接手：P2 已通过本地 `p2:verify`、复审和 CI，并已合入 main；按 plan 进入 P3。


## 2026-12-30　P3 Officer

- 分支 `p3/officer`，[PR #9](https://github.com/ArmourPiercer1/dsh-session-guard/pull/9)，从 P2 合并提交 `18852dc` 起；已合入 main（merge `e82774b`）。工作树 `.artifacts/worktrees/p3-officer`。未发布。
- 已实现：`guardOfficer` 服务（`review`/`takeOver`/`cancel`/`pending`/`capabilities`）；独立 preset `dsh-guard-officer`；宿主 `subagents.startActivation` + `outputSchema`；首步固定 read/grep/glob/可配置 skill/structured_output；无 write/edit/bash/Web/MCP/递归；Guard 侧路径/符号链接/`.dsh-guard`/技能白名单/tool 面二次守卫；子会话首步前 read-only + approval never；受控技能与 compaction；超时/取消/接管/无结构化/失败统一清理并移除子 Agent。
- 本地验证：`npm run p3:officer`（**55 项**）、`npm run p3:verify`（严格类型/构建/P1 单测/P2 单测/P3 lifecycle 单测（5 项）/P1 普通回归/P2 gate/P2 service/P3 Officer）通过。P3 集成使用真实 Guard tarball、真实 Web 宿主、真实 subagents/preset、真实 read/grep/glob/skill/compaction/structured_output、真实父/子 Agent 与 Firefox；证据在 `tests/homes/p0/evidence/p3-officer-*`。CI `.github/workflows/p3-officer.yml` 已加入；P1/P2 工作流继续回归。
- 独立审查：首轮报告 `.artifacts/research/review-p3.md`，后续 `.artifacts/research/review-p3-followup.md`。复审结论为残余 Blocker 0，可作 P3 引擎基线合入。已修：早接管/早取消/早超时被 activationError 覆盖、5s 后迟到 activation 不 dispose、reason/uncertainties 多行或超长、`.dsh-guard` 符号链接目标、首步前 read-only 观察、默认根技能请求、activation.childId 错绑、Officer 配置失败拖垮 Guard。
- 边界：P3 引擎尚未接入 P2 ask/用户路由和普通会话面板（P4）；用户接管在 P3 通过服务 owner fetch 通道验证，真实交互 UI 留 P4；Officer 预设未绑定时会被 Guard 拒绝所有工具并追加只读，但是否在用户预设选择器隐藏留 P4；短 bash 默认禁用（只读 shell 的网络/凭据边界未证明）；同一父会话当前只允许一个 active Officer 请求；技能目录/压缩阈值来自 Guard 插件配置（profile patch），P4 做预期修订的持久化设置；同进程受信服务，不做远程认证。复审残余非阻塞：单行≤500 的 reason/uncertainties 仍可能复述允许资料的短凭据/片段（P4 展示脱敏）；activation 返回前按父会话暂挂的窗口；dispose 超时/失败、父 dispose/卸载重载、P4 决策元数据、默认技能 catalog 可见性待补；Guard 当前仅支持 DSH Web profile。
- 接手：P3 已通过本地 `p3:verify`、独立复审（`.artifacts/research/review-p3.md` 和 `review-p3-followup.md`）与 CI 并已合入 main；按 plan 进入 P4。

## 2026-12-30　P4 普通会话权限面板（P4a/P4b 已合入；产品残余仍开放）

- P4a 分支 `p4/ordinary`，[PR #10](https://github.com/ArmourPiercer1/dsh-session-guard/pull/10)，从 P3 `e82774b` 起，已合入 main（merge `16f11e8`）；工作树 `.artifacts/worktrees/p4-ordinary`。P4b 分支 `p4b/permissions`、工作树 `.artifacts/worktrees/p4b-permissions`，从 `16f11e8` 起；[PR #11](https://github.com/ArmourPiercer1/dsh-session-guard/pull/11) 已合入 main（merge `6ed3869`）。不视为 P4 完整产品完成；残余见下。
- 历史增量（P4a）：`trust.details()`/激活 `details`/`GuardHostActivation.details`，owner 路由 `/dsh-session-guard/details`，既有面板在 Trusted 状态显示当前生效权限预览与 revision；`tests/p1/ordinary.mjs` 增加 5 项面板/路由断言（当前 26 项）。已做 `npm run build`、P1/P2 单测与 P1 ordinary。独立审查 `.artifacts/research/review-p4.md` 认为当前增量无 Blocker，可保留并并入后续 P4；F1/F2/F3/F5 实质关闭，F4/F6 部分修复（200-unavailable 提示/轮询重叠加固；fake-host 路由负例与真实 200-unavailable 用例留后续）。后续 P4b 已实现候选预检/写入 CAS 和建议性 ask→Officer 接线；H5 配置范围仍开放（NH3 信任作用域后由 `p4/trust-scope` 实现）。详见 docs/p4。
- P4b 已有 `readConfigCandidate`、`validatePolicy`、policy read、候选 `expectedDigest`/一次性 challenge、CAS save、source symlink 检查和候选 `pending:*` trust 拒绝；P1 ordinary 当前 63 项。H5 作为显式管理员 profile 风险接受（非默认启用，不宣称信任可见/最小范围）；进入 P5 前 P4 不能被宣称完整产品完成。产品面板已有权限编辑/候选预览/逐行 diff/隐藏 iframe 用户手势保存/初始创建/重信任、共享工作区范围警告与受影响会话列表，以及人工 Officer 审查/进度/接管 UI（owner routes + P3 guardOfficer）；`policy-save` 成功后调用 workspace invalidation 并取消旧 trust pending/绑定，但不自动信任。独立审查 review-p4b-save.md/followup 残余 Blocker 0，NH1 已关闭；NH2 已加 route pending/records 清理并由 PR #21 补同 root 双会话/PTY 回归；NH3 已由 `p4/trust-scope` 实现（session 当前激活 / workspace 显式共享）；右侧栏权限面板已在原 dock 之外注册（双面板保留）；P2 ask 自动路由已通过 `officerAsk` profile 配置与共享 officer hub 接入；P1 证明 Officer 建议不授权，宿主 approval 批准才执行、宿主拒绝覆盖 Officer 批准。H1 authoritative-status、H4 approval/execution 回写与 officer 后重起宿主窗口、真实宿主审批卡已接；review-p4b-autoask 的 H5（范围/信任预览）仍开放，H6 授权风险已消失但建议注入风险仍在，H3 撤权负例及设置持久化/队列等仍待补；不可宣称安全自动审批或 P4 完成。
- P4 仍待完成/已接受风险：双面板状态一致性、写路径跨进程锁/TOCTOU 硬化、Officer 配置迁入策略/信任预览与读取范围最小化（H5；当前显式接受为管理员 profile 风险）、自动 ask 真实撤权/父 dispose 与失败矩阵、最终完整 P4 独立审查。候选预检/编辑 UI/差异/CAS save/初始创建/重信任、右侧栏、人工 Officer 与建议性自动 ask 已在 P4b 实现；详见 `docs/p4/permission-panel.md`。


## 2026-12-30　P5 Team 消费者（架构调研完成，首个 Guard 协议切片）

- 只读调研：`.artifacts/research/p5-architecture.md`；已跟踪摘要 `docs/p5/team-consumer.md`。结论：P5 未完成，P6 未开始。
- **CORE_SEAM_BLOCKER（受管模式）**：DSH 每个会话只组合一个 preset；Guard `establish` 只接受 Guard preset 会话，Team 成员为 `dsh-team-v040`。Team 既有 coinstall 测试断言 `guardActivation.owns(memberAgent) === false`、`begin(memberId)` 抛 `/guard preset/`、Guard agent 无 `team_status`（Team `tests/v040/packaging/coinstall.test.mjs:306-309,318-351`）。当前公开契约下 Team 工具与 Guard 执行无法同时在受管成员上拥有；需要 A) Team preset + Guard adopt/tools-only 拆分并独立安全评审，B) Guard preset + Team tools-only provider，或 C) 宿主多 provider preset 组合公开 API。未解决前不得合并受管成员能力，不能宣称 P5/P6 完成。
- **当前切片**（`p5/protocol`）：`sessionGuard` 协议 minor 1，新增 `reserve`/`status`/`list`/`release`/`renew`、有界 lease TTL（到期 `expired`、清空工具、拒绝对话并请求释放）、不透明 subject、reservation 消费；`limits` 和 consumer approval 明确 `UNAVAILABLE`，`visibility: deny-only`（不隐藏已激活工具）。P2 调用/默认字段保持兼容。`pending/decide/subscribe` 仅保留可选协议类型，未实现，features 不声称支持。
- 测试：`npm run p5:unit`（6 项协议单元，含 H1 惰性 TTL/M1 close 竞态）；`npm run p2:service` 26 项真实宿主通过（CI）；`npm run typecheck`、build。PR #13 已合入（merge `ea7cea6`）；真实宿主 P5 契约、Team 消费者 PR 均未完成。

- **2026-12-30 P5.1 契约提案**：用户裁决选择方案 2，由开发端设计最小版本化生产契约；提案见 `docs/p5/managed-session-contract.md`（sessionGuard v1.2、受管 preset、默认封闭 Agent root、Team 固定协作集与身份绑定、资源/协作分别撤销）。待实现/真实 Team 接入；P5/P6 仍未完成。
- **2026-12-30 PoC**：test-only `poc/p5-dual-provider`（`001d9f3`，未合并）仅在 PoC hook 下证明 A/B 的工具组合机械可行；A/B 是同一假 provider 的 id/name 变体，A 无真实 Team preset，真实 coinstall 会 duplicate id；24 项不是独立兼容检查。无安全 adopt 契约：未声明 Team 工具被静默隐藏；工具名 allowlist 下 `team_read` 可用宿主 fs 读取 Guard 拒绝的 policy；嵌套 isolate 的 fs 槽位未被证明为真实执行面；consumer lease 拒绝 team_status，revoke/close 同时停掉 Team 工具；lifecycle 的 close 是 consumer lease close 且 Team 工具未卸载。`pocDual` 是可配置任意 plugin/tool 注入面，必须删除。详见 `.artifacts/research/p5-dual-provider-poc.md`、`.artifacts/research/review-p5-dual-provider-poc.md` 与 `docs/p5/team-consumer.md`。独立复核确认 CORE_SEAM_BLOCKER（本地 Node v24.21.0 低于宿主 engines ^24.22.3，需受支持 Node/真实 Team preset 补负例）。按停止条件，P5/P6 产品实现停在此阻塞；需要宿主 provider 效果/服务声明与组合所有权校验，或显式安全边界裁决；不能发布模型可调用 adopt。

- **2026-12-30 P5.1 Guard minimal implementation (branch `p5/managed-impl`, PR #19)**: `sessionGuard` v1.2 managed methods incl. `releaseCollaborationSet`, managed preset `dsh-guard-managed-v040`, preset-scope gate root + Team-setup Agent root via public `tools.setRoot`, fixed collaboration set, separate resource lease/collaboration revocation, test-only Team service with unload cleanup. New tests: `p5:unit` 12; real host `npm run p5:managed` (Node 24.22.3, DSH rc.1 bb6cdc3) passes pre-publish closure, unbound Agent, bind/tools, resource lease/revoke separation, release, live rebind requiring human preview before resources, ordinary+managed coexistence, Team unload/reload (including active resource lease), Guard unload. Independent review report `.artifacts/research/review-p5-managed.md`; High findings addressed: gate root before publish, Team set release/lifecycle, explicit human re-trust recovery, bind-in-setup semantics; no auto resource reopen. Real-host test is now CI job `p5-managed` via pinned package host+testkit (`p5:managed:p0`). Regressions via PR #19 CI. Real Team P5.2, forced TTL/heartbeat, restart/load-order, in-flight cancellation and managed preset picker visibility remain. P5/P6 not complete.

- **2026-12-30 P5.1 hardening (branch `p5/managed-hardening`)**: fixed N1 (set release during bind mount cannot strand a binding), added regression plus P2 update-does-not-renew-TTL test; p5:unit now 14. Follow-up independent review `.artifacts/research/review-p5-managed-fixes.md` confirms no Blocker/High in P5.1; P5.2 admission items (Team forced TTL/heartbeat, Team fixed-set per-Agent routing and effectful shell-approval boundary, real Team setup/resume/load order, picker, limits/consumer approval) remain. P5.2 not started pending user architecture review/decision.

- **2026-12-30 P4 NH2 real-host regression (branch `p4/workspace-revoke`)**: added `tests/p4/workspace-revoke.mjs` and pinned-host CI job `p4-workspace`. It creates two ordinary Guard sessions in one workspace, trusts both, starts long-running bash PTY, saves a workspace policy via Guard's human route, and verifies both same-root sessions lose execution and the PTY call settles with error. Only test/evidence; NH3 trust scope, H5 config scope and rest of P4 remain open.

- **2026-12-30 P5.2 readiness assessment (branch `p5/team-integration-readiness`)**: documented Team master 67957acd integration boundaries (per-member tool closures, effectful team_shell_ask vs Guard consumer approval, Team-owned member registration, TTL/recovery/load order) in `docs/p5/team-integration-readiness.md`; recommended a feature-flagged minimal managed path with pure collaboration tools and Guard resources, pending user architecture decisions. No P5.2 code or Team changes.

- **2026-12-30 P4 route-negative tests (branch `p4/route-negatives`)**: added `tests/p4/routes.test.mjs`/`p4:unit` covering fake-host Guard route negatives (human peer/deviceHub/origin/site/GET/fields, details 200-unavailable without preview leak, details not disturbing pending/commit, policy-save navigation/form keys). Test-only; P4 NH3/H5 and UI 200-unavailable polling remain open.

- **2026-12-30 P5.1 lifecycle review fixes (branch `p5/lifecycle-fixes`)**: user independent architecture review reproduced three Guard issues and lifted the P5.2 gate. Fixed: update rejects generation changes (release + higher-generation bind required; high-water survives release/expiry/set reload); lease records bind to the exact managed binding and released/expired views never expose a successor lease; collaboration tool update keeps only current registrations and rolls back failed additions, so remove/re-add and unrelated reads work. Added unit regressions and real-host cases; `p5:unit` 19. P2 TTL test uses injected clock (no wall-wait flake). P5.2 approved per user decisions A; Team adapter next.

- **2026-12-30 P5 lifecycle/TTL evidence follow-up (branch `p5/ttl-evidence`)**: injectable-clock P2/H1 TTL tests eliminate the wall-clock flake; real-host `p5:managed` now covers managed binding TTL expiry; partial add-then-fail tool registration rollback covered with team_alpha/team_zulu; managed resource publication rechecks lease->binding ownership. docs updated. P5.2 Team implementation still next.

- **2026-12-30 P4 trust scope (branch `p4/trust-scope`)**: implemented explicit session vs workspace human trust. Session trust is in-memory per activation and never writes SQLite; workspace trust preserves existing shared `(user,root,preset)` row. `/commit` requires `scope=session|workspace` for enable/reload, `/details` reports scope, panel offers both buttons and shows scope; policy editor warning updated. H1 review fix: preview/cancel preserve a live session trust and polling no longer drops the pending challenge; a matching workspace row no longer silently upgrades a session scope (explicit workspace choice adopts an already-current row without bumping revision). Session scope labels/docs clarify it is the current Guard activation. Added session trust unit (no DB, no cross-activation inheritance, preview/cancel preservation, explicit adoption), route scope/cancel/unknown-scope negatives, P1 Firefox 68 checks (first session-only trust, >1.5s preview survival, cancel keeps trust, explicit promotion, later workspace re-confirm), P4 real-host two-session isolation plus explicit no-silent-promotion and existing NH2 PTY revocation, P2/P5 regressions. H5/officer config scope, dual-panel consistency, cross-process write hardening and final complete P4 review remain; P4/P5/P6 not complete.

- **2026-12-30 P6 policy fallback and multi-file selection (branch `p6/policy-fallback`)**: missing or ambiguous `.dsh-guard` policy now falls back to an auto-active read-only trust (read tool only, no SQLite trust row) with panel guidance; human can create/choose policy files. Multiple safe `.yaml/.yml` candidates require explicit `.dsh-guard/policy.active` selection through a new owner route; selection is workspace-persisted, human-only, does not auto-trust and subsequent confirmation is required. Policy document read/write follows the active file; selection pointer and policy writes are atomic/regular-file-checked. Policy byte limit raised from 4 KiB to 1 MiB. Tests: p1:unit 8 (including read-only fallback trust, selection/invalid selection, 100-path/12-level policy), P1 Firefox 76 checks (missing fallback prompt + read-only tool list and real read, multi-file fallback, selection, trust), plus existing P2/P4/P5 regressions to rerun; P4 H5 and P6 release remain open. External tools/MCP/skills and extreme multi-tool harness are next.

- **2026-12-30 P6 policy fallback review hardening**: fixed H1 (confirmed activations that lose/ambiguous policy now pause instead of auto read-only fallback, incl. auto-adopted workspace trust; auto-fallback remains for never-confirmed startup sessions), M1 (read-only fallback is not `sessionGuard.establish` trusted), M2 (empty/oversize pointer falls back invalid; unsafe candidates still fail closed), M3 (candidate route accepts URL-encoded 1 MiB policy bodies). P1 Firefox rewritten to fresh sessions for startup fallback/multiple selection plus mid-session H1 pause checks; 78 checks. p1:unit 9. Pending: rerun P2/P4/P5, docs/PR update, and the remaining P6 external tools/MCP/skills and maximal harness.

- **2026-12-31 P6 fallback reload hardening (branch `p6/fallback-reload`)**: H-1 from the architecture review. A brand-new Guard activation (plugin reload or new session) now checks the trust store for any user+root+preset record before auto read-only fallback. If a workspace policy was ever confirmed, missing/multiple/ambiguous policy pauses and requires human resolution instead of falling back to whole-workspace read. Unit: p1:unit 10 with a reload after workspace confirm for multiple and missing; P4 real-host test now confirms workspace trust, then creates new Agents after ambiguous/missing policy and asserts paused. P1 Firefox still 78 and its startup fallback sessions no longer inherit a workspace trust row; explicit workspace promotion moved to the final created session. Next: H-2 cache/perf, then test-only P6 external-tool/MCP/skill PoC before product code.
