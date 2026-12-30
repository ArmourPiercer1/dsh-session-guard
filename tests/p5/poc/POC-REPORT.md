# P5 双 Provider 共存与 Guard adopt PoC

- 日期：2026-12-30
- 分支/工作树：`poc/p5-dual-provider` / `.artifacts/worktrees/p5-dual-poc`
- PoC 提交：`001d9f3`（仅分支，不合并）
- 状态：test-only PoC 完成；**未完成 P5/P6，不得据此宣称可合并**
- 固定宿主：`@deepseek-ai/dsh@0.3.0-rc.1`，源码提交 `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`

## 1. 摘要

本 PoC 只回答一个问题：在真实 DSH 宿主里，一个会话能否同时看到 Guard 的受控工具和第二个“只提供协作工具”的 provider，并让 Guard 继续作为执行与撤权入口。

结论是两句话：

1. **机械组合可行。** 一个 preset 可以同时装 Guard reader 和第二个 tools-only provider；真实宿主、preset 记录、工具可见/可调用、Guard read 允许/拒绝、consumer lease/revoke 都跑通了。
2. **安全的 `adopt` 契约还不存在。** 当前公开面只能按“工具名”放行。名字相同不代表效果相同：同一会话里的第二个 provider 可以用宿主 `fs` 读 Guard 明确拒绝的 `.dsh-guard/policy.yaml`；也可以在独立 isolate realm 里提供第二个 `fs` 并执行工具，而 Guard 看不到这个执行面。因此现在不能把“双 provider 共存”当成已验证的安全组合。

推荐的下一步不是直接发布 `sessionGuard.adopt`，而是先定义 **host-side 组合契约 + provider 效果声明**，由 Guard 在组合入口拒绝第二执行面；`adopt` 最多作为人类/宿主管理通道，不能是模型可调用的普通工具。

## 2. 固定环境与隔离

| 项 | 值 |
| --- | --- |
| DSH 版本 | `0.3.0-rc.1` |
| 宿主源码提交 | `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87` |
| 宿主安装 | `tests/homes/p0/install`（ignored，由 `npm run p0:install` 生成） |
| Node | `v24.21.0` |
| 包数 | 391（正常 390 + 手工解压的 testkit） |
| lock SHA-256 | `e290539aed8e5ffb702e5401bc75044ff42c2c8bb46dd9856d9d91b6bbe8f592` |
| `dsh` bin SHA-256 | `d35e3bd512c438ff509e4b0d0a39fc63d07076d340ea9d6a2a848c3a7c7e74ce` |

约束遵守情况：

- 宿主源码只读；所有产品钩子只在 PoC 分支，且标了 `POC-ONLY / DO NOT MERGE`。
- 未导入 Team 源码、构建产物或数据库；第二个 provider 是 `tests/p5/poc/team-tools.mjs` 里的假 tools-only provider。
- 未使用 3080、真实凭据或日常 `DSH_HOME`。每个用例生成独立的 `tests/homes/p5/poc/<label>-.../`，退出时删除。
- 未开 TCP 端口，未使用浏览器。Web、审批、subagents 用 in-process stub，不执行真实 Web/审批。
- Guard 主工作树未改动。

## 3. PoC 形状

### 3.1 产品钩子（仅分支）

为了让一个 preset 同时包含 Guard reader 和第二个 provider，做了最小、可丢弃的改动：

- `packages/dsh-adapter/src/preset.ts`
  - `PocPresetOptions = { id?, name?, plugins?, tools? }`
  - `presetDefinition(..., extraPlugins = [])`：在 Guard 的 isolate group 之后追加额外 plugin row。
  - `registerPreset(..., poc?)`：可覆盖 preset id/name；拒绝额外工具与 Guard 保留工具名重叠；把 `extraTools` 传给 `createReader`。
- `packages/dsh-adapter/src/tools.ts`
  - `createReader(..., extraTools = [])`
  - `visibleMatches` 的 expected 集合加入 `extraTools`
  - `guard` 对声明为 pass-through 的工具返回 `undefined`
  - `activate` 的 restrict/visible expected 加入 `extraTools`
- `packages/dsh-adapter/src/visibility.ts`
  - `visibleMatches(..., creating = false, extraTools = [])`
- `packages/session-guard/src/index.ts`
  - `start()` 解析 `pluginConfig.pocDual = { id, name?, plugins, tools }`
  - 有该配置时调用 `registerPreset(..., poc)`，并把 registration 传给 `activateGuard`

这些改动没有进入 `main`，也不应进入产品。

### 3.2 测试 harness

`tests/p5/poc/host.mjs` 在进程内挂载真实宿主包：

- `@deepseek-ai/cordis`、loader、agent-preset-registry、session-persistence-jsonl、storage、workspace、agent-loop-testkit；
- 从 `.artifacts/poc/build/guard-*` 加载真实 Guard dist；
- 用真实 Guard preview/commit 路由完成 trust；
- 用真实 `ctx.tools.execute` 调用工具。

`tests/homes/p0/install` 里的 `dsh-agent-loop-testkit` 不在正常宿主安装中。复现时需手工 `npm pack` 后解压到隔离安装（见 `tests/p5/poc/README.md`）。

## 4. 结果

所有命令在最终 build 后重跑，6 个脚本均 `exit 0`，无 `FAIL`。日志在 `.artifacts/poc/logs/`，结果 JSON 在 `.artifacts/poc/`。

### 4.1 真实 Guard 基线 `probe-baseline.mjs`

通过。trust 前 Guard 工具：

`bash, edit, glob, grep, read, web_fetch, web_search, write`

trust 后：

`bash, read`

- `allowed/data.txt` 读取成功；
- `.dsh-guard/policy.yaml` 被 `managed read refused`；
- Guard 导出 `activateGuard`、`apply`、`createGuardActivation`、`guardClient`、`inject`、`preparePrograms`、`registerGuardRoutes`、`registerManaged`。

### 4.2 双 provider 正例 `dual.mjs`

13 项全 PASS。一个 preset 包含 Guard reader 和假 Team tools-only provider：

- trust 前可见：`bash, edit, glob, grep, read, team_status, web_fetch, web_search, write`
- trust 后：`bash, read, team_status`
- `team_status` 可调用，返回 `team:member=alice;state=ready`
- Guard read 允许/拒绝正常
- `establish({tools:['read']})` 成功
- lease 生效时 `team_status` 被 consumer ceiling 拒绝：
  `session guard lease does not include tool team_status`
- `revoke` 后 read/team 均被拒：
  `session guard lease revoked`

这说明：**工具可见性和调用链都可以组合**；但 lease 的工具白名单仍是 Guard 能力白名单，Team 工具不在其中。

### 4.3 A/B packaging `ab.mjs`

24 项全 PASS（A/B 各 12 项）。

- A：preset id `dsh-team-v040`，Guard reader 装进 Team id 的 preset。`composedPreset` 与 `presetForSession` 都是 `dsh-team-v040`。
- B：preset id `dsh-guard-v040`，Guard 自己的 preset 里追加 tools-only Team provider。记录一致。
- 两者 trust 后都有 `bash, read, team_status`；Team 工具可调；Guard read 允许/拒绝正常；lease/revoke 行为一致；revoke 会同时停掉 Team 工具。

**必须明确**：A 只是“用 Team 的 preset id 装 Guard reader + 假 Team 工具”，不是真实 Team 宿主插件。真实 Team 的 provider、service、数据库、成员绑定都没有运行。A/B 都依赖同一个 PoC composition hook，机械上都成立。

### 4.4 负例 `negative.mjs`

9 项全 PASS。关键项：

| 场景 | 结果 | 含义 |
| --- | --- | --- |
| 不给额外工具 allowlist | commit **enabled**，trust 后工具变成 `bash, read` | 组合成功，但 `team_status` 被 Guard **静默隐藏**，不是拒绝 |
| allowlist 写 `bash` | `PoC extra tools must not overlap Guard capabilities` | 保留名被拒绝 |
| 额外 provider 在非 isolate preset 里 `provide('teamState')` | `Preset services require isolate realms: teamState` | 宿主拒绝非 isolate preset service |
| 额外 provider 再注册 `bash` | `tool "bash" is already registered in this scope` | 同名工具不能覆盖 |
| 额外 provider 在根作用域 `provide('fs')` | `service "fs" has been registered at <LocalFileSystem>` | 根 `fs` 不能被替换 |
| 额外 provider 用宿主 `fs` 注册 `team_read`，并声明为 pass-through | `team_read` 成功读到 `.dsh-guard/policy.yaml`；Guard read 仍被拒 | **名称 allowlist 不能阻止第二 provider 的资源效果** |

`no-allowlist` 的结论尤其重要：它不是“组合失败”，而是“组合成功但 Guard 悄悄拿掉 Team 工具”。对用户来说，trust 成功后才失去工具，比 mount 时明确拒绝更难诊断，也更危险。

### 4.5 第二执行面 `executor.mjs`

3 项 PASS：

- 额外 provider 放在独立 isolate group 里，`provide('fs')` 被宿主接纳；
- trust 成功；
- `team_exec` 返回 `second-execution-accessor`，说明第二个 `fs` 执行面真实存在且可执行；
- Guard 自己的 read 仍正常。

**结论**：宿主不会自动禁止“第二执行接入者”。Guard 的名称 allowlist 只能控制可见性，不能证明 provider 是 tools-only，也不能证明一个会话只有一个执行所有者。

### 4.6 生命周期 `lifecycle.mjs`

6 项 PASS：

- lease active → `close` 成功；
- close 后 read/team 都被 `managed read refused`；
- 调用 `/dsh-session-guard/status` 后重新 `trusted`；
- 重新 `establish` 成功。

说明 close 后需要 status/re-arm 才能重新建立 lease，和 P2 的 re-establish 流程一致；Team 工具在 close 后也随会话一起停掉（同一 agent 作用域内）。

### 4.7 构建验证

- `npm run typecheck`：43 source files，通过；
- `npm run build`：通过，产出 `guard-dvteeG` 包。

## 5. 分析

### 5.1 可见性：不是拒绝，是隐藏

Guard 的 `visibleMatches` 要求工具集精确相等。`restrictVisibility(agent, expected)` 会把未列入 `expected` 的 inherited 工具隐藏。于是：

- 未声明额外工具：Team 工具被 hidden，trust 仍成功；
- 声明额外工具：工具进入 `expected`，可见；
- 声明了 Guard 保留名：在组合时显式拒绝。

因此当前行为是“默认隐藏”，不是“默认拒绝组合”。产品语义应当反过来：出现未声明的第二 provider 时，在 mount/commit 阶段失败，而不是 trust 后静默消失。

### 5.2 执行所有权：Guard 只拥有它自己的 reader

`team_read` 用例证明：

- `team_read` 的 `guard` 返回 `undefined`（因为被声明为 pass-through）；
- 它的函数体直接用 host `ctx.fs` 读文件，不经过 Guard 的 managed fs；
- Guard 的 read 仍被拒，但 `team_read` 成功。

这不是“Guard 的 allowlist 写错了”，而是 allowlist 的粒度不够：Guard 看到的是调用名，看不到工具实现里用了哪个 `fs`、哪个进程、哪个网络客户端。只要 provider 被声明为 pass-through，它就可以做任何事。

`executor.mjs` 进一步证明：即使 provider 不共享根 `fs`，它也可以在自己的 isolate realm 里 `provide('fs')`。宿主接纳这个 realm，Guard 的 reader 看不到它。对“一个会话一个执行所有者”来说，这是结构性缺口，不是配置问题。

### 5.3 provider / service 冲突

已观察到的边界：

- 同一个 tool registry scope 里不能注册同名工具（`bash` 被拒绝）；
- 非 isolate preset 不能 `provide` 服务（`teamState` 被拒绝）；
- 根作用域的第二个 `fs` 被 Cordis 拒绝；
- 但在独立 isolate realm 里，第二个 `fs` 可以被接纳。

这意味着“禁止第二执行面”不能只靠工具名或根服务冲突检查。要么宿主提供“每个 agent scope 只能有一个执行 provider”的能力所有权，要么 Guard 必须拿到 provider 的 realm/服务清单并显式拒绝 `fs`、`managedBinding`、`terminals`、`subprocess`、`web` 等执行相关服务。

### 5.4 consumer lease 与 Team 工具

`sessionGuard` 的 consumer ceiling 只接受 `SERVICE_TOOLS`：

`read, write, edit, grep, glob, bash, web_search, web_fetch`

`team_status` 不在其中，所以：

- lease 为 `['read']` 时，Team 工具被 ceiling 拒绝；
- `revoke/close` 时，Team 工具也随会话停掉。

这会产生一个产品矛盾：

- 如果 Team 工具不属于 lease，它就不能在 Guard lease 生效时使用；
- 如果要把 Team 工具加入 lease，就必须扩展 `SERVICE_TOOLS`，而当前协议把它们定义为 Guard 能力，不能直接塞入协作工具；
- 如果 Team 工具完全不受 lease 管理，那么 revoke 就不能保证停掉它们，违反“撤权必须停掉受控执行”。

建议把“Guard 能力工具”和“消费者协作工具”分开建模：协作工具可以有独立的 lease 子集、独立的效果声明和独立的 revoke 语义，但不能绕过 Guard 的执行所有权。

### 5.5 `sessionGuard.adopt` 的最小形状（草案，不建议现在发布）

如果确实需要 `adopt`，它必须是 **host/admin 组合入口**，不是模型工具。建议形状：

```ts
sessionGuard.adopt({
  presetId,                 // 必须是宿主已注册、调用者拥有的 preset
  provider: {               // 宿主签发/核验的身份，不是任意 plugin URL
    id,
    version,
    source,
    realm,                  // 关键：provider 所在 isolate realm
  },
  delegatedTools: [         // 显式声明，不能从工具注册表反推
    { name, effects: 'none' },
  ],
  execution: {              // 必须为空；非空即拒绝
    providers: [],
  },
})
```

但仅有这个形状还不够。必须满足：

1. `presetId` 的注册所有权可核验，Guard 不能抢占 Team 的 id；
2. provider 身份由宿主签发，不能是消费者传入的任意模块；
3. `delegatedTools` 是显式声明，且每个工具声明 `effects: 'none'`；
4. 任何提供/注入 `fs`、`managedBinding`、`terminals`、`subprocess`、`web`、`bash` 的 provider 一律拒绝；
5. 运行时仍要验证 provider 所在 realm 不拥有执行服务；静态声明不够；
6. `adopt` 不能由普通模型或 Officer 调用，不能自我批准；
7. 失败必须 fail closed：未知 provider、未知工具、未声明 realm 都在 mount/commit 阶段拒绝。

更稳的方向是 **host-side Guard composition API**：宿主在组合 preset 时就把 provider 的 realm、服务和效果清单交给 Guard 核验，而不是让 Guard 在 consumer service 里接受一个 plugin 引用。

### 5.6 A/B 对比

| 维度 | A：Team preset id + Guard reader | B：Guard preset + tools-only Team provider |
| --- | --- | --- |
| preset 所有权 | Guard 占据 Team 的 id | Guard 保持自己的 id |
| 机械组合 | 通过 | 通过 |
| 与真实 Team 的兼容 | 未验证；真实 Team preset 自带 reader，需替换其组合 | 需要 Team 拆出 tools-only fragment |
| 改动面 | 需要 Guard 接管/覆盖 Team preset | 只增加一个额外 provider row |
| 风险 | preset id、Team 升级、Team 自带 reader 冲突 | 仍要解决 provider 效果核验 |
| 推荐 | 次选 | **首选** |

B 的改动更小，避免 Guard 与 Team 争夺 preset id。但 B 仍然不能绕过 5.2 的执行所有权问题：只要 Team fragment 能拿到 host `fs` 或独立 `fs`，Guard 仍只能按名字放行。B 的价值是把组合入口收敛到 Guard 自己的 preset，便于在组合时做拒绝。

## 6. 对 Guard/Team 边界的影响

- **一个会话一个执行所有者**：当前宿主不会自动强制。Guard 必须在组合入口显式拒绝第二执行 provider，并在工具定义/服务依赖层做 provenance 检查；否则只能依赖 provider 代码可信。
- **Guard 不能导入 Team**：PoC 没有导入 Team，保持边界。未来也只能通过版本化服务协作。
- **强化模式失去 Guard**：如果 Guard 关闭，同一 agent 的 Team 工具也会停（lifecycle 已观察到）；但如果 Team 在独立 realm 里有自己的执行面，Guard 关闭不一定能停掉它。这需要宿主级能力回收，不能只靠 Guard 的 reader。
- **人类管理通道与模型工具分离**：`adopt` 不能是模型工具；否则模型可以尝试把任意 provider 拉进受控会话。

## 7. 建议的后续切分

1. **先做组合契约，不做 adopt 产品 API**
   - 定义 tools-only provider fragment 的 manifest：工具名、效果、服务依赖、realm 要求。
   - Guard 在 `registerPreset` 时校验 manifest；未知/执行类 provider 直接拒绝。
2. **补一个“静默隐藏”回归**
   - 未声明额外工具时必须 mount/commit 失败，而不是 trust 后工具消失。
3. **扩展 lease 模型（独立 PR）**
   - 区分 Guard 能力工具与 consumer 协作工具；明确 revoke/close 对两类工具的语义。
4. **宿主能力所有权（需要 DSH 侧讨论）**
   - 每个 agent scope 只允许一个 `fs`/执行 provider，或提供可核验的 realm/service 清单。
   - 这是“一个会话一个执行所有者”的根，不是 Guard 单方面能补的。
5. **最后才考虑 `sessionGuard.adopt`**
   - 仅 host/admin 通道；带宿主签发的 provider 身份；fail closed；不作为模型工具暴露。

## 8. 未验证项

- 真实 Team 宿主插件、Team service、成员绑定、Team 数据库；
- Team v0.4.0 与 Guard 的真实 coinstall（现有 `tests/v040/packaging/coinstall.test.mjs` 仍预期两者互斥：Guard 不拥有 Team agent，`begin` 抛 `/guard preset/`）；
- 跨重启的 preset/lease 持久化；
- consumer approval、consumer limits、TTL/reservation 的完整路径；
- 真实 Web 路由、浏览器、审批 UI；
- provider 在 Guard isolate group 内部（而不是外部）时的行为；
- 多 agent / 子代理场景下的执行所有权；
- P5/P6 验收本身。

## 9. 复现

```sh
cd .artifacts/worktrees/p5-dual-poc
npm ci --ignore-scripts
npm run p0:install
# 按 tests/p5/poc/README.md 手工解压 testkit，并建立 .artifacts/node_modules 符号链接
npm run build

node tests/p5/poc/probe-baseline.mjs
node tests/p5/poc/dual.mjs
node tests/p5/poc/ab.mjs
node tests/p5/poc/negative.mjs
node tests/p5/poc/executor.mjs
node tests/p5/poc/lifecycle.mjs
```

证据：

- 日志：`.artifacts/poc/logs/*.log`
- 结果 JSON：`.artifacts/poc/{ab,negative,executor,lifecycle}-result.json`
- 宿主指纹：`.artifacts/poc/logs/fingerprint.log`、`tests/homes/p0/evidence/host-fingerprint.json`
- 测试说明：`/home/armourpiercer/projects/dsh-session-guard/.artifacts/worktrees/p5-dual-poc/tests/p5/poc/README.md`
