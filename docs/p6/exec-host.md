# P6 非本地执行主机与 fail-closed

2026-12-31。运行时修复 + 测试-only 夹具。Guard 管理的调用现在统一只运行在本地执行主机：`tools/pre-execute`/`tools/guard` 对任何 `exec.host` 目标先返回 `guard requires a local execution host`，不创建审批卡也不进入工具体。

## 行为

- **external allow/ask**：即使策略显式 allow，非本地 host 的绑定外部工具也拒绝；ask 模式在出卡前拒绝。绑定测试工具通过公开 `ToolDefinition.host='bound'` + `resolveHost` 跟随 `workingDirectory.host(session)`，证明错误来自 Guard 而不是 host 不可用或 unknown tool。
- **工作区技能**：非本地 host 上已激活的 allow/ask-mode 技能调用拒绝（`guard skills require a local execution host`）；ask-mode 在出卡前拒绝。新激活不会变成 trusted，也不会注册 Guard `skill` 工具。真实 tool-exec-host 组合下本地 allow 技能可加载。
- **native/external/skill under real tool-exec-host**：用真实 DSH `dsh-exec-host` + `dsh-tool-exec-host`（switch style，`allowHostSwitch:false`）在 Guard 之前装载；选中非本地 host 后 `read` 与 bind 的 allow external 都得到同一 Guard 拒绝，且不返回本地 `allowed/data.txt` 或不执行外工具。Guard 自有 `skill` 工具声明 `host:'independent'`，因此不被 switch 派生副本替换；同一组合下本地技能 allow 可成功加载，选中非本地 host 后技能调用得到 `guard skills require a local execution host` 且在出卡前拒绝。本地 read/skill 对照成功；external allow/ask 的本地与远程路径由 `tests/p6/exec-host.mjs` 覆盖。
- **managed collaboration（代码防护，未验收）**：Guard 的受管协作工具早退路径也写有 host-target 拒绝（`LOCAL_HOST_ONLY`）；当前 Team 工具均为 `host:'independent'`，且没有 managed + 真实 tool-exec-host 的端到端断言，不把它声称为已验证门禁。
- **本地行为不变**：本地 `host_probe` allow、`host_probe_ask` ask 与技能 allow 均成功；ask 仍走真实审批桩且仅本地调用产生。

## 验证

新增 P4 workspace job：

- `tests/p6/exec-host.mjs`：bound external allow/ask、ask-mode skill、fresh non-local activation。
- `tests/p6/native-exec-host.mjs`：真实 exec-host registry + switch style 的 native read 负例与本地对照。
- 夹具：`tests/p6/plugins/host-probe.mjs`；`tests/p5/scoped-root/host.mjs` 可选 `toolExecHost`，只在显式测试中装载 DSH exec-host/tool-exec-host。
- `p1:unit` 15、`npm run typecheck`、构建通过。

## 边界与未覆盖

- 非本地 host 由公开 `workspace-root/change` 事件选择并在测试工具/真实 tool-exec-host **switch** 包装下产生 `exec.host`；prefix/parameter 风格未单独验证。未启动真实 SSH/远程 daemon，也不验证远端文件系统、网络、凭据或执行效果。
- 拒绝发生在 Guard 层；非 Guard 管理的普通会话不受此规则约束（Guard 只对自己的 lease/受管 Agent 强制）。没有修改宿主。
- 未覆盖 tool-exec-host **prefix** 风格的具体名称副本；同一 `exec.host` Guard 拒绝路径适用。远程 MCP Streamable HTTP session-expiry replay、120 秒超时/Officer、ask 频率限制、真实 provider schema、P4 H5/P5.2 和独立发布仍是独立门禁。
