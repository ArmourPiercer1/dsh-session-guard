# P5 Team 消费者

**P5.1 生产契约与最小实现：** [受管会话生产契约 v1.2](managed-session-contract.md)（契约已合入，P5.1 最小实现已通过用户独立架构审查；P5.2 已获准开始；P5/P6 未完成）。PR #17 的 scoped-root 实验是可行性证据，不是生产实现。

**后续审查 · [Issue #16](https://github.com/ArmourPiercer1/dsh-session-guard/issues/16)**　[单预设与 Agent 工具注册表的对照实验](../../tests/p5/scoped-root/README.md)验证了另一种装配方式；PR #18 已将其固定为 v1.2 契约，PR #19 已实现 Guard 侧最小切片。下文的阻塞结论只适用于任意第二 provider 和通用 adopt，不再是 scoped-root 路线的阻塞。P5.2 的真实 Team 集成、P5 产品验收与 P6 发布仍待完成。

**P5.2 准备：** 真实 Team 接入边界、固定工具目录/approval 选项和待用户裁决项见 [P5.2 Team 接入准备](team-integration-readiness.md)。P5.2 尚未实现。

状态：**P5/P6 未完成**。本文记录 2026-12-30 的架构调研、当前已落地的 Guard 协议增量，以及受管模式仍需解决的公开契约缺口。完整只读调研见忽略目录 `.artifacts/research/p5-architecture.md`；Team 应用真实要求见 `docs/plan.md` P5。

## 已落地的第一切片：Guard sessionGuard 协议 v1.1（协议/租约生命周期）

`packages/session-guard/src/service.ts` 在不改变 P2 调用与默认行为的前提下新增：

- `SERVICE_PROTOCOL.minor = 1`；`capabilities` 报告 `transport: in-process`、`visibility: deny-only`、`approval: host`，新增 features `reserve/status/list/lease-ttl/renew/release`。
- `reserve` 为首次 `establish` pin **初始**工具上限、TTL 和不透明 `subject`（仅保存/回显，供消费者写入自己的审计；Guard 无审计 sink，不解释成员角色）；不检查/激活会话；5 分钟未消费被清理，`establish` 必须消费 reservation。后续工具变更仍按 P2 语义走 `update`（允许放宽并递增 revision）；reservation 不是不可放宽的硬上限，硬上限/可见性留给 G2。当前没有取消 reservation 的 API，失败路径需等 5 分钟或先 establish 再 release。
- `establish` 支持 `reservationId`；不传任何新字段时保持 P2 行为。`subject` 只能有界字符串；archive/team/role 不被 Guard 解释为权限。
- `leaseTtlMs` 有界 TTL（1s–24h）：到期判定是**读取/执行路径上的惰性检查**（`expiresAt <= now` 即视为 expired），定时器只作后台退休；过期后清空工具、拒绝调用、不能 renew，并异步请求 Guard 释放激活（retire 失败也不会恢复工具；过期租约必须先 `release`/`close`，否则 `establish` 返回 CONFLICT，然后新建租约/重新 re-arm）。消费者可用 `renew` 在未过期时续期；`release` 与 `close` 当前语义相同，都会 retire Guard 执行绑定并置 closed（顺序重复调用幂等；并发 close/release 时第二个返回 CONFLICT），不影响 P2 的用户策略信任；`status/list` 查询租约。`list` 必填调用方 `consumer`，只返回该消费者的租约；P2 的 leaseId 仍是能力凭证，服务不做调用者认证。
- **明确拒绝**（fail closed，不静默降级）：`limits` 路径/效果上限和 `approval: {kind:'consumer'}` 在当前协议切片返回 `UNAVAILABLE`；`visibility` 仍是 `deny-only`，`reserve` 不隐藏已激活会话的工具。协议类型保留 `pending/decide/subscribe` 可选形状，但服务尚未实现，features 不声称支持。
- `tests/p5/service-contract.test.mjs` 覆盖 P2 兼容、reservation/ttl/status/list/release、非法 subject/TTL、未支持 limits/consumer approval、到期拒绝对话与重建顺序、H1 定时器未跑时的惰性过期、M1 close 竞态；`npm run p5:unit`（6 项）。真实宿主 P5 契约、Team 集成测试尚未加入。

## P5.2 真实 Team 接入（待实现）

- Team 必须在成员 Agent 的 `setup` 阶段（新建与 resume）、安装工具与发布前调用 `bindManagedSession`；Guard 使用 `agent.ctx` 安装 Agent 级 root，Setup 不向 Guard 传 scope。受管 preset 固定为 `dsh-guard-managed-v040`，并在 Team 自己的成员绑定记录中持久化 instance/team/member/role/generation。Guard 默认只发布绑定允许的协作工具；资源工具仍须 Guard 的人工 trust 与资源 lease。
- Team 需要把协作操作交给 Guard 注册（固定定义对象身份），Guard 独占资源执行；Team 不再提供第二套资源工具/执行面。Team 的 setup 必须先完成绑定，再 mount，失联/卸载要释放绑定；跨重启需要重新验证并恢复绑定，不能自动回退。
- 测试只能用固定 Guard 构建物/版本化服务，不导入 Guard 源码；Guard 测试只用测试 Team 服务，不导入 Team 源码/DB。P5.1 的真实 Team 测试服务已在此约束下通过。
- Team 侧的改动与 Guard 证据应分开提交 PR，并在验收时对照旧版 Team ask/wait/tool visibility 行为。
- 仍缺：Team 代码迁移与持久成员绑定、Team 强制 TTL/心跳、重启与双加载顺序、in-flight 取消、managed preset 用户可见性、资源上限/审批目标传递。Team 插件卸载必须调用 `releaseCollaborationSet`；binding/资源 lease 丢失后资源重新开放必须走 Guard 人工 preview/commit，不能由 Team 自动恢复。

## CORE_SEAM_BLOCKER：Team 受管成员与 Guard 执行的所有权

调研已确认一个**当前公开宿主契约的阻塞**，不能用 Guard/Team 内部补丁绕过而不做安全评审：

1. DSH 的 AgentPreset 每个会话只组合一个 preset；`AgentPresetRegistry` 以单一 `composedPreset` 标识。
2. Guard 的 `establish` 只接受 Guard preset 的受管会话（`GuardHostActivation.inspect` 与 `presetMatches`），`Guard` 的 reader/工具只挂在 Guard preset。
3. Team 成员会话是 `dsh-team-v040`，Team 自己的 reader 管理 Team 工具与其资源工具；Team 的既有 coinstall 测试直接断言：
   - `guardActivation.owns(memberAgent)` 为 false；
   - `guardActivation.begin(memberAgent.session.id)` 抛 `/guard preset/`；
   - Guard agent 上没有 `team_status` 等 Team 工具，而 Team member agent 上的资源工具由 Team reader 提供。
   证据位置：Team 仓 `tests/v040/packaging/coinstall.test.mjs:306-309,318-351`。最小复现就是该测试的 coinstall member 场景（Team 源码与 Guard 构建物都已真实安装）。
4. 因而“Team preset 的成员 + Guard 作为资源执行所有者”在现有公开 preset 组合下无法同时存在。可考虑的方向：
   - **A（需安全评审）**：Team preset 保留 Team 工具，增加 Guard 的 adopt/provider 契约，让 Guard 在 Team 会话中接管资源工具；Team 需拆分 tools-only provider，Guard 需证明 adopt 身份不可伪造且仍是唯一执行接入者。
   - **B**：Guard preset + Team tools-only provider；需要改变 Team 成员预设与成员身份/工具装配。
   - **C**：宿主新增多 provider preset 组合公开 API；当前公开契约不支持，属于 `CORE_SEAM_BLOCKER`，需要宿主变更。
   在 A/B 方案的安全评审/补齐 PoC 负例或 C 的宿主 API 进入前，不能在当前 P5 中合并受管 Team 成员功能，也不能宣称“成员资格/审批目标传递/工具可见性”已实现。

## test-only 双 provider / Guard adopt PoC 结果（2026-12-30）

PoC 分支 `poc/p5-dual-provider`（提交 `001d9f3`，未合 main）、报告 `.artifacts/research/p5-dual-provider-poc.md`、独立复核 `.artifacts/research/review-p5-dual-provider-poc.md`；固定宿主 DSH 0.3.0-rc.1。**这是 PoC，不是产品。独立复核确认主结论，但以下强断言已按复核降级/更正。**

- **机械组合仅在 PoC 钩子下可行**：真实宿主中一个 preset 可以同时装 Guard reader 与第二个 tools-only provider。A/B 各 12 项运行通过，但它们只是同一 PoC hook/同一假 provider 的 id/name 变体，**A 没有真实 Team preset**；真实 coinstall 的 Team preset id 会 duplicate；这 24 项不是 24 个独立兼容检查。PoC 的 `pocDual` 是用户可配置的任意 plugin/tool 注入面，**必须删除，不能作为产品开关**。
- **没有安全的 adopt 契约**：
  - 不声明额外工具时，trust 后 Team 工具被 Guard **静默隐藏**，不是 mount 时拒绝；
  - 声明 allowlist 后只按工具名放行；`team_read` 可用宿主 `fs` 读 Guard 拒绝的 `.dsh-guard/policy.yaml`，Guard 的 read 仍被拒。名称 allowlist 不能证明 provider 是 tools-only；
  - 独立 isolate realm 中的第二个 provider 可以发布 `fs` 服务槽位；当前 executor 用例只用了占位 marker，**没有证明真实 fs/执行面**，不能据此断言第二个真实执行面可用；但 host `fs` 可被 pass-through 工具直接使用这一点已由 `team_read` 证明。
  - consumer ceiling 只接受 `SERVICE_TOOLS`：lease 生效时 `team_status` 被拒，revoke/close 又同时停掉 Team 工具。协作工具需要独立租约/效果/撤权语义；lifecycle 用例是 consumer lease close，不是 Guard 关闭，close 后 Team 工具仍在工具集中（未卸载）。
- **结论/需要宿主公开契约**：主结论成立——在只用公开导出、不改宿主且保持单执行所有者的前提下，当前 A/B 都没有安全 adopt 契约。需要宿主侧组合契约：provider 效果/服务清单、mount 时拒绝未声明或带执行服务的 provider，以及带宿主签发身份/realm 的 admin adopt；不应发布模型可调用的 `sessionGuard.adopt`。若要求接受“信任 Team provider 不做技术校验”，这是产品安全边界变更，需要单独裁决。独立复核还指出本地 Node v24.21.0 低于宿主 engines `^24.22.3`；真实 fs/Guard disable/crash/A duplicate id 等负例需在受支持 Node 和真实 Team preset 上补齐后才能重新评估。
- 未验证：真实 Team 宿主/服务/数据库、Team coinstall（现有测试仍期望 Guard/Team 互斥）、跨重启、consumer approval/limits、正式 Web/审批、多成员。即使宿主契约补齐，仍需 P5 验收和 P6 发布。

## 仍需完成（不属于本协议切片）

- Guard：`limits` 与策略 hard 源交集、首次 pin 前工具可见性、consumer 审批队列/决定与 pending/decide/subscribe、真实宿主负例、消费者失联/审批持久化策略。
- Team：原生模式保持不变；受管模式的 preset/provider 组合方案、成员资格与 reviewer 判定迁入 Guard 消费路径、审批目标传递、等待唤醒的 Guard pending 源、失联封闭与恢复、旧 ask/wait/tool visibility 回归。
- 失联只能通过 `release`/TTL 缓解；精确检测、远程认证和跨重启审批/租约恢复不在当前切片。
- P5 的 PR 必须分别到 Guard 与 Team 仓，且不得由 Guard 导入 Team 源码或 Team DB。Team 测试仅以固定 Guard 构建 tarball 为输入。

P4b 已合入；NH3 信任作用域（session/workspace 显式选择）已在独立 P4 增量实现，但 H5（Officer 配置范围/信任可见性）等残余仍在，不能据本文宣称 P4 或 P5/P6 完成。
