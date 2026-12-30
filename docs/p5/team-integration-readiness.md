# P5.2 真实 Team 接入：准备与待裁决边界

- 状态：**P5.2 已获用户架构审查批准，尚未实现；P5/P6 未完成。** P5.1 已按独立复核（P5.1 范围内无 Blocker/High）合入 main；用户裁决采用固定协作目录、按实际 Agent 解析、Guard 独占资源、受管模式暂不接 `team_shell_ask`、强制 TTL/续期和默认关闭的显式入口。本文保留网络/边界记录，实际接入按该裁决执行。
- 只读基线：Team `master` `67957acd751c8b33e0b2863cdf277aed9ffc1b24`（2026-12-29，`dsh-agent-team`）。
- Guard 基线：main（P5.1 合入后），`sessionGuard` v1.2，`dsh-guard-managed-v040`。
- 相关：[P5.1 契约](managed-session-contract.md)、[Team 消费者计划](team-consumer.md)、[Issue #16](https://github.com/ArmourPiercer1/dsh-session-guard/issues/16)。P5.1 独立复核报告在忽略目录 `.artifacts/research/review-p5-managed-fixes.md`。

## 1. P5.1 已提供的能力

- `sessionGuard` v1.2：受管 set、bind/update/renew/release/status、set release、Agent 级 root、资源租约与协作撤销分离；真实宿主 CI job `p5-managed`。
- 测试 Team 服务（`tests/p5/plugins/p5-team-test-service.mjs`）只使用公开服务，不导入 Team 源码/DB。
- **未提供**：consumer approval、`pending/decide/subscribe`、limits；协作工具被假定为无宿主文件/进程/Web 效果；Team 必须自行释放集合和提供 TTL/心跳。
- 人通道与模型工具分离：资源恢复必须经过 Guard 的 preview/commit；Team 不能自动重新开放资源。

## 2. 真实 Team 的只读接入面

### 2.1 协作工具不是全局定义

Team 当前在成员 lifecycle 中为每个成员调用 `teamDefinitions(operations, define, allowed)`（`packages/tools/src/tools.ts:20-45`；调用点 `packages/runtime/src/composition/installation.ts:20-40`）。定义对象的 `execute` 闭包捕获该成员的 `operations` 和 `allowed`，它不是一次注册、所有成员共享的固定定义集合。DSH 的真实 `ToolRunContext` 带有 Agent/execution identity，但 Team 当前 `HostDefinition` 把 execute 声明窄化为 `{signal, callId}`。

P5.1 的 `registerCollaborationSet` 只接受一个固定集合并按定义对象身份发布（每个 binding 只选 `allowedTools`）。因此真实 Team 必须把协作 tools 改成 **全局固定目录 + 按执行 Agent/session 解析对应成员 generation 的 operations**，而不能把现有 per-member 闭包原样交给 Guard。这是 Team 代码改动，不是 Guard 端可以隐式推断的映射。

### 2.2 Team shell 审批是 effectful 协作路径

Team catalog 在满足条件时可以加入 `team_shell_ask`（`installation.ts:30-36`）；其实现会写 Team approval 域并授权一个在 Team sandbox 中执行的一次性 shell（`packages/runtime/src/composition/shell-approval.ts`、`ask-shell.ts`）。Guard P5.1 的协作工具契约明确要求协作定义不拥有宿主文件/进程/Web/网络效果；资源效果必须走 Guard 资源租约，且 Guard v1.2 的 consumer approval/limits 仍返回 `UNAVAILABLE`（`packages/session-guard/src/service.ts:361,521,552` 附近）。

决定点：

- **A（最小 P5.2 推荐）**：受管成员的 Guard 协作集合只包含纯 Team 状态/协作操作；`team_shell_ask` 暂不用于 Guard 受管成员，资源 shell 通过 Guard 资源租约和宿主人审批。Team 保留原生模式，不声称 P5.2 已保留 Team shell 审批语义。
- **B**：先在 Guard 实现 consumer approval / pending / limits，并把 Team shell 审批语义、审批目标传递和等待唤醒迁入 Guard，再接受带 `team_shell_ask` 的受管成员。这比 A 大得多，是独立协议/产品阶段。

### 2.3 成员 Agent 装配在 Team owned registration 上

Team 的成员 Agent 通过 `packages/runtime/src/composition/agents.ts` 的 `start` 使用 `registration.id` 作为 preset、`registration.setup/owns` 作为装配/所有权验证；Team preset 注册见 `packages/runtime/src/composition/operations.ts:92-94`（`registerPreset(ctx, 'team', ...)`）。`session-access.ts:116` 把 Team tools 通过 `registration.attach(...teamTools...)` 交给 Team reader，`permissions`/`allowed` 进一步控制成员可用工具。

因此真实受管成员不能只把 `sessionGuard.bindManagedSession` 加到现有流程旁边：需要 Team 的一个 managed-mode Agent 装配路径，使用 `dsh-guard-managed-v040`（或由 Guard 公开服务管理的等价受管装配），并在 Agent setup 中先绑定 Team 成员，再让 Guard root 发布固定协作工具。Team 的成员存储和成员权限仍是 Team 的领域数据；Guard 只接收具名协作定义、允许工具和资源租约。

### 2.4 恢复、TTL 和加载顺序

- P5.1 明确要求资源在授权失效后经 Guard 人工 preview/commit 重新开放；Team 重绑只恢复协作工具。Team 必须把“等待用户验证”状态展示给用户。
- `ttlMs` 在 v1.2 仍是可选的；review 建议 P5.2 让 Team 强制设置 TTL/续期或心跳并处理服务失联。Team 的成员记录已有 instance/team/member/role/generation，但仍需要把 Guard binding 的代际、释放、重载和 Guard/Team 加载顺序纳入持久恢复测试。
- 真实 Team 目前各自带执行实现（Team 的 README/architecture 与 `packages/session-guard` 内嵌 Guard 均存在）。P5.2 最小路径应保留原生 Team 模式不动，新增 feature-flagged managed path；移除内嵌实现留到最小接入验收后。

## 3. 建议的最小 P5.2 范围（待用户确认）

在 P5.1 契约不变、原生 Team 模式不回归的前提下：

1. 在 Team 增加 **固定协作目录**：以执行 Agent/session 查找成员 operations 和 allowed；将纯协作操作交给 `sessionGuard.registerCollaborationSet`，并提交每个成员的 `bindManagedSession`（成员身份、generation、allowedTools）。
2. 为受管成员增加一个受信 Team 装配入口，使用受管 Guard preset 和 Guard 资源工具；Team 自己的成员存储、状态机和协作业务不迁移到 Guard。首版不把 effectful `team_shell_ask` 放入 Guard 协作集合，按选项 A 处理。
3. 接入 Guard 的真实资源租约：普通文件/命令通过 Guard 的资源租约和宿主人审批；Team 不能为同一成员另开第二套资源执行器。无 Guard/Guard 服务不可用时保持封闭，不回退到 Team 原生资源工具。
4. 成员绑定时强制 TTL/续期（或明确心跳），Team 卸载释放集合，重绑/重启先封闭，资源恢复经 Guard 人工 preview。
5. 真实宿主/真实 Team 测试：Leader/Member 创建、Guard 读资源与 Team 协作操作、角色允许工具差异、第二会话/跨成员冒用、Team unload/reload、Guard 卸载、两种插件加载顺序、重启恢复、原生 Team 回归。只以固定 Guard 构建 tarball 为输入，Team 测试不导入 Guard 源码；Guard 测试不导入 Team 源码/DB。

## 4. 用户裁决（2026-12-30）

本节原列的是开工前待裁决项；用户独立架构审查已完成并给出以下边界，P5.2 按此执行：

- 采用方案 A：受管协作集先接状态、消息、派工、汇报、结果收取等经效果检查的协作操作；既有 Team 模式保留 `team_shell_ask`；受管模式禁用该工具，后续单独迁移一次性 shell/审批目标/wait_agent 唤醒。需要 limits 或 consumer approval 而当前无法表达时明确拒绝，不能放宽。
- 接受固定协作目录并按宿主 Agent 对象解析成员；生产映射校验 session、实例、团队/成员、代际和当前角色权限；缺失/过期/归属不一致拒绝，不从模型参数取身份，副作用前复核。
- Team 新建团队时显式选择强化模式，开发初期入口默认关闭；模式持久化；关闭开关/卸载/版本不符不能退回普通会话；使用 Guard managed preset 和 setup 绑定，禁止并挂 Team reader/执行层；启动、恢复、重载先封闭。Team 强制有限 TTL、续期、卸载释放集合；资源 revoke 后按协议 close，单纯资源撤权不删除协作资格。
- 恢复必须由用户进入 Guard preview/commit；Team 面板显示等待验证/失联/不兼容原因，不代调或后台自动恢复；NH3 信任作用域已作为独立 P4 增量实现（session 仅当前激活，workspace 仍共享），Team 仍需提示共享范围。
- 验收顺序：固定 Guard tarball、真实 DSH、真实 Team runtime/store、模拟模型，完成 Leader+Member 的派工/反馈/结果/受控读；覆盖角色差异、错误归属、旧代际、同名替换、加载顺序、停用/重启、TTL、在途撤权、普通 Guard 与既有 Team 回归。完整 Web/审批/长任务后续验收。

原待裁决文本保留如下供追溯：

- A 或 B（Team shell 审批/Guard consumer approval 边界），以及 P5.2 是否允许先按 A 以“Team shell 仍仅原生模式”验收；
- 是否接受 Team 将协作工具重构为固定目录并按 Agent 解析 operations；
- 成员受管模式的 feature flag/UI 入口与“资源恢复需人工验证”的呈现方式；
- ~~是否要求 P5.2 同时实现本会话信任作用域（P4 NH3）或把它留到独立 P4 增量~~：用户裁决留独立 P4，现已在 Guard P4 实现；Team 仍需提示共享工作区范围；
- P5.2 真实 Team 接入的验收是否需要完整 Web/Team UI，还是先用固定宿主 + 真实 Team runtime/store 的集成测试。

## 5. 验证状态

- P5.1 已完成本地和 CI 真实宿主验证（PR #19/#20；`p5:unit` 14 项；真实宿主 CI job `p5-managed`）。
- P4 NH2 同 root 双会话与长运行 PTY 回归已补（PR #21；`p4-workspace` CI job）；NH3 信任作用域已实现（session/workspace 显式选择）；H5 等残余仍开放。
- P5.2 没有代码改动，也没有宣称 Team 审批、成员资格传递或双装验收完成。
