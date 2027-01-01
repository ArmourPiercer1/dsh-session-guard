# P6 外部插件/MCP 工具策略（普通受限会话）

2026-12-31。本文件只说明宿主的全局插件工具和 MCP 工具；工作区技能在 [skills.md](skills.md) 独立实现。受管 `dsh-guard-managed-v040` 预设目前显式拒绝 `externalTools`。

## 策略语法

```yaml
version: 1
tools:
  read:
    read:
      allow: [allowed]
externalTools:
  p6_extra_000: allow
  p6_extra_001: ask
  p6_extra_002: deny
  mcp__poc0__echo: allow
  mcp__late__echo: allow
```

最多 256 个外部工具条目；每个 MCP server 名称前缀最多 16 个工具。超出限制时策略解析失败并保留诊断，不会静默截断。没有通配符。

- 键必须是 `[A-Za-z0-9_-]{1,64}`，且不能覆盖 Guard 自己控制的 native 工具名；模式只能是 `allow`、`ask`、`deny`。没有通配符。
- 未列出的外部工具默认拒绝。允许列出一个当前尚不存在的工具；它在预览中标为“当前不可用”，不会被发布。失败 MCP 服务的工具属于这种状态。外部工具与 MCP ask 的真实宿主审批卡已由 [approval-card.md](approval-card.md) 覆盖；120 秒超时/Officer 同卡并存仍未覆盖。
- 外部工具的模式是整次调用的模式，Guard 不会把 `read`/`write`/`execute`/路径规则应用到不透明工具，也不会从 MCP 注释推断效果。

## 生效与信任

- 策略身份只包含外部工具的名称和模式。读取时按 **Agent 可见性**枚举宿主工具（`tools.get(name, agent)`），在预览中展示当前可用性/定义摘要；工具定义摘要不是代码来源证明。可用性/摘要不属于策略身份或预览摘要。
- 含 `externalTools` 的策略在每一个新激活都必须由人类重新确认，即使工作区已有匹配的信任行。确认时把当时可用定义 pin 到 binding；运行中外部工具晚到、消失或定义变化只让该工具拒绝（定义对象不一致或无绑定时 `guard`/pre-execute 拒绝），不暂停已确认的 native 工具，也不改变它们的可见集合。晚到的 MCP 工具不会自动发布；重新激活并确认后才会进入新的 binding。
- 同一会话/同一工具的批准卡每 60 秒最多 10 次；第 11 次在出卡前以 `guard approval rate limit reached` 拒绝（fail-closed）。
- 已授权定义被 pin 到当前 Guard binding；`tools/guard` 和 `tools/pre-execute` 检查定义身份、模式和 ask 批准。`allow` 调用直接通过 Guard 的外部门；`ask` 调用经宿主人类审批，Officer 建议不替代人类批准；`deny` 隐藏并在被直接调用时拒绝。Native 工具仍走原有路径级 Guard 检查。
- 只读回退不配置外部工具；Guard 未信任/已失效时外部调用仍被拒绝。H-2 热路径不重新扫描外部工具集合：策略探针/缓存键不包含目录观察，外部定义只在激活绑定时处理；因此 MCP 抖动不会让 native 工具每次调用重编译或整会话暂停。
- 上限：最多 256 个外部工具条目，每个 MCP server 前缀最多 16 个；`skill`、Officer 的 `read_script`/`structured_output` 和 managed 的 `team_*`/`wait_agent` 名称保留给 Guard 自身，不能在 `externalTools` 中覆盖。

## 验证

- 真宿主 `tests/p6/external-policy.mjs`（P4 workspace 固定 DSH 0.3.0-rc.1 宿主 CI job 追加执行，Node 24.22.3）：100 个测试插件工具按 allow/ask/deny 分配；10 个真实 MCP/stdio 服务中 9 个启动（18 工具）、1 个启动失败不拖垮宿主；验证 88 个信任后可见工具、allow、测试替身 `ctx.approval.request` 的 allow/reject 网关契约（不是真实宿主审批卡）、deny、不可用工具、H-A 隐藏全局工具不拖垮会话、pinned 定义消失/被替换只拒绝该工具且 native 和新激活确认后的状态正确、晚挂载后旧激活仍 `trusted` 且 native `read` 继续工作、新激活需要 `needs-review` 确认后才发布晚到工具、managed 预设对含 externalTools 策略暂停且不影响普通会话；含 100 工具热调用 p95 阈值。
- `p1:unit` 13；P1 Firefox 78；P4/H-1 reload、P5 managed、P2 service、外部 PoC 本地回归通过。
- 设计输入：`.artifacts/research/review-current-architecture.md`、`docs/p6/external-tools-poc.md`；本文件不包含技能或 managed 外部工具，技能见 [skills.md](skills.md)。

## 明确未做

- 工作区技能已由 [skills.md](skills.md) 独立接入；本外部工具段仍不包含技能，`skill` 名称保留给 Guard 自有技能工具。
- 已实现同一会话/同一工具的批准频率限制：60 秒窗口内最多 10 次，超出时 fail-closed `guard approval rate limit reached`，不打开第 11 张审批卡；按 server/工具更细的秒级限流、120 秒超时/Officer 同卡并存、更细的外部工具效果展示与远程 session-expiry replay 仍待补齐。外部工具总数/每 MCP server 上限已实现并有单元断言。
- 更细的外部工具效果展示、同连接 `notifications/tools/list_changed` 实时订阅与远程 MCP session-expiry replay；本地 stdio 成功重连、有界耗尽和重连后工具目录变化见 [reconnect.md](reconnect.md)。非本地执行主机的 external allow/ask 均由 [exec-host.md](exec-host.md) 的 fail-closed 规则拒绝。
- 受管 Team 预设的外部工具能力；该预设暂时拒绝 `externalTools`。

## 设计裁决（2026-12-31）

- **H-B**：不因外部目录抖动暂停整个会话。策略身份只含外部工具名称/模式；目录可用性和定义摘要不作为核心信任身份。每次新激活仍需人类确认，确认时 pin 当前定义；运行中晚到/缺失/定义变化的工具只按定义身份拒绝该工具，native 工具继续。
- **H-A**：外部工具是否可用按绑定 Agent 的可见工具计算（`get(name, agent)`），不是仅按宿主根存在性；被其他作用域/限制隐藏的工具只算不可用，不会使 Guard 的可见清单不匹配。
- **受管预设**：当前对含 `externalTools` 的策略 fail-closed（managed 会话暂停/报错），不静默忽略；普通受限会话与 managed 预设边界分开，P5.2/Team 需要独立设计。
- **未关闭**：仅 session 范围确认后在 Guard 重载且策略缺失时，仍有自动 readonly 回退（session 信任按设计不持久化）；已记为 Medium，未在本 PR 解决。
