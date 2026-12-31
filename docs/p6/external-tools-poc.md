# P6 外部工具 / MCP / 工作区技能 PoC

2026-12-31。测试-only，**没有修改 Guard 运行时代码**；目的是在进入产品实现前用真实 DSH 公开接口确认枚举、发布、限制、晚注册、失败 MCP 和技能目录的实际语义。测试入口：[`tests/poc/p6-external-tools.mjs`](../../tests/poc/p6-external-tools.mjs)，夹具在同目录 `plugins/`。

## 场景与结果（固定 DSH 0.3.0-rc.1 宿主，Node 24.22.3）

- 10 个工作区技能放在项目 `.dsh/skills/<name>/SKILL.md`，用 DSH `dsh-skill`、`dsh-skill-filesystem` 和 `dsh-tool-skill` 在宿主根挂载：真实 `ctx.skills.list({cwd})` 返回 10 项，宿主工具目录出现 `skill`。
- 一个测试插件在宿主根注册 100 个普通工具。
- 10 个真实 MCP stdio 服务中 9 个启动并各暴露 2 个工具；第 10 个启动即退出。`failOnStartupError:false` 下挂载不抛出，宿主和 Guard 会话仍创建，失败服务 0 个工具，其他 9 个共 18 个工具。
- 创建 Guard 受限会话后、信任前，`ctx.tools.getAll(agent)` 可见 **127 个工具**：native 6、extra 100、MCP 18、`skill` 1。所有进程/服务仍可用；未观察到工具数量注册上限。模型 schema 上下文规模未测（本测试不发起模型请求）。
- 信任前调用外部工具被 Guard 拒绝（无 live binding）。
- 工作区信任后，当前 Guard 的继承工具限制把 100 个插件工具、18 个 MCP 工具和 `skill` 全部隐藏，只剩所选 native `bash`、`read`；外部调用被拒绝。10 个技能仍在 `ctx.skills` 中。
- 晚注册：信任后新挂载一个 MCP 客户端，其工具没有自动进入当前 Guard 的可见集合（被现有 allow-list 隐藏）。
- Agent-own 工具：在 Agent context 直接注册 `own_probe` 后，**它仍然可见**（`restrict()` 只过滤继承工具），但调用被 Guard 拒绝（`managed read refused`）。这验证了 M4，也说明不能仅靠 `restrict` 隐藏装进 Guard preset 的 `tool-skill`/其他 own 工具。

## 对产品实现的结论

1. **外部工具不能由 Guard 推导副作用**：DSH `ToolDefinition` 没有效果/网络/文件分类；只能按明确允许的工具名做整次调用的 allow/ask/deny。不能用 MCP 的读/写标签替代效果证明，不能通配未来名称，不宣称路径沙箱、网络隔离或代码来源验证。
2. **不要把 MCP/插件安装到 Guard 预设的 isolated group**。它们是宿主全局工具；Guard 只需在现有继承可见性 allow-list 中加入显式授权的名字，并在 `guard`/pre-execute 上做最终拒绝和 ask。PoC 证明宿主全局工具可枚举；是否放行必须来自人类确认的策略。
3. **晚注册需要重新确认**：可用性和工具定义摘要必须进入预览/challenge/trust 绑定；晚到或定义变化的工具不能凭现有信任自动公开。当前 allow-list 隐藏是正确封闭基线，但不能替代显式重确认。
4. **部分 MCP 失败不应让 Guard 会话失效**：失败的服务没有工具即可；产品展示 unavailable 名单；晚到或服务恢复后需重新确认。Guard 无法终止已在别的宿主/插件执行中的调用。
5. **工作区技能需要 Guard 自己的受控装载/按名策略**（或明确的可见但拒绝方案）。`tool-skill` 在 standard preset 内是 preset/own 注册，`restrict()` 隐藏不了；若为了目录而把它放进 Guard preset，必须接受“模型可见但 Guard 拒绝”或用 Guard-owned 工具实现目录/加载和按名 allow/ask/deny。不能声称隐藏了技能工具。
6. **效果范围**：opaque 工具只做整工具模式；`skill` 按名策略需要在 Guard 自己控制的 loader 上检查参数，并明确加载后的其他工具仍受 Guard 约束。

## PoC 未覆盖 / 需要产品 PoC 再查

- `exec.host`（目标宿主调用）是否让当前 Guard 的 pre-execute 跳过；M2。**产品已选定 local-only：非本地 host 对 external/native/skill 均 fail-closed，见 [exec-host.md](exec-host.md)。**
- external/MCP 调用时真实 `tools/pre-execute` 触发与 ask 卡片（当前 `trust()` 只在 Guard 允许的工具上工作）；需要产品级 external ask 测试。
- Skill 目录是否会随 `skill` 工具可见性在真实模型请求中消失/出现；本 PoC 只验证服务目录和工具注册。
- MCP 重连/定义摘要变化/服务崩溃恢复；本 PoC 只覆盖启动失败和晚挂载。
- 100/更多工具的模型 schema 上下文大小、模型工具目录上限和性能；当前只验证注册/枚举。
- 真实 Team managed preset 中 opaque 工具的边界；本 PoC 只跑普通受限会话，且 `sessionGuard` 资源消费者不应自动获得 opaque 工具。
