# P4 普通会话权限面板（进行中）

P4 目标：在 C 与 P2 已验收的基础上接入右侧「会话权限控制」面板、配置差异确认与持久修改；先完成用户审批，再接入 Officer 进度与接管；配置保存使用预期版本，冲突时重新确认。完整 P4 尚未完成。

## 已完成的首个增量

- Guard 受信激活新增 `trust.details()` / `GuardActivation.details()` / `GuardHostActivation.details(sessionId)`，返回当前受信配置的 `revision`、`preview` 文本与 `digest`。
- 新增只读 owner 路由 `POST /dsh-session-guard/details`；仍使用现有页面同一来源/人类 peer 校验。它只返回已受信配置的预览和修订，不接受写入。
- 现有 Guard 面板在受信状态显示「当前生效权限」及 `revision`，不再只在待确认预览中出现权限文本。此增量不改变信任/确认动作或权限执行。
- `tests/p1/ordinary.mjs` 增加两项面板断言，当前该普通会话回归共 **23 项**通过；P1/P2 单测通过。

## 尚未完成

- 右侧栏 `sidebarRightTabs` 入口和权限面板（当前面板仍是 `conversation.input.dock` 中的既有 Guard 组件）。
- 权限编辑/初始 `.dsh-guard/policy.yaml` 创建；候选策略预检、权限差异展示、明确确认后写入；工作区级保存对受影响会话的提示，以及避免其他会话未经确认扩权。
- 会话级 vs 工作区级的持久修改区分、保存的预期 revision/版本冲突、失败重确认与重启后的行为。
- P2 ask 到 Officer 的用户路由、进度、证据/不确定性展示、真实接管按钮；`guardOfficer` 服务已由 P3 合入但尚未接入普通会话审批。
- 完整 P4 真实 Firefox 回归与独立审查/CI；当前只做 P3 合入与 P4 首增量的开口，不能视为 P4 完成。

## 既有事实与接口

- C 证据：右栏标签、会话 view、owner-only 管理端点及页面能力测试见 [实验 C](../p0/experiment-c.md) 与 `tests/p0/webbundle/client.js`。
- P2 的 host approval 卡片已真实验证（`tests/p2/gate.mjs`）；P3 的 Officer 引擎与 `guardOfficer` 服务见 [P3 Officer](../p3/officer.md)。
- 现有 Guard 路由在 `packages/session-guard/src/routes.ts`，受信状态与预览文本由 `trust.ts`/`preview.ts` 产生。后续写入 API 必须先处理“候选内容预检/差异/确认后写入”和全局 trust store 的并发语义，不能绕过现有确认。
