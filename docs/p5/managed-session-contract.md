# P5.1 受管会话生产契约（v1.2，提案 + Guard 侧最小实现）

- 状态：**契约已由 PR #18 合入，P5.1 已合入 main 并通过用户独立架构审查；P5.2 已获准按固定目录、Guard 独占资源和受管模式禁用 `team_shell_ask` 的方向开始。P5/P6 未完成。** 依据 [Issue #16](https://github.com/ArmourPiercer1/dsh-session-guard/issues/16)、[PR #17](https://github.com/ArmourPiercer1/dsh-session-guard/pull/17) 的 scoped-root 可行性与 2026-12-30 用户裁决（由 Guard 侧设计最小版本化生产契约）。
- 目标：在**不修改宿主、不接纳任意第二 provider、不提供模型可调用的管理入口**的前提下，让 Guard 独占资源执行，Team 提供组织身份与协作工具，并保持 Guard/Team 通过版本化服务协作。
- 不在本阶段：真实 Team 实现（P5.2）、资源硬上限/审批目标/等待唤醒的扩大迁移、P6 发布。旧的双 provider 反例（工具名 allowlist、任意插件/实现注入、通用 adopt）仍然禁止。


## 0. Guard 侧最小实现状态（本分支）

- 实现范围：`sessionGuard` v1.2 的七个受管方法（`registerCollaborationSet`、`releaseCollaborationSet`、`bindManagedSession`、`updateManagedSession`、`renewManagedSession`、`releaseManagedSession`、`statusManagedSession`）；受管 preset `dsh-guard-managed-v040`；固定协作集按定义对象身份发布；资源 lease 与 managed binding 分开撤销；v1.1/P2 行为兼容。
- 默认封闭：受管 preset 激活时由 Guard 的受管 provider 在其作用域安装一个“空目录”gate root；Team 在 Agent setup 中 bind 时，Guard 再通过 `agent.ctx` 安装 Agent 级专用 root。没有 Team bind 的受管 Agent 在 preset mount 后、Agent 发布前目录为空（真实宿主 setup 内探针）；不依赖发布后的 `agent/created` 监听。
- 绑定前置：Team 在 Agent setup 中调用 `bindManagedSession`；Guard 通过 `agent.ctx` 安装 root、注册允许的协作工具，并可在未 mount 时完成 mount。Team 不传 setup scope；Agent 自身语境是唯一作用域依据。
- Team 生命周期：Team 插件卸载时调用 `releaseCollaborationSet`，Guard 关闭该集合的全部 binding/资源 lease 并清除集合，允许 Team 重载后重新注册；显式 `ttlMs` 是失联的兜底，P5.2 Team 必须设置并有续期/心跳策略。
- 资源恢复语义：binding 释放/过期或资源 lease 关闭会 retire Guard 运行时信任入口；重新绑定只恢复协作资格，资源工具必须由人通过 Guard 管理通道重新 preview/commit（若工作区策略仍被信任，preview 可直接返回 trusted 并重新 arm，不依赖 Team 自动开权）。
- 测试服务：`tests/p5/plugins/p5-team-test-service.mjs` 是受信测试 Team 服务，仅调用公开 `sessionGuard`；插件卸载时释放集合，不导入 Team 源码/DB，不是产品。
- 证据（在 Node v24.22.3、DSH rc.1 `bb6cdc3` 的真实宿主上）：
  - `npm run p5:unit`（`service-contract.test.mjs` + `managed-session.test.mjs`，19 项）通过；覆盖 set release/重注册、绑定前资源拒绝、并发 bind、set release 与 mount 并发、TTL 墙钟回拨/提前 timer、真实 wall `expiresAt`、P2 update 不续 TTL，以及独立审查追加的三项生命周期回归：update 不得推进代际、释放/过期/集合重载后旧代际不可租用、租约只归属当前 binding、协作工具反复增删和失败回滚。P2 TTL 与 H1 惰性过期测试改用注入时钟，移除了墙钟等待造成的偶发失败；真实宿主 `p5:managed` 增加了 managed binding TTL 到期后隐藏工具与拒绝调用的用例。资源发布路径另加 binding 归属复核作为纵深防御。
  - `DSH_SOURCE=/path/to/built/deepseek-harness npm run p5:managed` 或 `npm run p5:managed:p0`：PASS（发布前 gate root、未绑定默认空、bind 后协作、资源 lease 才发布资源、resource revoke、release、live rebind 在人重新确认前保持资源关闭、旧 released binding 不返回新租约、协作工具增删重加后 read 仍可用、managed binding TTL 真实到期后目录清空、普通 Guard + 受管 Agent 同宿主无交叉、Team unload/reload 关闭并释放活动资源 lease、Guard 卸载后不可用）；源检出 Runner 检查 Node 24.22.3、DSH `bb6cdc3` 和干净宿主树；`p5:managed:p0` 使用 `tests/p5/host/` 固定的 DSH 0.3.0-rc.1 包与 testkit，不依赖源检出，并已加入工程 CI（`p5-managed` job）。
  - 回归命令见 PR #19 CI；本地已跑 `typecheck` 44 文件、`p1:ordinary` 63/63、`p2:unit`、`p2:service` 26/26、`p2:gate` 31/31、`p3:officer` 55/55；后续 hardening PR 与 CI 复核 N1（set release 并发 bind）和 P2 update TTL 语义。
- 尚未实现/未验证（P5.2 进行条件）：真实 Team 的接入与固定定义按 Agent 路由；Team 强制 TTL/心跳（当前显式 release 与 TTL 可用，但无自动服务消失检测）；受管模式明确禁用 `team_shell_ask`，后续单独迁移审批能力；重启/两种插件加载顺序的完整自动恢复；in-flight 已执行调用取消；managed preset 在用户 preset picker 的可见性；资源上限/审批目标/等待唤醒；完整 Web 验收。
## 1. 术语与边界

- **受管会话**：Team 的一个 Leader/Member 的宿主 Agent，使用独立的 Guard 受管 Team preset：`dsh-guard-managed-v040`。该 preset id 是持久化的“受管模式”标记；普通 Guard 会话仍用 `dsh-guard-v040`，行为不变。
- **Team 持久绑定**：Team 的耐久记录（团队/成员/实例/角色/代际等），由 Team 的受信插件在 Agent setup/恢复时通过公开 `sessionGuard` 服务提交。Guard 只保存必要的内存绑定与不透明标签，不读取 Team DB，不导入 Team 源码/构建物。
- **协作工具**：Team 负责业务语义与实现的固定工具集。Guard 负责把该固定集接入受管会话、校验身份、按角色发布/收回。它们不得拥有宿主文件/进程/Web/网络资源效果；需要这些效果的操作必须走 Guard 的资源租约（v1.1），不能放进协作集合。
- **资源工具**：Guard 自己的 `read/write/edit/grep/glob/bash/web_search/web_fetch`。只有 Guard 的 v1.1 资源租约可开放；Team 不得提供第二套资源执行实现。
- **默认封闭**：受管 Team preset 的 Agent 在身份绑定和资源租约验证前不发布任何工具。失去 Guard、Team、身份绑定或权限租约时关闭工具，不回退到 Team 原生执行或普通 Guard 会话。

## 2. `sessionGuard` v1.2

协议仍为 `dsh-session-guard`，`major: 1, minor: 2`。v1.1 的方法/字段/行为保持兼容；v1.1 消费者只检查 major，不被迫使用新方法。新能力通过 `capabilities().features` 声明，不以“方法存在”代替特性探测。

### 2.1 新增服务方法

以下方法均是 **Cordis 插件服务接口**，只供受信插件调用，不是模型工具、不注册工具定义、不写入模型上下文。调用者不能是模型；模型也无法通过工具参数声明身份。

```ts
interface GuardSessionServiceV12 {
  protocol: { name: 'dsh-session-guard'; major: 1; minor: 2 }

  // 由 Team 插件在加载时一次性注册固定协作工具集；卸载时调用 releaseCollaborationSet。
  registerCollaborationSet(request: {
    version: 1
    protocol: 'dsh-agent-team/guard-collaboration'
    tools: readonly GuardCollaborationTool[]  // 固定定义，按对象身份核验；不为每次绑定接受新定义
  }): Promise<GuardServiceResult<{ setId: string; tools: readonly string[] }>>

  releaseCollaborationSet(request: { setId: string }): Promise<GuardServiceResult<{
    setId: string; releasedBindings: readonly string[]
  }>> // Team 卸载/重载：关闭该集合的全部绑定、协作工具和资源 lease，并清除集合

  // 由 Team 的受信插件在 Agent setup（新建/恢复）中调用；Guard 使用 agent.ctx 安装 root。
  bindManagedSession(request: {
    version: 1
    setId: string
    agent: Agent             // 宿主 Agent 身份；Guard 用其 ctx 安装 Agent 级 root
    presetId: 'dsh-guard-managed-v040'
    sessionId: string
    hostId?: string
    instanceId: string       // Team 耐久实例标识
    generation: number       // 当前运行代际；变化必须重新绑定
    teamId: string
    memberId: string
    role: string             // 不透明；Team 决定允许协作工具
    allowedTools: readonly string[] // setId 的子集；不能添加其它工具
    ttlMs?: number           // 可选的有界存活期；到期自动封闭
  }): Promise<GuardServiceResult<GuardManagedBindingView>>

  updateManagedSession(request: {
    leaseId?: string; bindingId: string; expectedRevision: number
    generation?: number; role?: string; allowedTools?: readonly string[]
    ttlMs?: number | null
  }): Promise<GuardServiceResult<GuardManagedBindingView>>
  // generation 只能等于当前代际；要换代必须 releaseManagedSession 后用更高
  // generation 重新 bind。leaseId 只能是当前 binding 自己的资源租约。

  renewManagedSession(request: { bindingId: string }): Promise<GuardServiceResult<GuardManagedBindingView>>

  releaseManagedSession(request: { bindingId: string }): Promise<GuardServiceResult<GuardManagedBindingView>>
  statusManagedSession(request: { bindingId: string }): Promise<GuardServiceResult<GuardManagedBindingView>>
}
```

- `GuardCollaborationTool` 至少包含 `{ name, definition, effect: 'collaboration' }`；`definition` 是 Team 的固定工具实现。Guard 在注册时冻结名称/定义对象身份；每 Agent 的绑定只能引用该集合中的定义。名称必须在 Team 协作命名空间（`team_*`/`wait_agent` 等，具体清单由契约版本固定），不能与 Guard 资源工具同名，不能是资源/执行/MCP/外部 provider。
- `registerCollaborationSet` 只接受 `protocol:'dsh-agent-team/guard-collaboration'`、`version:1`；重复 set/同名/与 Guard 工具冲突/缺少 effect 的注册显式失败。它不是通用 provider 注册：一个受管环境只允许一个固定的协作集合，集合在进程期内不可通过用户配置或模型参数扩展。`releaseCollaborationSet` 是唯一的替换前置步骤，并强制关闭该集合的所有绑定。
- `bindManagedSession` 校验：`presetId` 是受管 Team Guard preset；`agent` 与宿主 session、`sessionId` 一致；Agent 尚未被其它绑定占用；`allowedTools ⊆ setId`；`instanceId`/`generation` 形状有界；同一 Agent/session 当前只有一个 managed binding；Agent 已处于受管 preset 或有可 mount 的受管 preset。mount await 后重新核对当前 set 与 binding/generation；若集合在 mount 期间已 `releaseCollaborationSet`，本次 bind 失败并清理注册的协作工具。Guard 不接收/信任 Team 传入的 setup scope，作用域只来自 `agent.ctx`。Guard 不能独立验证 Team 的成员资格/角色，这些由受信 Team 服务负责；Guard 只验证宿主身份、会话/实例/代际的新旧及集合成员身份。新建/恢复均应在 Agent setup 中完成绑定（发布前）；已发布 Agent 的 live rebind 只作为恢复路径，且不得自动打开资源。
- `updateManagedSession` 不允许改变 generation；要换代必须 `releaseManagedSession` 后用更高 generation 重新 bind。`allowedTools` 的增删只保留当前快照里有效的注册；新增失败回滚且不影响旧快照，移除后再加入必须重新注册并实际可用。`leaseId` 只能是当前 binding 自己的资源 lease。
- 新增错误码/结果：`EXPIRED`（含 v1.1 已有）、`GENERATION_CONFLICT`、`BINDING_NOT_FOUND`；不静默降级为普通 Guard 或团队原生工具。

### 2.2 与 v1.1 资源租约的关系

- 资源租约的 `establish/update/revoke/close` 语义保持不变；受管会话也可建立资源租约。
- 资源租约只能控制 Guard 资源工具。在受管会话中：
  - 资源租约有效时，发布该租约 ceiling 与 Guard 策略交集中的资源工具；
  - `revoke`/资源 `close` 只隐藏/停止资源工具，**不删除**有效的 Team 绑定或协作工具；
  - 资源租约过期同样只关闭资源工具；协作资格独立处理。
- Team 绑定失去/过期/释放时，关闭该 Agent 的全部 Guard 与协作工具，并撤销其活动资源租约；不会自动恢复。必须重新 bind 才能恢复协作资格。generation 只增不减：释放/过期/集合重载后旧代际不能重新 bind；绑定视图（含 released/expired）只能携带该 binding 自己的资源租约，旧/非当前 binding 不得带出后继租约。`release/update/renew/status` 及 bind 返回视图统一使用这一归属规则。
- **资源恢复需人验证**：binding 失去/过期或资源 lease 关闭会撤掉 Guard 运行时信任入口；live rebind 只恢复协作工具。新的资源 lease 必须经 Guard 的人工管理通道 preview/commit 重新 arm（若工作区策略仍被信任，preview 可能直接返回 `trusted`；它不是 Team 可自动调用的入口）。P5.2 必须把这一“等待用户验证”状态反馈给用户。
- 资源撤销与协作撤销的审计/状态分别返回（binding 与 lease 两个视图），避免把“资源被撤”误报为“团队资格被撤”。

### 2.3 工具根与默认封闭

- 受管 preset 在激活时由 Guard 的受管 provider 在 preset 作用域安装一个**默认空 gate root**；Team 在 Agent setup 中 bind 时，Guard 再通过 `agent.ctx` 安装 **Agent 级专用工具根注册表**（`tools.setRoot` 语义）。Agent 在绑定验证前看到空目录；不继承普通 Guard preset 的工具目录，也不接受第二 provider 的工具。Team 未调用 bind 时，gate root 已在 preset mount 完成后生效；`toolsOf` 在 Agent 发布前的 setup 探针中为空。
- 发布集合只来自：(a) Guard 自己的资源工具（受活动资源租约和策略限制）；(b) 已绑定 Team 集合中被 `allowedTools` 选中的协作定义。其它注册（包括同作用域内同名定义、额外 provider、临时注册）不进入 `get/getAll`，也不能通过同名覆盖执行。
- 目录按**定义对象身份**筛选，不按名称 allowlist；Guard 的 managed consumer ceiling 和 reader guard 在执行前再次核对当前绑定、协作对象身份和当前已发布的资源集合，防止发布后替换。
- 受管 preset 的持久 preset id 触发“先封闭”：host 恢复/重连时先让目录为空，再做身份/代际/版本验证；Team 未绑定、协议版本不符、绑定过期或 Guard 失联时保持空目录。Team 插件卸载由 Team 调用 `releaseCollaborationSet` 关闭并清除集合；进程内硬崩溃只能由显式 TTL/续期（P5.2）加上 Guard/Team 同进程卸载清理兜底，Guard 不能在没有 TTL 时凭空检测一个同进程插件“消失”。
- 实现已验证空目录在 Agent **首次发布前**生效（真实宿主 setup 内 mount 后探针），且关闭/释放/卸载时清空；使用 DSH 0.3.0-rc.1 已公开的 setRoot/工具管道。若公开接口不能保证发布前封闭，本阶段停止并记录新的 `CORE_SEAM_BLOCKER`，不用修改宿主的方式绕过。

## 3. 生命周期与最小验收

1. Team 插件加载：调用 `registerCollaborationSet` 提交固定协作定义（不依赖模型/用户配置）。
2. 创建受管 Leader/Member：Agent 使用 `dsh-guard-managed-v040`；Team 在 Agent setup 内提交 `bindManagedSession`，绑定 session/instance/generation/team/member/role。
3. Guard 在绑定前保持空目录；绑定后只发布角色允许的协作工具。资源工具仍为空，直到 Team 在 v1.1 建立资源租约。
4. 资源租约 `revoke/close`：只移除资源工具；协作工具仍在，Team 资格仍有效。Team 的 release/过期/版本不符：全部工具清空，资源租约关闭。
5. 重启/恢复：preset id 持久；Guard 先空目录，再由 Team 在 Agent setup/resume 中重新绑定；已发布 Agent 的恢复重绑只恢复协作，资源需要人工 preview/commit 重新 arm；不自动回退。Team/Guard 插件缺失或协议不匹配时保持封闭。Team 卸载必须调用 releaseCollaborationSet；P5.2 必须设置 TTL/续期作为失联兜底。
6. 在途调用：绑定/租约/世代失效后，不再发布新工具；已发布调用的执行前检查必须按最新状态拒绝，取消/释放路径不得在失败后回退。已经进入执行的 bash/子进程取消需要 P5.2 用 Guard 现有回收能力补齐验证；P5.1 只覆盖 root/ceiling 的执行前拒绝。
7. 失败矩阵最小覆盖：启动失败、没有 Team 绑定、版本不符、绑定过期、成员/角色改变、跨成员/跨团队冒用、同会话重复绑定、同名工具替换、资源 lease revoke、Team 绑定 revoke、Guard 卸载、Team 卸载、重启恢复、并发更新 revision 冲突。P5.1 已覆盖的负例见 §0；跨成员/团队、崩溃重启、in-flight 子进程取消留待 P5.2。

### P5.1 最小实现/验证

- 先在 Guard 内部实现：
  - `sessionGuard` v1.2 的方法和错误码；
  - `dsh-guard-managed-v040` 注册、默认封闭 Agent 作用域 root、Team 固定协作集注册/发布；
  - 资源 lease 与 managed binding 的独立撤销/关闭；
  - 测试用**受信测试 Team 服务**（不是产品）完成上述生命周期和负例，使用真实固定 DSH 宿主与公开工具管道；
  - 单调时钟（系统时钟回拨/定时器提前）覆盖 TTL；P5.1 已覆盖 managed TTL 的 fake clock、墙钟来回拨动、提前 timer、真实宿主 Team unload/reload；P5.2 仍需真实 Team 续期/心跳验收。
- 不实现真实 Team 业务语义、真实持久 Link、审批/等待、硬上限或 PTY 回收；这些留给 P5.2 及以后。
- 真实 Team Leader/Member 最小闭环放在 P5.2：Team 用固定的 Guard 包、持久成员记录、受管 preset、真实协作工具验证，覆盖两种加载顺序、跨成员冒用、卸载/重启与原生回归；真实接入若需要第二执行 provider，停止并记录 seam。

## 4. 安全边界与不做的替代方案

- 禁止：任意 provider 注入、用户可配置的 `pocDual`/`tools` 注入、通用 `sessionGuard.adopt`、模型可调用的 bind/update/release 管理工具、按名称 allowlist 放行未知 provider、用第二 `fs`/进程/终端/Web provider 提供资源能力。
- Team 协作工具的实现是受信 Team 插件的固定代码；宿主不能证明其内部没有调用宿主 fs/进程，这一点沿用同进程受信插件边界（见 [受信边界](../forks.md)）。P5.1 通过版本化集合、定义对象身份、测试与审计约束，不把它当作宿主强制隔离。Team 不得把资源效果藏进协作工具；发现时应改走 Guard 资源租约。
- Guard 不读取 Team DB；Team 不读取 Guard 内部文件；两者只交换本契约规定的版本化数据/对象。受管操作不是模型和用户配置入口。
- TTL 继续使用单调时间源；`expiresAt` 等墙上时间只作展示，不作为过期放行的唯一依据。

## 5. P5.1 已验证 / P5.2 仍需验证

已验证：
- Agent 首次发布前空 root：preset 激活时 gate root + Team setup bind 的 Agent 级 root；真实宿主 setup 内探针为空；
- `tools.setRoot` 对协作工具定义注册/卸载、执行前 managed ceiling、目录查询与普通/受管 preset 同宿主隔离；
- 资源 lease 的 revoke/close 只撤销资源，协作工具在 binding 有效时保留；Team/Guard 卸载不产生原生回退；
- Team 插件卸载/重载的 set release 与资源 lease 关闭；live rebind 后资源必须经人工 preview 才能重新 arm。

P5.2 仍需验证：
- 真实 Team 的 setup/resume 绑定、持久成员记录、两种加载顺序、重启与自动恢复（资源保持“等待人工验证”而不是自动开权）；
- Team 强制 TTL/心跳、真实 in-flight bash/子进程回收与取消、跨成员/跨团队冒用；
- managed preset 在用户 preset picker 中的处理、资源的硬上限/审批目标/等待唤醒；
- 如果上述任一项只能靠修改宿主或第二执行 provider 实现，按 Issue #16 的停止条件记录最小复现和公开契约缺口，不伪造通过。

P5.1 实现不改变已合入的 v1.1 兼容性；P5.1 完成也不等于 P5 或 P6 完成。

本提案不改变已合入的 v1.1 兼容性；P5.1 真实实现前不得宣称 P5 或 P6 完成。
