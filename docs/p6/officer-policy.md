# P4 H5：自动 ask → Officer 配置进入工作区策略

2027-01-01。分支 `p6/officer-policy`。目标：把自动 ask→Officer 从不可见的 profile 设置迁入工作区策略，使配置范围、信任身份和变化可见，同时保持 Officer 只是建议、宿主审批卡仍是唯一授权。未改 Team，也未改 DSH 宿主或跨仓协议。

## 策略形状

策略顶层新增 `officerAsk`，按**精确工具名**映射到 Officer 设置：

```yaml
version: 1
tools:
  glob:
    read:
      allow: [allowed]
    execute: ask
officerAsk:
  glob:
    allowedPaths: [allowed]
    checkItems: [Check the glob request]
    skills: [review]
    timeoutMs: 30000
```

- `allowedPaths`、`checkItems` 必填且非空；`skills`、`timeoutMs` 可选。
- `officerAsk` 只允许配置**本策略确实会产生 ask 的工具**：native `tools` 中有 `read.ask`/`write.ask`、`execute: ask` 或 `web: ask` 的工具；有 `ask` 技能的 `skill`；`externalTools` 中模式为 `ask` 的外部工具。未知工具、没有 ask 的工具、通配符工具名均被拒绝。
- 没有 `officerAsk` 时默认不自动委托，所有 ask 直接进入宿主审批卡。空映射等价于未配置。
- 上限与旧 profile 设置一致：最多 64 个委托、64 个路径、32 个检查项、64 个技能；`timeoutMs` 为 `[1, 1800000]` 的整数，审查时仍取 `min(timeoutMs, 120s)`（未设置时默认 60s）。

## 校验与最小读取范围

`packages/session-guard/src/config.ts` 在策略编译时校验，预览候选与真实配置走同一条路径：

- `allowedPaths` 必须是具体的、规范的、位于当前工作区内的路径；拒绝通配符、`..`、工作区外路径、`.dsh-guard` 及重复路径。
- 对能读取的 native 委托工具，每条路径必须是该工具在本策略下**无需批准即可读**的 `allow`（`ask`/`deny` 都不算）；因此委托工具自己的 read deny 不会被 Officer 覆盖。
- 对没有 read effect 的委托工具（如只写工具、`skill`、外部工具），每条路径必须至少能被同一策略中某个已选 read 工具以 `allow` 读取。Officer 不会获得当前会话在策略下读不到的路径。
- `checkItems` 必须是非空、有界、无控制字符的字符串列表；`skills` 名称有界且有校验；所有条目进入策略内容摘要和预览摘要。

校验不是把 Officer 当成授权者：`allowedPaths` 只限制 Officer 子 Agent 能读什么，拒绝会 fail-closed；工具是否可执行仍由原有策略与宿主审批决定。

## 预览、信任身份和变化

- `GuardConfig.officerAsk` 进入 `previewConfig` 的“自动 Officer 委托（仅建议）”段，显示工具、读取范围、检查项、技能、超时上限和“仍需宿主审批”说明；未配置时显示“无”。
- `officerAsk` 同时进入预览摘要 payload 和 activation `configIdentity`。策略内容、范围或检查项变化会改变配置/预览摘要，已确认的信任失效并要求重新确认；不会静默沿用旧委托。
- 面板的 Officer 区 `delegatedTools` 取自当前受信 activation 的 `officerAsk`（owner `officer/state` 路由），不再来自静态 profile。

## 运行时解析与审批边界

- profile 级 `officerAsk` 被**明确 fail-closed 忽略**。插件检测到该键时不再创建静态委托，并在 Officer 面板显示 `profile officerAsk is ignored; configure officerAsk in the workspace policy and confirm the change`。旧的 profile 设置不会成为第二套不可见委托路径，也不会静默扩权。
- `askOfficer` 回调在每次 ask 时通过当前 activation 的 `details()` 解析受信配置，只有找到该工具的策略委托才调用 hub；未配置、未受信、配置已变化或 session 已 detach 都返回 `undefined`，回到普通宿主审批卡。
- `officer-hub` 不再持有静态工具表。每次 ask 只使用当次解析出的 delegate；hub 记录 envelope（含 `allowedPaths`、`checkItems`、`skills`、policy/trust revision）、状态、批准/执行回执与用户接管/取消。
- Officer 仍只拿到 P3 的只读工具面与当次 `allowedPaths`；`allowedPaths` 的 policy deny 校验和 P3 子会话读取守卫同时生效。Officer 决定仍是不可信建议，宿主 approval 卡片批准/拒绝才决定执行。用户接管、取消、审查超时和撤权路径保持原语义，不授权工具。
- 人工 Officer 审查仍保留：人类可以在面板自行填写标题、检查项、允许路径和技能，这是人类管理通道，不受自动委托配置限制。

## 验证

- `tests/p1/guard/officer-ask-policy.test.ts`（`npm run p1:unit`）：
  - 策略 `officerAsk` 解析、per-tool 范围、write-only 工具使用会话 read 范围；
  - 通配符/未知/无 ask 工具、空 `allowedPaths`/`checkItems`、工作区外/`.dsh-guard`/通配路径/非 allow 路径、控制字符、非法 timeout、未知字段的拒绝；
  - 策略 `officerAsk` 改动改变预览摘要并使既有 trust 失效，候选与真实读取同路径；
  - 旧 profile `officerAsk` 只产生忽略提示，不产生静态委托；
  - 自动 ask 的用户接管、取消、超时仍是建议性结果，不绕过宿主批准。
- `tests/p1/ordinary.mjs` 真实 Web 宿主/真实 Firefox（本地 **83 项**通过）：
  - 真实策略上的 `officerAsk` 在预览与 `details` 中可见；
  - 自动 glob ask 仍弹出真实宿主审批卡，Officer 建议不能替代用户 Allow/Reject；
  - Officer 子 Agent 尝试读取策略不允许的 secret 文件被拒绝且不泄露内容；
  - profile 旧 `officerAsk`（对 grep）不再产生 Officer 子 Agent，宿主卡仍正常出现；
  - 既有手动 Officer 批准/接管/取消/超时和 H1 authoritative-status 断言继续运行。

## 边界与仍未解决项

- 自动委托只是把**建议性** Officer 审查放进策略可见范围；不是安全自动审批，也没有新增任何授权能力。宿主审批卡缺省/失败仍拒绝。
- `skills` 只是 Officer 读取的技能名列表；实际可用技能仍取决于 P3 `officer.skillsDirectories` 的注册。未注册技能会在 P3 `review` 时 fail-closed。
- 队列、跨进程 registry、120s 审查超时与宿主审批卡并存、ask 限流后的长期行为、Officer 文本展示脱敏仍按原 P4/P6 清单跟踪，不在本增量范围内。ask 频率限制已由 `p6/ask-rate-limit` 在 adapter 侧限制（每 session+tool 每 60s 10 次），但没有与 Officer 审查并发的完整真实宿主证据。
- 人工 Officer 的 `allowedPaths` 仍由人类在面板选择，是显式人类动作；本增量只约束自动 ask 委托。`allowedPaths` 按策略路径字符串校验，P3 在运行时还会对真实路径、符号链接、`.dsh-guard` 和父工作区做检查。
