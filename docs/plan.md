# 实施计划与验收

2026-12-30。工程约束已建。下列产品工作均待实施。先验证有可能推翻架构假设的宿主接口，再确定跨仓 API。对照[体验](product.md)和[架构](architecture.md)。

2026-12-30 进展：P0 实验 A 已在固定宿主上通过 102 项正反例检查，见[实验 A 记录](p0/experiment-a.md)；实验 B 通过 95 项检查，见[实验 B 记录](p0/experiment-b.md)；实验 C 通过 44 项真实 Web/Firefox 检查，见[实验 C 记录](p0/experiment-c.md)；实验 D 通过 39 项检查（Team v0.4.0，无 Guard），见[实验 D 记录](p0/experiment-d.md)。P0 实验全部通过。

P1 进展：独立运行基线已从固定提交移植并完成严格类型、构建闭包/原生工具构建、配置保护测试与真实安装的普通会话回归；见 [P1 独立运行基线](p1/independent-baseline.md)。P2 尚待实施。

## 可复查的起点

源代码锁定点见[交接记录](../HANDOFF.md)。以下路径相对各自仓库。既有测试仅证明旧版本行为，不证明新插件。

| 已有事实 | 证据与待确认事项 |
| --- | --- |
| Team 和 Guard 独立安装、同仓打包 | Team 的 `packages/session-guard/package.json` 使用三项 workspace 依赖。`scripts/v040/release-version.mjs:19` 要求版本一致。需拆除构建耦合 |
| 普通会话不支持 ask | Team 的 `packages/session-guard/src/config.ts`、`preview.ts`、`trust.ts` 和 `routes.ts`。现有确认是信任配置，不是工具审批 |
| 一次临时 shell 先等审批再执行 | Team 的 `packages/runtime/src/composition/ask-shell.ts`、`temporary-call.ts`、`review-routing.ts` 与 `packages/execution/src/one-shot.ts`。当前请求与角色特定，不能直接让普通会话复用成员身份 |
| 原生自动审批没有主动取证工具 | DSH 的 `packages/experimental/auto-review/src/index.ts:673–696` 使用固定提示词调用模型。只保留原生模式的既有语义 |
| 独立预设和结构化结果有先例 | DSH 的 `packages/extensions/creation-recommendations/src/index.ts:273–301` 与 `packages/subagent/subagent-spawn-in-process/src/index.ts`。验证 `subagents.startActivation`、`spawn`、`agentPreset`、`outputSchema`、`delivery: caller`、`result` 和 `dispose` |
| 不继承对话仍可能继承权限 | DSH 的 `packages/subagent/subagent/src/child-agent.ts:245–273`、`manager.ts:1018–1040`。本地子会话仍有父级记录，见 `types.ts:53` |
| 会话预设与权限选择器是两个机制 | DSH 的 `packages/interaction/permission-presets/src/index.ts` 和 Team 的 `packages/dsh-adapter/src/preset.ts`。现有 Guard 使用输入区。侧栏候选入口见 DSH 的 `packages/client/ui-sidebar-right/src/client/contract/slots.ts` |

只读查阅宿主源码有助于确认行为。不得把上表指向的内部源文件当作插件导入路径。

## P0　真实宿主验证

先建隔离测试工具。安装已固定的 rc.1，记录对应提交、公开导出、环境和构建摘要。独立配置放在本仓 `tests/homes/` 内。测试服务器使用模拟模型和专用端口。给每个实验保留可重放命令、脱敏日志、失败诊断和清理检查。

| 实验 | 必须看到的正例 | 必须拒绝或妥善处理的反例 |
| --- | --- | --- |
| A 服务与接入 | 两个最小插件在两种加载顺序下协作。模拟 Team 声明一个协作工具，Guard 唯一接管受控工具。新建与恢复都先绑定再执行 | 重复绑定、伪造身份、版本不兼容、延迟加载、Guard 在调用中卸载。撤销后原生工具不能重新露出。普通会话不受影响 |
| B 审批会话 | 独立预设从第一步只含固定工具。读取两层脚本，加载批准技能，触发压缩后提交结构化决定。请求者阻塞时仍能完成 | 父级 Full access 或 Auto、子会话恢复、隐藏工具直接调用、递归审批、越界读写、网络与凭据泄露、用户接管、取消、超时与进程残留 |
| C 人机入口 | 新会话选择强化管控，右栏切换会话可看到对应权限，轨迹有可追溯审批摘要，用户在等待期间可操作 | 切换会话后的过期卡片拒绝提交。普通 Agent 不能调用管理端点。模拟配置变更与重复决定，不抢焦点 |
| D 原生 Team | 不装 Guard 仍可创建团队、启动成员、分工、等待和通信。按角色观察实际宿主权限 | 不得无意获得 Full access。带受管要求的蓝图、已有强化团队不能降级。拒绝后可查看并恢复 |

A 的第一个垂直实验是只读文件调用。授予 grep 读取一个测试目录，禁止 bash 读取同目录。确认超级权限的父级也不能改写受管范围。若某阶段无法兑现，先给出最小复现和无法满足的公开契约。审查可行替代路径后再决定是否登记整体替换。没有真实证据时禁止以 mock 通过代替。

## P1–P6　交付顺序

1. **P1 独立运行基线。** 从固定提交按文件移植 policy、execution、dsh-adapter、session-guard 及必要 C launcher、构建输入校验。移除 Team 专用分支和工作区包名，保留来源。先补严格类型检查、依赖闭包、原生工具构建、真实安装、配置保护和普通会话回归。保留原仓现有发行能力直至替代已验证。
2. **P2 服务和审批。** 据 A 的证据固定协议。一个真实消费者跑通建立、权限变更、撤权与关闭。先完成用户直接批准一次 shell 的闭环，再覆盖 FS、子进程和 Web。验证登记工具是否支持 ask，不能支持则配置期拒绝。测试并发消费、过期与执行不明。
3. **P3 Officer。** B 与 P2 通过后接入只读短会话。逐项验证允许、拒绝、转用户、压缩、可信技能、结构化输出、轨迹脱敏和销毁。无法证明的可选能力默认禁用。
4. **P4 普通会话。** C 与 P2 通过后接入权限面板、配置差异确认和持久修改。先做用户审批，再接入 Officer 进度与接管。配置并发保存使用预期版本，比对失败必须重新确认。
5. **P5 Team 消费者。** 在 Team 单独开 PR。A、D 与 P2 通过后实现原生模式、受管模式、成员资格和审批目标传递、失联封闭与恢复。对照旧版验证 ask、等待唤醒和工具可见性。切换成功再移除内嵌权限实现及同版本断言，保留历史证据。
6. **P6 独立发布。** 两仓各自验证主线和标签。用实际安装包验证仅 Guard、仅 Team、两种顺序的双装、重启、卸载、旧版本不兼容、受管团队恢复和回退。确认 GitHub 标签安装路径、原生二进制权限和包摘要。Guard 自己发布安装包及校验清单，不复用 Team 标签。

P0 的宿主准备集中完成。A–D 可用隔离目录和不同端口并行。P2 之前禁止多个分支自行定义协议。P3、P4 和 P5 可以在同一已验收的 P2 基线上并行。接口变动先用一个消费者重放契约测试。

## CI 的实际范围

当前 `npm test` 验证工程边界和本地文档链接。运行源码为空时会明确报告零个源文件。静态导入检查只覆盖已分类的 TS/TSX 源码，不能证明服务生命周期、宿主 API 存在、进程安全或实际工具调用受控。后续每个运行模块随实现提交正反例，增加严格类型、运行时依赖闭包和对应宿主检查。不能把只跑工程检查的结果作为产品验收。

常规 PR 只跑变更涉及的组，公共契约、锁文件、构建器、测试选择器或无法判定的修改跑全量。跨仓验收通过固定版本安装包与协议用例进行，不依赖另一个仓库的浮动分支。正式候选必须全量验证，禁止用跳过、空集合或旧提交记录代替。
