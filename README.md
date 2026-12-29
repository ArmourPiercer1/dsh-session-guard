# DSH Session Guard

为 DSH 普通会话和外部插件提供工具权限控制。独立仓库正在建设中，当前分支包含工程基础、设计和 P0 真实宿主验证（实验 A、B、C、D 已通过），P1 独立运行基线（可从源码构建 Guard），以及 P2 工具审批与消费者会话服务；尚未发布本仓标签或安装包。

需要使用现有版本时，请从 [Team v0.4.0 正式版](https://github.com/ArmourPiercer1/dsh-agent-team/releases/tag/v0.4.0) 下载 `dsh-session-guard-0.4.0.tgz` 和 `SHA256SUMS`。该版本支持 Linux x64、DSH 0.3.0-rc.1 和静态权限。它没有本仓规划中的审批 Officer。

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
