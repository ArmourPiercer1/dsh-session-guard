# DSH Session Guard

为 DSH 普通会话和外部插件提供工具权限控制。独立仓库正在建设中，当前分支只包含工程基础和设计，不能安装。

需要使用现有版本时，请从 [Team v0.4.0 正式版](https://github.com/ArmourPiercer1/dsh-agent-team/releases/tag/v0.4.0) 下载 `dsh-session-guard-0.4.0.tgz` 和 `SHA256SUMS`。该版本支持 Linux x64、DSH 0.3.0-rc.1 和静态权限。它没有本仓规划中的审批 Officer。

## 接手开发

先读 [交接记录](HANDOFF.md) 和 [工程约束](AGENTS.md)。用 Node 24 执行 `npm ci --ignore-scripts` 和 `npm test`。当前 CI 的绿色结果只覆盖仓库结构、依赖边界和这些检查本身，不能据此发布插件。

## 设计与验证

- [用户体验与权限承诺](docs/product.md)
- [服务边界、权限与 Officer 生命周期](docs/architecture.md)
- [真实宿主实验、任务顺序与验收](docs/plan.md)
