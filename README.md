# DSH Session Guard

为 DSH 普通会话和外部插件提供工具权限控制。Guard 现已独立发布：

- 最新版本：`v0.1.1`（Team v0.4.1 兼容版），从 [Guard v0.1.1 Release](https://github.com/ArmourPiercer1/dsh-session-guard/releases/tag/v0.1.1) 下载 `dsh-session-guard-0.1.1.tgz` 与 `SHA256SUMS`。
- 本地试用版：`v0.1.0`，见 [Guard v0.1.0 Release](https://github.com/ArmourPiercer1/dsh-session-guard/releases/tag/v0.1.0)。
- Team v0.4.1 起通过公开 `sessionGuard` 服务消费 Guard；Guard 不再内嵌于 Team，Team v0.4.0 的旧附件仍包含旧 Guard。Team 兼容对接见 [dsh-agent-team issue #1096](https://github.com/ArmourPiercer1/dsh-agent-team/issues/1096)，Team 正式版见 [DSH Agent Team v0.4.1](https://github.com/ArmourPiercer1/dsh-agent-team/releases/tag/v0.4.1)。

v0.1.1 支持 Linux x64、DSH 0.3.0-rc.1、本地执行主机与本地 stdio MCP。许可证按用户决定暂不添加（保留所有权利）。支持范围、已知限制和校验方式见 `docs/p6/release.md` 与 Release 说明。

## 接手开发

先读 [交接记录](HANDOFF.md) 和 [工程约束](AGENTS.md)。用 Node 24 执行 `npm ci --ignore-scripts` 和 `npm test`。当前 CI 的绿色结果覆盖仓库结构、依赖边界、P0 真实宿主实验和 P1 运行基线，不等于发布授权；发布前仍需 P6 的独立安装、卸载、重启与负向权限验收。

P1 构建源树用 `npm run typecheck`、`npm run build`；P1 普通会话回归见 [P1 独立运行基线](docs/p1/independent-baseline.md)，P2 审批与消费者服务见 [P2 审批与服务](docs/p2/approvals-and-service.md)，P3 只读 Officer 见 [P3 Officer](docs/p3/officer.md)。P2 的 `npm run p2:verify` 覆盖审批状态机、ask 配置、真实宿主审批卡片与消费者服务；P3 的 `npm run p3:verify` 覆盖真实宿主 Officer 生命周期与 lifecycle 单测。

## 设计与验证

- [用户体验与权限承诺](docs/product.md)
- [服务边界、权限与 Officer 生命周期](docs/architecture.md)
- [真实宿主实验、任务顺序与验收](docs/plan.md)
- [P0 固定宿主与隔离基线](docs/p0/host-baseline.md)
- [P0 实验 A：服务组合与唯一执行接入](docs/p0/experiment-a.md)
- [P0 实验 B：审批、只读 Officer 与子会话边界](docs/p0/experiment-b.md)
- [P0 实验 C：人类入口、侧栏面板与审批轨迹](docs/p0/experiment-c.md)
- [P0 实验 D：不装 Guard 的原生 Team](docs/p0/experiment-d.md)
- [P1 独立运行基线](docs/p1/independent-baseline.md)
- [P2 审批与服务](docs/p2/approvals-and-service.md)
- [P3 只读 Officer](docs/p3/officer.md)
- [P4 权限面板（进行中）](docs/p4/permission-panel.md)
