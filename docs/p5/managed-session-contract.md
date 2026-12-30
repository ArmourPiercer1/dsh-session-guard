# P5.1 受管会话生产契约（v1.2，提案 + Guard 侧最小实现）

- 状态：**契约已由 PR #18 合入；本分支实现 P5.1 的 Guard 侧最小切片，待独立审查；P5/P6 未完成。** 依据 [Issue #16](https://github.com/ArmourPiercer1/dsh-session-guard/issues/16)、[PR #17](https://github.com/ArmourPiercer1/dsh-session-guard/pull/17) 的 scoped-root 可行性与 2026-12-30 用户裁决（由 Guard 侧设计最小版本化生产契约）。
- 目标：在**不修改宿主、不接纳任意第二 provider、不提供模型可调用的管理入口**的前提下，让 Guard 独占资源执行，Team 提供组织身份与协作工具，并保持 Guard/Team 通过版本化服务协作。
- 不在本阶段：真实 Team 实现（P5.2）、资源硬上限/审批目标/等待唤醒的扩大迁移、P6 发布。旧的双 provider 反例（工具名 allowlist、任意插件/实现注入、通用 adopt）仍然禁止。


## 0. Guard 侧最小实现状态（本分支）

- 实现范围：`sessionGuard` v1.2 的六个受管方法（`registerCollaborationSet`、`bindManagedSession`、`updateManagedSession`、`renewManagedSession`、`releaseManagedSession`、`statusManagedSession`）；受管 preset `dsh-guard-managed-v040`；Agent 级默认封闭 root；固定协作集按定义对象身份发布；资源 lease 与 managed binding 分开撤销；v1.1/P2 行为兼容。
- 默认封闭：Guard 的 `agent/created` 钩子、existing-agent sweep 和 `prepareManaged` 在 Agent 发布前安装空 root；没有 Team bind 的受管 preset Agent 在真实宿主中目录为空（`tests/p5/managed-session.mjs`）。
- 测试服务：`tests/p5/plugins/p5-team-test-service.mjs` 是受信测试 Team 服务，仅调用公开 `sessionGuard`；不导入 Team 源码/DB，不是产品。
- 证据（在 Node v24.22.3、DSH rc.1 `bb6cdc3` 的真实宿主上）：
  - `npm run p5:unit`（`tests/p5/service-contract.test.mjs` + `managed-session.test.mjs`，9 项）通过；
  - `DSH_SOURCE=/path/to/built/deepseek-harness npm run p5:managed`：PASS（managed bind 前默认空、资源 lease 才发布 Guard 资源、resource revoke 保留协作、binding release 清空、未绑定 Agent 默认空、Guard 卸载后不可用）；Runner 检查 Node 24.22.3、DSH `bb6cdc3` 和干净宿主树，详见 `tests/p5/managed-session.sh`；
  - 回归：`npm run typecheck`（44 源文件）、`p1:ordinary` 63/63、`p2:unit`、`p2:service` 26/26、`p2:gate` 31/31、`p3:officer` 55/55（managed 改动合入前/后的受影响命令均通过）。
- 尚未实现/未验证：真实 Team 的 P5.2 接入；Team 插件卸载/失联后的自动关闭（需 Team release/心跳或更强 TTL 策略，当前有显式 release 与 TTL）；重启/两种插件加载顺序；in-flight 调用取消；managed preset 在用户 preset picker 的可见性；资源上限/审批目标/等待唤醒；CI 真实宿主 job（当前为本地可复现脚本，PR CI 跑 p5:unit 与既有阶段）；独立安全审查。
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

  // 由 Team 插件在加载时一次性注册固定协作工具集。
  registerCollaborationSet(request: {
    version: 1
    protocol: 'dsh-agent-team/guard-collaboration'
    tools: readonly GuardCollaborationTool[]  // 固定定义，按对象身份核验；不为每次绑定接受新定义
  }): Promise<GuardServiceResult<{ setId: string; tools: readonly string[] }>>

  // 由 Team 的受信插件在 Agent setup（或恢复）时调用；必须发生在 Agent 发布前。
  bindManagedSession(request: {
    version: 1
    setId: string
    agent: Agent             // 仅用于宿主身份/作用域核验；不进入协议持久化
    scope: HostScope         // Agent setup scope；用于安装默认封闭的工具注册表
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

  renewManagedSession(request: { bindingId: string }): Promise<GuardServiceResult<GuardManagedBindingView>>

  releaseManagedSession(request: { bindingId: string }): Promise<GuardServiceResult<GuardManagedBindingView>>
  statusManagedSession(request: { bindingId: string }): Promise<GuardServiceResult<GuardManagedBindingView>>
}
```

- `GuardCollaborationTool` 至少包含 `{ name, definition, effect: 'collaboration' }`；`definition` 是 Team 的固定工具实现。Guard 在注册时冻结名称/定义对象身份；每 Agent 的绑定只能引用该集合中的定义。名称必须在 Team 协作命名空间（`team_*`/`wait_agent` 等，具体清单由契约版本固定），不能与 Guard 资源工具同名，不能是资源/执行/MCP/外部 provider。
- `registerCollaborationSet` 只接受 `protocol:'dsh-agent-team/guard-collaboration'`、`version:1`；重复 set/同名/与 Guard 工具冲突/缺少 effect 的注册显式失败。它不是通用 provider 注册：一个受管环境只允许一个固定的协作集合，集合在进程期内不可通过用户配置或模型参数扩展。
- `bindManagedSession` 校验：`presetId` 是受管 Team Guard preset；`agent` 与 `scope`、宿主 session、`sessionId` 一致；Agent 尚未被其它绑定占用；`allowedTools ⊆ setId`；`instanceId`/`generation` 形状有界；同一 Agent/session 当前只有一个 managed binding。Guard 不能独立验证 Team 的成员资格/角色，这些由受信 Team 服务负责；Guard 只验证宿主身份、会话/实例/代际的新旧及集合成员身份。Agent 发布前必须完成绑定。
- 新增错误码/结果：`EXPIRED`（含 v1.1 已有）、`GENERATION_CONFLICT`、`BINDING_NOT_FOUND`；不静默降级为普通 Guard 或团队原生工具。

### 2.2 与 v1.1 资源租约的关系

- 资源租约的 `establish/update/revoke/close` 语义保持不变；受管会话也可建立资源租约。
- 资源租约只能控制 Guard 资源工具。在受管会话中：
  - 资源租约有效时，发布该租约 ceiling 与 Guard 策略交集中的资源工具；
  - `revoke`/资源 `close` 只隐藏/停止资源工具，**不删除**有效的 Team 绑定或协作工具；
  - 资源租约过期同样只关闭资源工具；协作资格独立处理。
- Team 绑定失去/过期/释放时，关闭该 Agent 的全部 Guard 与协作工具，并撤销其活动资源租约；不会自动恢复。必须重新 bind 才能重新建立资源租约或发布工具。
- 资源撤销与协作撤销的审计/状态分别返回（binding 与 lease 两个视图），避免把“资源被撤”误报为“团队资格被撤”。

### 2.3 工具根与默认封闭

- 受管 preset 在 Agent 作用域安装一个由 Guard 拥有的**专用工具根注册表**（`tools.setRoot` 语义）。Agent 在绑定验证前看到空目录；不继承普通 Guard preset 的工具目录，也不接受第二 provider 的工具。
- 发布集合只来自：(a) Guard 自己的资源工具（受活动资源租约和策略限制）；(b) 已绑定 Team 集合中被 `allowedTools` 选中的协作定义。其它注册（包括同作用域内同名定义、额外 provider、临时注册）不进入 `get/getAll`，也不能通过同名覆盖执行。
- 目录按**定义对象身份**筛选，不按名称 allowlist；Guard 在执行前再次核对当前 root/定义/绑定，防止发布后替换。
- 受管 preset 的持久 preset id 触发“先封闭”：host 恢复/重连时先让目录为空，再做身份/代际/版本验证；Team 未绑定、Team 插件缺失、协议版本不符、绑定过期或 Guard 失联时保持空目录。只有完成验证并满足资源租约后才发布相应工具。
- 实现必须证明空目录在 Agent **首次发布前**生效，且关闭/释放/卸载时同步清空；使用 DSH 0.3.0-rc.1 已公开的 setRoot/工具管道。若公开接口不能保证发布前封闭，本阶段停止并记录新的 `CORE_SEAM_BLOCKER`，不用修改宿主的方式绕过。

## 3. 生命周期与最小验收

1. Team 插件加载：调用 `registerCollaborationSet` 提交固定协作定义（不依赖模型/用户配置）。
2. 创建受管 Leader/Member：Agent 使用 `dsh-guard-managed-v040`；Team 在 Agent setup 内提交 `bindManagedSession`，绑定 session/instance/generation/team/member/role。
3. Guard 在绑定前保持空目录；绑定后只发布角色允许的协作工具。资源工具仍为空，直到 Team 在 v1.1 建立资源租约。
4. 资源租约 `revoke/close`：只移除资源工具；协作工具仍在，Team 资格仍有效。Team 的 release/过期/版本不符：全部工具清空，资源租约关闭。
5. 重启/恢复：preset id 持久；Guard 先空目录，再由 Team 使用持久成员记录重新绑定；不自动回退。Team/Guard 插件缺失或协议不匹配时保持封闭。
6. 在途调用：绑定/租约/世代失效后，不再发布新工具；已发布调用的执行前检查必须按最新状态拒绝，取消/释放路径不得在失败后回退。
7. 失败矩阵最小覆盖：启动失败、没有 Team 绑定、版本不符、绑定过期、成员/角色改变、跨成员/跨团队冒用、同会话重复绑定、同名工具替换、资源 lease revoke、Team 绑定 revoke、Guard 卸载、Team 卸载、重启恢复、并发更新 revision 冲突。

### P5.1 最小实现/验证

- 先在 Guard 内部实现：
  - `sessionGuard` v1.2 的方法和错误码；
  - `dsh-guard-managed-v040` 注册、默认封闭 Agent 作用域 root、Team 固定协作集注册/发布；
  - 资源 lease 与 managed binding 的独立撤销/关闭；
  - 测试用**受信测试 Team 服务**（不是产品）完成上述生命周期和负例，使用真实固定 DSH 宿主与公开工具管道；
  - 单调时钟（系统时钟回拨/定时器提前）覆盖 TTL；不得把一次测试通过当作 TTL 验收。
- 不实现真实 Team 业务语义、真实持久 Link、审批/等待、硬上限或 PTY 回收；这些留给 P5.2 及以后。
- 真实 Team Leader/Member 最小闭环放在 P5.2：Team 用固定的 Guard 包、持久成员记录、受管 preset、真实协作工具验证，覆盖两种加载顺序、跨成员冒用、卸载/重启与原生回归；真实接入若需要第二执行 provider，停止并记录 seam。

## 4. 安全边界与不做的替代方案

- 禁止：任意 provider 注入、用户可配置的 `pocDual`/`tools` 注入、通用 `sessionGuard.adopt`、模型可调用的 bind/update/release 管理工具、按名称 allowlist 放行未知 provider、用第二 `fs`/进程/终端/Web provider 提供资源能力。
- Team 协作工具的实现是受信 Team 插件的固定代码；宿主不能证明其内部没有调用宿主 fs/进程，这一点沿用同进程受信插件边界（见 [受信边界](../forks.md)）。P5.1 通过版本化集合、定义对象身份、测试与审计约束，不把它当作宿主强制隔离。Team 不得把资源效果藏进协作工具；发现时应改走 Guard 资源租约。
- Guard 不读取 Team DB；Team 不读取 Guard 内部文件；两者只交换本契约规定的版本化数据/对象。受管操作不是模型和用户配置入口。
- TTL 继续使用单调时间源；`expiresAt` 等墙上时间只作展示，不作为过期放行的唯一依据。

## 5. 实现前必须验证/可能调整

- Agent 首次发布前空 root 的安装点、Team Agent setup 与 Guard preset 生命周期的顺序、恢复时的封闭性；
- `tools.setRoot` 对协作工具定义注册/卸载、执行前检查、目录查询的精确行为；
- 资源 lease 的 close/revoke 是否能在保留 managed root/协作工具的同时只撤销资源工具；
- 真实 Team 是否能把其工具定义/持久绑定通过 v1.2 提交，而不引入第二资源 provider；
- 如果上述任一项只能靠修改宿主或第二执行 provider 实现，按 Issue #16 的停止条件记录最小复现和公开契约缺口，不伪造通过。

本提案不改变已合入的 v1.1 兼容性；P5.1 真实实现前不得宣称 P5 或 P6 完成。
