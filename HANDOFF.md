# 开发交接

2026-12-30，工程准备阶段。用户本轮优先要求建仓、约束、设计和可接手 PR。暂不迁移运行代码、不改变 Team 行为、不发布产品。

## 已知基线

- [Team v0.4.0](https://github.com/ArmourPiercer1/dsh-agent-team/tree/67957acd751c8b33e0b2863cdf277aed9ffc1b24) 是只读移植来源。独立安装的旧 Guard 仍由 Team 仓库构建。新仓库不能依赖相邻目录或要求用户克隆 Team。
- [DSH 0.3.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87) 是本轮验证基线。若变更版本先复验公开契约。
- [Team #1094](https://github.com/ArmourPiercer1/dsh-agent-team/issues/1094) 记录脚本并发变化问题。用户明确暂缓。禁止把单次命令授权解释为对脚本内容的不可变保证。

## 下一步

依次读[体验](docs/product.md)、[架构](docs/architecture.md)和[计划](docs/plan.md)。下一项是 P0 的隔离宿主准备与实验 A。最先证明两个插件在同一个会话中的组合、唯一执行接入和失去 Guard 后关闭执行。随后验证只读 Officer 和侧栏。通过前不迁移 Team，不声明新版本可用。

每轮交接在此追加 PR、提交、验证命令、证据与未解决项。机器生成日志留在忽略目录。

## 2026-12-30　首轮交付

- [PR #1](https://github.com/ArmourPiercer1/dsh-session-guard/pull/1) 合入 c61c956。工程 CI 和导入检查反例见 [Actions](https://github.com/ArmourPiercer1/dsh-session-guard/actions/runs/52560233478)。只验证工程基础。
- [PR #2](https://github.com/ArmourPiercer1/dsh-session-guard/pull/2) 的设计提交 91d003d、3dc5c92。Team 仓库没有本轮运行时代码改动。没有新产品标签。
- 接手时从 main 创建独立分支。Node 24 下运行 `npm ci --ignore-scripts`、`npm test`。记录 P0 宿主指纹与公开服务列表，随后跑最小双插件实验。不要沿用上次机器的绝对路径和配置。不要预先批准协议，也不要把旧 Team 中的共享代码当作已迁入。
