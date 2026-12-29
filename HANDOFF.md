# 开发交接

2026-12-30，工程准备阶段。用户本轮优先要求建仓、约束、设计和可接手 PR。暂不迁移运行代码、不改变 Team 行为、不发布产品。

## 已知基线

- [Team v0.4.0](https://github.com/ArmourPiercer1/dsh-agent-team/tree/67957acd751c8b33e0b2863cdf277aed9ffc1b24) 是只读移植来源。独立安装的旧 Guard 仍由 Team 仓库构建。新仓库不能依赖相邻目录或要求用户克隆 Team。
- [DSH 0.3.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87) 是本轮验证基线。若变更版本先复验公开契约。
- [Team #1094](https://github.com/ArmourPiercer1/dsh-agent-team/issues/1094) 记录脚本并发变化问题。用户明确暂缓。禁止把单次命令授权解释为对脚本内容的不可变保证。

## 下一步

依次读[体验](docs/product.md)、[架构](docs/architecture.md)和[计划](docs/plan.md)。P0 实验 A、B、C 已通过，见下文。下一项是实验 D：不装 Guard 的原生 Team。通过前不迁移 Team，不声明新版本可用。

每轮交接在此追加 PR、提交、验证命令、证据与未解决项。机器生成日志留在忽略目录。

## 2026-12-30　首轮交付

- [PR #1](https://github.com/ArmourPiercer1/dsh-session-guard/pull/1) 合入 c61c956。工程 CI 和导入检查反例见 [Actions](https://github.com/ArmourPiercer1/dsh-session-guard/actions/runs/52560233478)。只验证工程基础。
- [PR #2](https://github.com/ArmourPiercer1/dsh-session-guard/pull/2) 的设计提交 91d003d、3dc5c92。Team 仓库没有本轮运行时代码改动。没有新产品标签。
- 接手时从 main 创建独立分支。Node 24 下运行 `npm ci --ignore-scripts`、`npm test`。记录 P0 宿主指纹与公开服务列表，随后跑最小双插件实验。不要沿用上次机器的绝对路径和配置。不要预先批准协议，也不要把旧 Team 中的共享代码当作已迁入。

## 2026-12-30　P0 实验 A

- [PR #3](https://github.com/ArmourPiercer1/dsh-session-guard/pull/3)，分支 `p0/host-verification`，提交 2491ffe。新增固定宿主安装/指纹脚本、隔离测试驱动、模拟 Team/Guard/preset 插件、实验 A 和 P0 CI 工作流；没有运行时代码迁入，没有发布插件，不改 Team。
- 宿主基线：`@deepseek-ai/dsh@0.3.0-rc.1` 装入忽略的 `tests/homes/p0/install`；源码锁定 `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`；390 个 `@deepseek-ai/*` 包。指纹见 [宿主基线](docs/p0/host-baseline.md)，完整 JSON 留在 `tests/homes/p0/evidence/`。
- 验证命令：`npm test`（5 项通过）、`npm run p0:install`（干净重装成功）、`npm run p0:fingerprint`、`npm run p0:a`、`node scripts/check.mjs`。实验 A **102 项检查全部通过**，同一实验在 `unshare -rn` 无网络命名空间中也通过。
- 实测要点：受管 preset 只暴露 Guard 工具与模拟协作工具；grep 真实读取允许目录，受控 bash 被策略拒绝读取同目录，普通会话原生 bash 可读（负向对照）；撤权、调用中卸载、Guard 缺席均关闭受控执行且不退回原生工具；`startup`/`resume` 都先绑定；重复 preset/绑定、伪造身份、协议不兼容被拒绝；`danger-full-access` 不扩大受管范围。详见[实验 A](docs/p0/experiment-a.md)。
- 未决：实验中的 Guard 是接口测试垫片，真实 FS/PTY/Web 执行后端、策略和审批状态机未实现；宿主原生 sandbox 只约束写入，逐工具读权限必须由 Guard 接管执行；B（审批/Officer 子会话）、C（Web 侧栏与人类通道）、D（原生 Team）待验；父子 Agent 继承在 B/D 验证。Node v24.21.0 低于宿主 engines 声明但本轮全部通过。

## 2026-12-30　P0 实验 B

- [PR #4](https://github.com/ArmourPiercer1/dsh-session-guard/pull/4)，叠在 PR #3 的分支 `p0/approval-session`，提交 a8b9b13（实验 B 主体）及 9e91869（交接记录）。只增加测试/证据与 CI 调整，没有运行时代码迁入、没有发布插件、不改 Team。CI 触发器改为所有 pull_request，以便叠层 PR 也运行工程检查与 P0 A/B。
- 验证命令：`npm run p0:b`（**93 项检查全部通过**）、`npm run p0:a`（102 项仍通过）、`npm test`、`unshare -rn npm run p0:b`。证据见[实验 B](docs/p0/experiment-b.md)。
- 实测要点：独立 `p0-officer` 首步只含 `read_script, skill, structured_output`；读取两层脚本、加载登记技能、真实压缩事件与压缩模型请求、提交经宿主校验的结构化决定；父请求者阻塞期间 Officer 完成；父级 `danger-full-access` 会复制到子会话的 delegation 事件，Guard 在首步前追加 `sandbox/mode: read-only` 关闭继承；子审批钉 `never`，递归审批被拒绝；越界读/隐藏 write/bash/web_fetch/未登记技能/伪造凭据均被拒绝；取消、超时、用户接管丢弃迟到结果并移除子 Agent；SDK 拒绝直接 resume 子会话。
- 未决：宿主 sandbox 只约束写入；P0 Officer 故意不挂 bash/Web，受限短进程与 OS 级网络/凭据隔离留 P1/P2；真实 Web 人类通道在 C；父级 Auto 未在 sdk-preset 挂载；Officer/审批代理为测试垫片。

## 2026-12-30　P0 实验 C

- [PR #5](https://github.com/ArmourPiercer1/dsh-session-guard/pull/5)，分支 `p0/human-entry`，提交 c57147b。PR #3（A）和 PR #4（B）已合入 main（2026-12-29T18:40Z 左右）；本 PR 带 C 与跨 A/B/C 硬化，CI 本机前运行中。没有运行时代码迁入、不发布插件、不改 Team。
- 验证命令：`npm run p0:a`（102 项）、`npm run p0:b`（95 项）、`npm run p0:c`（**44 项**）、`npm test`、`node scripts/check.mjs`；A/B 曾在本机无网络命名空间中通过，C 在只开 loopback 的 `unshare -rn` 中通过。证据见[实验 C](docs/p0/experiment-c.md)。
- 宿主摘要在 `tests/p0/host-lock.json` 固定完整传递依赖；`npm run p0:install` 用 `npm ci` 重放并核对 lock SHA `e290539a…`、bin SHA `d35e3bd5…`，实际安装 389 个 `@deepseek-ai/*` 包（npm 跳过一个 optional LibreOffice 平台包）。
- 实测要点：新建会话选择“强化管控”；右侧栏 Guard 面板随会话切换显示 A=guard-strict / B=standard 与对应权限/工具集；待办出现和配置变更不抢焦点；等待期间可操作/新建 B，A 待办保留；Allow 后模型继续；重复决定 409、跨会话 409、配置 revision 变更后 stale 卡片 409 且 UI 报错；管理端点 401（无 Cookie）/403（Cookie 无页面 nonce）/200（页面 nonce）；标准会话模型直接调用 `guard_decide` 为 unknown tool，bash curl 为 HTTP:401；启动 token 未落盘。
- 未决：本机 Chromium headless 对宿主 Web UI 主线程不可响应，真实浏览器验收使用 Firefox headless（真实 Firefox）；正式浏览器组合留 P4/P6。C 的 nonce 是进程级页面能力，不是每名人强认证；内建 Trajectory 未改，审批摘要是同 view 环的 Guard Audit 视图；真实 Web user-approval 卡片与多用户 nonce 隔离留 P2/P4。管理、面板、审批状态机是接口测试垫片。
