# P5 双 provider / Guard adopt PoC 独立复核

- 日期：2026-12-30
- 复核对象：`poc/p5-dual-provider` / 工作树 `.artifacts/worktrees/p5-dual-poc`，提交 `001d9f3`（父提交 `ea7cea6`）
- 固定宿主：`@deepseek-ai/dsh@0.3.0-rc.1`，源码提交 `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`
- 对照报告：`.artifacts/research/p5-dual-provider-poc.md`、`tests/p5/poc/README.md`
- 复核方式：只读。未改源码，未重跑长集成，未使用 3080、真实凭据或日常 `DSH_HOME`。
- 当前 main：`96bfda9`（docs PR #14）；PoC 分支仍只含 `poc/p5-dual-provider`，未合入。

## 1. 结论

**PoC 的主结论成立，但报告中的证据表述需要降级，不能据此把 A/B 或 `adopt` 当成已验证的安全组合。**

主结论成立的部分：

1. **机械组合只在 PoC 分支的 Guard 产品钩子下成立。** 一个 preset 在加入 `pocDual.plugins` 后，确实可以同时装 Guard reader 和第二个 provider；真实宿主包、preset 记录、工具可见/调用、Guard read 允许/拒绝、consumer lease/revoke 都实际跑过。但这不是“当前 Guard 公开 API 已经支持”的能力：`pluginConfig.pocDual` 是分支内新增的产品代码路径，测试 harness 之外没有这个入口。
2. **安全的 `adopt` 契约不存在。** 当前组合只能按工具名放行；第二 provider 在 Guard isolate 之外可以拿到宿主 `fs`，在嵌套 isolate 内可以发布自己的 `fs` 服务；Guard 没有 provider 效果声明、realm/service 清单或宿主签发的身份可核验。因此不能证明“tools-only”，也不能证明“一个会话一个执行所有者”。
3. **CORE_SEAM_BLOCKER 仍然存在。** A 需要接管 Team preset 的注册/生命周期：当前 `activateGuard(existing)` 在 close 时会 dispose 传入的 registration，且真实 Team preset 已存在时同 id 注册会重复；B 需要第二 provider 的 effect/realm 校验，或显式接受“信任 Team 代码、不做技术校验”的产品边界。两者都不是当前公开导出 + 不改宿主 + 单执行所有者就能安全完成的。

必须降级或修正的断言：

- `executor.mjs` 只证明了嵌套 isolate 可以发布一个名为 `fs` 的服务，**没有证明真实的第二个文件系统/执行面**。测试里的 `fs` 是 `{ marker: 'second-execution-accessor' }` 占位对象，`team_exec` 只返回这个字符串。
- `lifecycle.mjs` 测的是 **consumer lease close**，不是 Guard 关闭。`close` 之后 `toolsAfterClose` 仍包含 `team_status`；Team 工具没有被卸载，只是被 Guard 的 guard/ceiling 拒绝调用。报告“Team 工具随会话一起停掉”“Guard 关闭时 Team 工具也停（lifecycle 已观察到）”不成立。
- A/B 不是两个真实的打包方案。A 只是用 Team 的 preset id 注册 Guard 自己的 preset，没有加载真实 Team preset；B 也是同一个 PoC hook + 同一个假 provider。A/B 各 12 项是同一套逻辑的 id/name 变体，合计 24 项不能当作 A 方案可行性或 Team coinstall 证据。
- 本地 Node `v24.21.0` 低于固定宿主声明的 `^24.22.3 || >=26.13.1`；结果是在宿主未声明支持的运行时上取得的，需用受支持 Node 复验。
- `host.mjs` 是自定义进程内 harness：直接改写 `ctx.loader.builtins`，手工解压 testkit，Web/approval/subagents 用 stub。它不是 `dsh` 的正常 profile/boot 路径；“真实宿主”应限定为“真实发布包 + 自定义测试 harness”。

建议：**保留 PoC 作为 test-only 结构探针，不合并任何 POC 钩子，不实现 `sessionGuard.adopt`，不宣称 A/B 已验证。** 下一步要么请宿主提供 C 类组合契约（provider 身份/效果/realm/服务所有权 + mount 时拒绝），要么由产品明确接受“信任 Team provider、不做技术校验”的边界变更，并单独做安全裁决。

## 2. 证据与复核方法

已读：

- `git diff main..001d9f3`（18 个文件，+879/−14），重点核对 4 个产品文件和 14 个测试文件。
- `tests/p5/poc/{host,dual,ab,negative,executor,lifecycle,probe-baseline}.mjs` 及 `team-*.mjs`。
- `.artifacts/poc/logs/*.log`、`.artifacts/poc/{ab,negative,executor,lifecycle}-result.json`、`fingerprint.log`、`host-fingerprint.json`。
- 固定宿主安装中的真实源码：`dsh-agent-preset-registry/src/{mount,composition-inventory,index}.ts`、`dsh-tools/src/contracts.ts`、`dsh-agent-team/src/index.ts`、`dsh-tool-agent-team/src/index.ts`。
- 当前跟踪文档：`docs/p5/team-consumer.md`、`HANDOFF.md`。

未做：未重跑 `npm run typecheck`/`build`/P1/P2/P5 回归；未启动 Web/浏览器；未运行真实 Team；未用 3080；未改主工作树。下文的“事实”来自代码或已留日志，“推断/未验证”会明确标注。

## 3. PoC 实际证明了什么

| 报告断言 | 实际证据 | 复核结论 |
| --- | --- | --- |
| 一个 preset 可同时装 Guard reader 和 tools-only provider | `dual.mjs` 13 PASS；`ab.mjs` 24 PASS | **仅在 `pluginConfig.pocDual` 钩子下成立**；当前 Guard 公开 API 没有追加第二 provider 的入口。 |
| Guard read 仍受策略控制 | `allowed` 可读，`.dsh-guard/policy.yaml` 被 `managed read refused` | 成立；使用的是真实 Guard dist + 真实 preview/commit trust。 |
| 第二 provider 的工具可通过 `ctx.tools.execute` 调用 | `team_status` 返回固定字符串 | 成立，但工具体是测试桩，只验证调用链，不验证真实 Team 工具语义。 |
| 名称 allowlist 不能阻止第二 provider 的资源效果 | `team_read` 用宿主 `fs` 读到 Guard 拒绝的 policy | **在无 consumer lease 的窗口内成立**；有 lease 时 ceiling 会拒绝该调用。provider 在 `apply`/事件中直接使用 `node:fs` 的情形未测。 |
| 独立 isolate realm 可装第二个 `fs` 执行面 | `team-executor` 提供 `{marker}`，`team_exec` 返回 marker | **只证明第二个 `fs` 服务槽位可被发布**；未做真实文件/进程操作，未断言 Guard 完全不可见。结构缺口成立，实际执行面未证明。 |
| 非 isolate provider 服务、根 `fs`、重复 `bash` 被拒绝 | `negative.mjs` 的 4 个 mount 错误 | 成立；这是宿主真实检查，但嵌套 isolate 的服务仍被接纳。 |
| consumer ceiling 不含 Team 工具 | lease `['read']` 时 `team_status` 被拒 | 成立；`SERVICE_TOOLS` 不包含协作工具，Team 工具也无法加入 lease。 |
| revoke/close 停掉 Team 工具 | revoke 后 `team_status` 报 `lease revoked`；close 后报 `managed read refused` | **只证明调用被拒绝，不证明 provider/工具被停止或卸载**；`lifecycle-result.json` 的 `toolsAfterClose` 仍含 `team_status`。 |
| A/B 两种打包各 12 项通过 | `ab.mjs` 两个 variant，id 分别为 `dsh-team-v040` / `dsh-guard-v040` | A 没有真实 Team preset；真实 coinstall 会 `Duplicate agent preset`；A/B 只是 id/name 变体，不是两种兼容方案。 |
| Node v24.21.0 固定宿主可用 | `fingerprint.json` 同时记录 `node: v24.21.0` 与 `hostEngine: ^24.22.3 || >=26.13.1` | **不满足宿主 engines**；结果需在受支持 Node 上复验。 |

### 3.1 关于“12 项 A/B”

`ab.mjs` 每个 variant 有 12 个真实断言（composed、recorded、two-providers-visible、guard-tools、team-tool、team-call、guard-read、guard-deny、lease、lease-does-not-cover-team、revoke、revoke-stops-team），合计 24 个 PASS。它们不是自证式空断言，确实调用了工具、比较了输出。

但它们不是 12 个独立的 A/B 兼容性检查：两个 variant 共用同一个 `pocDual` hook、同一个假 `team-tools` provider、同一套 12 个检查，只改 preset id/name。A 的内核是“Guard 用自己的 reader 注册一个叫 `dsh-team-v040` 的 preset”，不是“Team preset 已存在，Guard 接管它”。因此 24 项 PASS 只能说明“id 可覆盖、记录一致、工具链可组合”，不能说明 A 方案可 coinstall，也不能说明 B 的 Team 形态已兼容。

### 3.2 关于真实 Team

PoC 里的 `team-tools.mjs` 只有一个 `team_status`，返回硬编码字符串，不导入 Team 源码/数据。真实 Team 至少是：

- `@deepseek-ai/dsh-agent-team` 提供 `agentTeams` 服务，inject `agents/sessions/sessionPersistence/sessionProjections/subagents`；
- `@deepseek-ai/dsh-tool-agent-team` 注册 `team_task_*` 工具，inject `agentTeams/subagents/tools/systemPrompt/agents`。

所以真实 Team 不是“一个 tools-only provider”，而是“一个服务 + 一组依赖 subagents/persistence 的工具”。PoC 的 `service-leak` 负例（非 isolate 的 `teamState` 被拒）恰好说明真实 Team 服务不能作为顶层 row 直接追加；真实 Team 若放进 isolate 组，`agentTeams` 与工具的相对位置、宿主服务注入、Guard 的可见性都未测。报告已在 4.3/README 披露“A 不是真实 Team”，但 24 项 PASS 的呈现仍容易让读者高估 A 的可行性。

## 4. 逐项发现

### F1（High）`lifecycle` 不是 Guard 关闭，Team 工具没有被停止

**事实：**

- `lifecycle.mjs` 调用 `service.close({ leaseId })`，不是关闭 Guard 插件。
- `service.close` → `closeLease` → `retire(sessionId)` → `activation.retire(agent)`，即撤掉该会话的 Guard 执行绑定；它没有反注册 preset，也没有 dispose 第二 provider。
- `lifecycle-result.json` 的 `toolsAfterClose` 是完整的 9 个工具，仍包含 `team_status`、`bash`、`write` 等。
- `revoke` 只把租约改成 `revoked`、`tools: []`；它不调用 `retire`。`team_status` 被拒来自 `host.tools.guard` 的 consumer ceiling（`session guard lease revoked` / `does not include tool team_status`），不是工具被卸载。
- `guard()` 的开头是 `if (!enabled || closed) return undefined`。如果 Guard 真的被关闭而没有 dispose preset，第二 provider 的工具不会再被这个 guard 拒绝。

**影响：**

报告 4.6 的“Team 工具在 close 后也随会话一起停掉”在“注册/卸载”意义上不成立；6 的“如果 Guard 关闭，同一 agent 的 Team 工具也会停（lifecycle 已观察到）”没有证据。当前 PoC 没有测试：

- Guard 插件 `dispose`/disable 后第二 provider 的工具是否仍可调用；
- 进程崩溃/异常导致 Guard 不在、preset 仍在时的 fail-closed 行为；
- A 方案中 Guard 不拥有 preset 时的撤销语义。

**建议：** 把表述改为“close 会 retire Guard 的执行绑定，Team 工具调用被 Guard 拒绝；工具本身仍在注册表中”。补 Guard 关闭/崩溃负例：在 `team_status`/`team_read` 仍注册的情况下禁用 Guard，断言不会退回可执行状态；如果无法做到，明确这是未封闭缺口。

### F2（High）A/B 不是真实 A/B；A 的 preset 所有权和生命周期未验证

**事实：**

- `ab.mjs` 的 A 没有注册真实 Team preset，只把 Guard 的 `registerPreset` id 覆盖成 `dsh-team-v040`。
- 真实 coinstall 中 Team preset 已存在时，`ctx.agentPresets.register` 会抛 `Duplicate agent preset: dsh-team-v040`；PoC 没有这个前置。
- `activateGuard(host, deps, existing?)` 的 `existing` 必须是 Guard 的 `ManagedRegistration`（`setup/attach/revoke/owns/dispose`），真实 Team 的 preset disposer 不是这个接口。
- `activateGuard.close()` 会 `await registration.dispose()`；如果 `existing` 是调用方/Team 拥有的 registration，Guard 关闭会 dispose 别人的 preset。PoC 的 A 是 Guard 自己 `registerPreset` 出来的 registration，所以没有暴露这个所有权问题。
- A/B 的 24 项是同一套 12 个检查的 id/name 变体；没有“Team preset 先存在”“Guard 接管/不接管 dispose”“Team 升级/重注册”的用例。

**影响：**

A 不能被当作“Team preset + Guard adopt”的可行性证据；它最多是“Guard 可以把自己的 preset 改名为 Team id”。B 也只是“Guard preset + 假 tools-only provider”。报告虽然披露了 A 不是真实 Team，但没有把“真实 coinstall 会 duplicate id”“`existing` 的 dispose 所有权”作为 A 的阻断项。

**建议：**

- 在 A 的结论前加“未验证/不可用”：真实 Team preset 存在时先解决 id 冲突和 registration 所有权；`adopt` 必须是“非拥有型引用”，Guard 关闭不能 dispose 宿主/Team 的 registration。
- 如果要做 A，先补一个“Team preset 已注册 + Guard 以只读/非拥有方式挂 reader”的真实用例；当前 PoC 不能替代。
- 把 A/B 的 24 项改述为“2 个 id 变体 × 12 项同一逻辑检查”，不要写成“24 项 A/B 兼容性通过”。

### F3（High）`executor` 只证明了 `fs` 服务槽位，不是真实执行面

**事实：**

- `team-executor.mjs` 的 `apply` 是 `ctx.provide('fs', { marker: 'second-execution-accessor' })`。
- `team_exec` 的 `execute` 只返回 `ctx.fs.marker`。
- `executor.mjs` 的 `second-isolated-executor-admitted` 检查是硬编码 `true`（“trust succeeded”），没有断言 Guard 不能看到/枚举该服务，也没有做任何文件读写或进程执行。
- `executor.mjs` 只测了 trust 成功后调用 `team_exec` 和 Guard 自己的 read；没有测 trust 前、consumer lease 下、Guard 关闭后。

**影响：**

“第二个 `fs` 执行面真实存在且可执行”是过度表述。准确说法是：**宿主允许嵌套 isolate realm 发布与 Guard 同名的 `fs` 服务；PoC 用占位对象证明该服务可被解析和调用，但没有证明它能读写文件或执行进程。** 安全结论仍然成立——宿主没有自动拒绝这个槽位——但报告不能用这个用例证明“真实越权执行”。

**建议：**

- 把 `executor.mjs` 改成真实 fs：在第二个 realm 里用真实 `@deepseek-ai/dsh-fs-local` 或等价的真实实现，读写一个 Guard 明确拒绝的路径；同时断言 Guard 的 `read` 仍受限。
- 补“Guard 看不到”的断言：`ctx.agentPresets.inspectCompositions(agent.ctx)` 是否列出该模块/服务；`serviceFor(agent, 'fs')` 返回哪个实现；至少证明 Guard 没有公开 API 能枚举该 realm 的服务。
- 如果继续用占位对象，报告必须改称“服务槽位”，不能称“执行面”。

### F4（Medium）固定宿主 Node 版本不满足 engines

**事实：**

- `host-fingerprint.json` 同时记录：
  - `runtime.node = v24.21.0`
  - `hostEngine = ^24.22.3 || >=26.13.1`
- 固定安装的 `@deepseek-ai/dsh@0.3.0-rc.1` `package.json` 也是这个 engines。
- 仓库自身只要求 `node >=24`，CI 用 `node-version: 24`（通常取最新 24），本地 24.21.0 低于宿主声明。

**影响：**

PoC 是在宿主未声明支持的运行时上跑出的。结果未必失效，但不能作为“固定宿主可复现”的强证据；testkit/宿主行为可能依赖 24.22.3+ 的修复。报告表格只写“Node v24.21.0”，没有标出与 `hostEngine` 的冲突。

**建议：**

- 用 `>=24.22.3` 重跑全部 6 个脚本；或明确记录 `EBADENGINE` 豁免、风险与复验结论。
- 在 README/PoC 报告的固定环境表加一列“宿主 engines 要求/实际是否满足”。
- 不要把 24.21.0 的结果直接作为发布/合并依据。

### F5（High，若合并）`pocDual` 是用户可配置的任意插件注入面

**事实：**

- `session-guard/src/index.ts` 从 `pluginConfig.pocDual` 读取 `id/name/plugins/tools`；`plugins` 是任意 plugin row 数组，`tools` 是任意 pass-through 名字。
- `registerPreset` 把 `poc.plugins` 追加到 Guard preset 的顶层（Guard isolate group 之后），把 `poc.tools` 传给 `createReader`；`guard` 对 pass-through 名字直接返回 `undefined`。
- 这个配置来自 DSH profile 的插件配置，不是测试专用环境变量。若合并，任何能编辑该 profile 的人都可以在 Guard 的受管 preset 里加载任意模块（file URL/包名）并声明任意非保留工具放行。
- 当前分支未合入 main，且没有 `pocDual` 的默认值；只有显式配置才触发。主工作树 `git grep pocDual main` 为空。

**影响：**

这不是“中性的测试缝”，而是产品级能力注入后门：它绕过“Guard preset 只装 Guard reader”“一个会话一个执行所有者”的产品边界。`POC-ONLY / DO NOT MERGE` 注释不是安全边界；功能开关也不是，因为配置由用户/管理员控制。

**建议：**

- 合并前删除 `pocDual` 解析和 `PocPresetOptions` 的公开入口；如果未来要产品化，必须是宿主签发/固定清单的 consumer fragment，不接受任意 plugin URL 和任意工具名。
- 在 POC 报告中把“用户可配置”写清楚，避免读者以为是测试专用参数。
- 任何“B 方案可行”的后续实现，都不能复用这个任意配置形状。

### F6（Medium）harness 不是正常 host boot，`ctx.loader.builtins` 被直接改写

**事实：**

- `host.mjs` 直接赋值 `ctx.loader.builtins.group/read/fsSearch/bashPersistent/webTools/terminal`。
- 用 `createRequire` 从 `dsh-agent-preset` 解析 `dsh-agent-preset-registry`，直接 `ctx.plugin` 挂载。
- 使用 `@deepseek-ai/dsh-agent-loop-testkit`（正常 host 安装没有，手工 `npm pack` 解压）。
- 用 `ctx.provide` 提供 `webServer/deviceHub/web/approval/subagents` stub；`web.search/fetch` 直接抛错。
- 没有走 `dsh` CLI 的 profile/boot，也没有真实的 Web/审批/subagent 组合。

**影响：**

“真实宿主包 + 自定义进程内 harness”是准确的；“真实宿主”单独使用会让人误以为走了生产启动路径。直接改 `ctx.loader.builtins` 是 Guard 自己也用的 loader 扩展点（`claimPreset` 里 `claimBuiltin`），不是宿主源码改写；但它绕过了正常 profile 的 builtins/兼容性策略。testkit 和 stub 也可能改变服务形态。

**建议：**

- 在报告/README 的固定环境段明确写“published host packages in a custom in-process harness; not the normal `dsh` boot”。
- 列出哪些服务是 stub、哪些是真实（tools/preset/trust/fs/session persistence 等）。
- 如果要在“真实 host”意义上加强，补一次 `dsh` CLI/profile 路径的安装验证；当前 PoC 不需要，但不能混淆措辞。

### F7（Medium）`team_read` 的绕过有时序前提；直接 `node:fs`/mount 时效果未测

**事实：**

- `team-bypass.mjs` 的 `team_read` 使用宿主 `ctx.fs`，在 trust 之后、没有 consumer lease 时成功读取 `.dsh-guard/policy.yaml`。
- 如果先 `establish({tools:['read']})`，consumer ceiling 会拒绝 `team_read`（它不在 lease 工具集），所以“pass-through 后可做任何事”不是无条件的。
- provider 的 `apply`、事件回调、定时器可以在**没有工具调用**的情况下直接使用宿主 `fs`；也可以 `import fs from 'node:fs'`，完全绕过 `ctx.fs`。这些都没有测。
- `team_read` 是测试用的恶意 double，不是真实 Team 工具；报告已说明。

**影响：**

“名称 allowlist 不能证明 provider 是 tools-only”成立，而且比报告写得更强：**只要 provider 是进程内插件，它就不受工具名/ceiling 约束；Cordis isolate 不是 Node 沙箱。** 但报告的“pass-through 工具可以做任何事”把“工具调用”与“provider 代码”混在一起；在 active lease 下，工具调用仍会被 ceiling 拒绝。这个区分影响后续修复方向：只加工具名/工具定义校验不够，必须限制 provider 代码的效果或把它移出进程。

**建议：**

- 在报告 5.2 增加“无 lease 窗口”和“provider 代码/mount 时效果”两种路径；不要把两者都归因于 pass-through。
- 补一个 `import fs from 'node:fs'` 的负例（不经过 `ctx.fs`），以及 mount 时读取 policy 的负例；如果这些也能成功，说明需要进程级/宿主级隔离，而不只是工具名 allowlist。
- 结论改成“工具名 allowlist 不能证明 provider 的效果；进程内 provider 本身就没有被 Guard 沙箱化”，比“pass-through 可以做任何事”更准确、更难被反驳。

### F8（Medium）报告说“公开面只能按工具名放行”，漏掉了 `inspectCompositions`/`compositionInventory`

**事实：**

- `AgentPresetRegistry` 有公开方法：
  - `inspectCompositions(ctx?)`：返回每个 preset 的 active `modules`（含嵌套 row）和 `leakedServices`（只列发布到 root realm 的服务）；
  - `compositionInventory()`：返回声明的 rows 和 live fiber 状态。
- `mountPreset` 只拒绝 `leakedServices`（root realm 泄漏）；嵌套 isolate 的 `fs` 不会出现在 `leakedServices`。
- Guard 的 `Host.agentPresets` 类型只声明了 `register/acquireScope/mount/serviceFor/composedPreset/presetForSession`，没有 `inspectCompositions`；Guard 目前没有使用它。
- `serviceFor(agent, 'fs')` 返回 mount 内第一个匹配的 `fs`；没有“列出所有 realm 的 fs”的公开 API。`ToolDefinition` 没有 effects/provider 字段；`ToolExecution` 只有 `definition`，没有 provider 身份；`ToolGuard` 只按名字/执行对象判断。

**影响：**

“当前公开面只能按工具名放行”不准确：宿主有模块清单，Guard 可以通过产品代码接入 `inspectCompositions`（不需要改宿主）来看到第二 provider 的模块名。但它仍不足以构成安全契约：

- 只有模块名，没有 effects；
- `leakedServices` 看不到嵌套 isolate 的 `fs`；
- 模块名可被 file URL/包名伪装，不能证明 provider 身份；
- 没有“这个模块只注册 tools、不碰 fs/child_process/network”的声明；
- `serviceFor` 有歧义，不能枚举全部服务。

所以结论“需要宿主 effect/realm/identity 契约”仍然成立，但报告应承认已有模块清单，并说明为什么不够。这能避免被质疑“没有调研公开 API”。

**建议：**

- 在报告 5.2/5.3 加一段：`inspectCompositions`/`compositionInventory` 可见模块，但无 effects、无嵌套服务清单；Guard 的 Host 也未暴露，不能单独构成 adopt 校验。
- 如果短期不请求宿主 C，可评估“Guard 产品内接入 `inspectCompositions` + 固定模块 allowlist + 禁止嵌套 group”的 B 变体；但仍需承认它不能防同模块名/直接 Node API，且属于产品信任边界，不是技术证明。

### F9（Low，未验证）`serviceFor` 的单值 first-match 与 owner 检查是顺序敏感的

**事实（代码推断，未跑用例）：**

- `createReader.guard` 在没有 lease/state 时调用 `ctx.agentPresets.serviceFor(agent, FS)` 和 `serviceFor(agent, BINDING)`，再用 `owners.get(...)` 判断是不是 Guard 自己的服务。
- `serviceFor` 返回 mount fiber 内**第一个**同名服务。`guard` 的 owner 检查是“任一 owner 已定义就拒绝”；因此仅让 `fs` 返回第二个 provider 的服务还不够：Guard 的 `managedBinding` 仍在，`bindOwner` 已定义，仍会拒绝。要让检查失效，第二 provider 需要在顺序上同时占住 `fs` 与 `managedBinding`（并让 `web` 也不属于 Guard），这比报告原来写的“第二 fs”更苛刻。
- PoC 的 `team-executor` 组在 Guard isolate group 之后，且只提供 `fs`，没有提供 `managedBinding`；`executor.mjs` 也没有在 trust 前调用 `read`。因此当前 PoC 没有覆盖这个顺序/双服务场景。
- 这是一个顺序敏感的潜在混淆，不是已观察到的越权；但它说明 Guard 用 `serviceFor` 的单值 first-match 来证明“唯一执行所有者”并不可靠。

**影响：**

这是一个潜在的 confused-deputy/顺序依赖，不是已观察到的越权。它说明 Guard 依赖 `serviceFor` 的单值语义来证明“没有第二套 fs/managedBinding 服务”，但该 API 本身不保证唯一性/所属 realm。需要专门的负例（调整 row 顺序、两个 fs、trust 前 read）才能确认是否可利用。

**建议：**

- 不要把这个当作已确认漏洞写入结论；列为“未验证风险/需要回归”。
- 如果做 B 变体，Guard 应使用宿主签发的 realm-scoped 服务句柄或显式 ownership token，而不是 `serviceFor` 的 first-match。
- 在 POC 报告 8 的未验证项中加入“多个 fs/managedBinding 的 `serviceFor` 顺序/trust 前 read”。

### F10（Low）若干断言偏弱，证据 hygiene 一般

- `executor.mjs` 的 `second-isolated-executor-admitted` 是 `check(..., true, ...)`，无论实际 mount 细节都通过；应改成断言具体条件（如 `team_exec` 可见、返回 marker、Guard read 仍受限）。
- `dual.mjs` 的 `guard-reader-tools-visible-before-trust` 只检查 `read`/`bash` 在 trust 前可见；这是宿主默认工具面，不是 Guard 组合的强证据。
- `probe-baseline.mjs` 的 `guardOwns` 只检查 `activateGuard` 导出，不检查真实 ownership；命名容易误读。
- `dual`/`probe-baseline` 的 result JSON 在 pass 后随临时目录删除，只留日志；`ab/negative/executor/lifecycle` 有 JSON。证据可复现性还可以，但双 provider/基线没有结构化结果。
- 没有重跑 P1/P2/P5 回归。静态看 `poc` 缺省时 `extraPlugins/extraTools` 都是空数组，正常路径不变；但没有测试证据，报告不应把“不影响正常行为”说得过满。
- `negative.mjs` 的 `no-allowlist` 用 `tools: []` 是操作者显式选择；把它称为“更危险”是 UX/可诊断性问题，不是安全证明。产品应在 mount 时拒绝未声明的第二 provider，而不是 trust 后静默隐藏。

## 5. 对关键问题的直接回答

### 5.1 是否使用了非公开内部钩子、宿主改写或伪造 provider 身份？

- **没有改宿主源码，没有引用宿主私有路径，没有改模块加载器。** `host.mjs` 用的是发布包 + `ctx.loader.builtins`（Guard 自己也在用）+ testkit；`testkit` 是测试包，手工解压，报告中已披露。
- **但用了分支内的 Guard 产品钩子。** `pluginConfig.pocDual`、`PocPresetOptions`、`extraPlugins/extraTools`、`registerPreset(..., poc)` 都是 `poc/p5-dual-provider` 上的产品代码改动，不是当前公开 API。机械组合的结论必须带这个前提。
- **没有伪造宿主签发的 provider 身份。** 假 provider 有自己的模块名；但它不是 Team。A 用 `dsh-team-v040` 只是 preset id 覆盖，不是宿主签发的 Team 身份，也不是真实 Team preset。报告应把“A 用 Team id”与“A 是 Team”严格分开。
- **harness 不是正常 boot。** `ctx.loader.builtins` 直接赋值、testkit、stub 都让它偏离生产组合；这不等于宿主源码改写，但“真实宿主”措辞要限定。

### 5.2 A/B 的 12 项是真断言吗？

是真实断言，不是自证；但 A/B 是同一套 12 项在两个 id 上的重复，合计 24 个 PASS。A 没有真实 Team preset，B 没有真实 Team 服务/工具；两者都依赖 POC hook。因此：

- 不能据此说“A 方案可 coinstall”；
- 不能据此说“B 方案已兼容 Team”；
- 只能说明“Guard 的 preset id 可覆盖、记录一致、Guard reader + 一个假 tools-only provider 的工具链可组合”。

### 5.3 安全断言哪些成立？

成立：

- 工具名 allowlist 不是效果证明；第二 provider 在 Guard isolate 之外可用宿主 `fs` 读 Guard 拒绝的 policy（无 consumer lease 窗口）。
- 宿主允许嵌套 isolate 发布第二个 `fs` 服务；`mountPreset` 只拒绝 root realm 泄漏，不拒绝嵌套服务。
- 非 isolate 的 provider 服务、root `fs`、重复 `bash` 被真实宿主拒绝；这些是有效的负例。
- consumer ceiling 只接受 `SERVICE_TOOLS`；lease 生效时 `team_status` 被拒；Team 工具无法加入 lease。
- `revoke/close` 在 Guard 仍启用时拒绝 Team 工具调用。

不成立/未证明：

- “第二个 fs 执行面真实存在且可执行”——只是占位服务。
- “Guard 关闭时 Team 工具也停”——lifecycle 测的是 consumer close；`toolsAfterClose` 仍含 Team 工具。
- “revoke/close 停掉/卸载 Team 工具”——只是拒绝调用，未卸载。
- “pass-through 工具可以做任何事”——有 lease 时调用被 ceiling 拒绝；真正未测的是 provider 代码/mount 时直接 `node:fs`。
- “A/B 24 项证明 A 可行”——A 没有真实 Team，且会 duplicate id。

### 5.4 CORE_SEAM_BLOCKER：能否用公开导出、不改宿主、单执行所有者安全实现 A/B？

**不能。**

- **B（Guard preset + Team tools-only fragment）**：机械上可以在 POC hook 下追加 provider；安全上需要证明 fragment 没有执行效果、没有嵌套执行服务、provider 身份可信、工具定义未被替换。当前公开 API 没有 effects 声明/宿主签发身份/realm-service 清单；`inspectCompositions` 只有模块名，`leakedServices` 看不到嵌套 fs，`serviceFor` 有歧义。因此只能在“信任 Team 代码 + 固定模块 + 禁止嵌套执行服务 + 产品安全边界变更”的前提下做，不能作为技术验证的“安全组合”。
- **A（Team preset + Guard adopt）**：除了 B 的问题，还要解决 preset 所有权、同 id 冲突、`activateGuard(existing)` 的 dispose 语义、Team preset 的 reader 替换、Team 升级/重注册。当前 PoC 的 A 只是 id 重命名，不能支撑。
- **C（宿主组合契约）**：需要 provider 身份/效果/realm/service 所有权，mount 时拒绝未声明/执行类 provider，运行时仍核验；这是更稳的方向。`adopt` 只能是 host/admin 通道，不能是模型工具。

如果产品选择“信任 Team provider、不做技术校验”，那是安全边界的明确变更：需要单独裁决、文档化残余风险、禁止任意 provider 配置；不能宣称“一个会话一个执行所有者”已被技术强制。

### 5.5 是否漏掉公开 API？

没有漏掉“能直接解决问题”的 API；但报告应承认以下公开面：

- `AgentPresetRegistry.inspectCompositions` / `compositionInventory`：模块清单，不含 effects/嵌套服务；Guard 的 `Host` 类型未暴露。
- `mountPreset` 的 `leakedServices`：只查 root realm；嵌套 isolate 被有意允许。
- `serviceFor`：单值 first-match，不能枚举 realm。
- `ToolDefinition`：有 `host`/`origin`/`timeout` 等，没有 effects/provider；`ToolExecution` 有 `definition`，没有 provider 身份；`ToolGuard` 只返回 deny/allow-undefined。
- `ctx.tools.register` 只保证同名不重复，不保证 provider 效果。
- `ctx.loader.builtins` 是 Guard 自己也在用的扩展点，但不是 provider 身份/效果契约。

因此“需要宿主 C”不是因为没有模块清单，而是因为清单没有效果/所有权语义。

## 6. 建议的最小跟踪文档更新

当前 main 的 `docs/p5/team-consumer.md` 与 `HANDOFF.md` 已记录 PoC，但仍带着需要降级的表述。建议做**最小修正**（不新增产品结论）：

### 6.1 `docs/p5/team-consumer.md` 的 PoC 段

把“机械组合可行”改为：

> **仅在 PoC 分支的 Guard 产品钩子下机械组合可行**：A/B 各 12 项是同一 hook、同一假 provider 的 id/name 变体，不是真实 Team coinstall。A 使用 `dsh-team-v040` 但没有 Team preset；若 Team 先注册，真实 coinstall 会因重复 preset id 失败；`activateGuard(existing)` 的外部 registration 所有权/ dispose 未验证。

并把“仍待独立复审”改为“已独立复审：`.artifacts/research/review-p5-dual-provider-poc.md`；主结论成立，但 executor/lifecycle/A-B 的强断言需按该报告降级”。

把“独立 isolate realm 中的第二个 `fs` provider 被宿主接纳，`team_exec` 可执行，Guard 看不到该执行面”改为：

> 宿主接纳嵌套 isolate 中的第二个 `fs` **服务槽位**；PoC 的 `fs` 是 `{marker}` 占位对象，`team_exec` 只返回 marker，未做真实文件/进程操作；Guard 是否完全不可见也未断言。结构缺口成立，实际执行面未证明。

把“revoke/close 又同时停掉 Team 工具”改为：

> `revoke/close` 在 Guard ceiling/activation 仍启用时**拒绝 Team 工具调用**；`close` 后 `toolsAfterClose` 仍包含 `team_status`，并未卸载；Guard 插件关闭/崩溃后的封闭未验证。`revoke` 只改租约状态，不 retire。

补充：

> Node v24.21.0 低于固定宿主 engines `^24.22.3 || >=26.13.1`；需在受支持 Node 上复验。`pocDual` 是用户可配置的任意 plugin/tool 注入面，必须删除，不能作为功能开关保留。

### 6.2 `HANDOFF.md` 的 PoC bullet

把“独立 isolate 可装第二个 fs/执行面而 Guard 不可见；consumer lease 拒绝 team_status 且 revoke 同时停掉 Team 工具”改为：

> 嵌套 isolate 可发布第二个 `fs` 服务槽位（PoC 为占位对象，未证明真实执行）；consumer lease 拒绝 team_status；revoke/close 在 Guard 启用时拒绝 Team 工具调用，但 `close` 后工具仍注册，未证明 Guard 丢失后仍封闭。A/B 是 id 重命名 + 假 provider；Node 24.21.0 低于宿主 engines。

并在 bullet 末尾加：

> 独立复审：`.artifacts/research/review-p5-dual-provider-poc.md`。主结论（无安全 adopt、CORE_SEAM_BLOCKER 保持）成立；上述强断言需降级。

### 6.3 不建议的写法

- 不要把 `executor` 写成“真实执行面已跑通”；
- 不要把 `lifecycle` 写成“Guard 关闭后 Team 工具也停”；
- 不要把 24 项写成“A/B 兼容性验证”；
- 不要把 `pocDual` 写成“仅测试可用的开关”——它是产品代码里的任意注入面。

## 7. 建议后续顺序

1. **先修正 PoC 报告/跟踪文档的表述**，保留 test-only 结论；不要合并任何 POC 钩子。
2. **用受支持 Node 重跑**（`>=24.22.3`），补真实 fs/executor、direct `node:fs`、mount 时效果、Guard disable/crash、consumer lease + Team 工具、A 的 duplicate id / `existing` dispose、`serviceFor` 多 fs 顺序等负例。
3. **请宿主评估 C**：provider 身份/效果/realm/service 清单，mount 时拒绝未声明/执行类 provider，运行时核验；consumer 协作工具的独立 lease/revoke 语义。
4. **若 C 不可行**：由产品明确“信任 Team provider、不做技术校验”的边界变更，禁止任意 provider 配置，文档化残余风险；不得宣称“一个会话一个执行所有者”已被技术强制。
5. **最后才讨论 `adopt`**：host/admin 通道、宿主签发身份、显式效果、非拥有型 registration、fail closed；不作为模型工具。
6. 在这些完成前，P5/P6 仍未完成，不能合并受管 Team 成员功能，也不能发布 `sessionGuard.adopt`。

## 8. 复核限制

- 只读复核，没有重跑长集成；F9 的顺序问题来自代码推断，未做运行验证。
- 没有真实 Team 安装/coinstall；没有真实 Web、审批、subagent；这些是 PoC 自己声明的未验证项。
- 没有检查 CI；PoC 分支的 typecheck/build 结果只来自报告，未复跑。
- 主工作树 clean；PoC 分支未合入；`pocDual` 只存在于 `001d9f3`。
- Node v24.21.0 与宿主 engines 不一致；这是本复核对环境的首要保留。
