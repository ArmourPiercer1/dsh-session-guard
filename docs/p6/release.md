# P6 独立发布范围与状态

2027-01-01。用户决定：Guard 独立发布从 **v0.1.0** 开始（本地试用）；**v0.1.1** 为 Team 兼容正式版，目标 2027-01-02 10:00 (UTC+8)；许可证**不添加**（保留所有权利）。Team v0.4.1 完成 Guard 组件拆分后，通过公开 `sessionGuard` 服务消费 Guard，并按 Guard Release tarball 固定安装包；Team 侧配合见 dsh-agent-team issue #1096。Guard 不等待 Team 才发布，双方并行验收。

## 版本与安装路径

- v0.1.0：本地试用版，已发布 Release 附件。其标签 CI 因带注释标签祖先检查缺陷失败；该部署缺陷在 v0.1.1 修复。
- v0.1.1：当前发布版本，标签 `v0.1.1`，GitHub Release 附件：
  - `dsh-session-guard-0.1.1.tgz`
  - `SHA256SUMS`
  - `release.json`
- 安装：`dsh plugin --profile web add --offline --ignore-scripts ./dsh-session-guard-0.1.1.tgz`。Team v0.4.1 的依赖方式为 Release tarball URL；**不采用 git tag + path**（Team issue #1096 已确认）。
- 插件 id/入口：`dsh-session-guard`；`sessionGuard` protocol major 1 / minor 2，features 包含 managed-session、managed-collaboration、managed-resource-separation、managed-collaboration-release。Team v0.4.1 不要求修改协议。

## 支持范围

- 普通受限 Guard 会话；本地执行主机；本地 stdio MCP；显式 externalTools/skills；真实宿主审批卡；主安装/重启/卸载/重装。
- Team v0.4.1 兼容：Guard 作为可选伴随插件，Team 未装 Guard 保持原生 Team，受管模式要求兼容 Guard；Team 侧双装、顺序、卸载和受管恢复由 Team v0.4.1 验收。
- 远程 MCP Streamable HTTP、远程执行主机/SSH 不在支持范围；远程 MCP session-expiry 重放风险通过明确范围排除。
- 真实模型 provider schema/tokenization 未验证；当前只验证宿主侧 payload。无凭据约束下不伪造真实 provider 验收。
- 自动 Officer 配置已迁入工作区策略/信任预览并由策略读取范围约束；Officer 始终只给建议。旧 profile `officerAsk` 已 fail-closed。
- 审批频控已实现（每 session+tool/60s 最多 10 次，超出 fail-closed）；这不是通用审批队列。

## 发布验收清单

- [x] 版本与标签：`0.1.1` / `v0.1.1`；不添加 LICENSE。
- [x] 独立构建与 Release 脚本：干净树、注释标签与版本一致、两次构建同摘要、原生 launcher 0500、`SHA256SUMS`/`release.json`。
- [x] 标签 CI（主仓 Guard 专用）：校验注释标签与主线祖先、构建、校验和、上传附件、创建 Release；v0.1.1 修复了 v0.1.0 的祖先检查缺陷。
- [x] Guard-only 真实包生命周期：安装、重启、卸载、重装（v0.1.0 已有，v0.1.1 继承）。
- [ ] Guard+Team v0.4.1 双装/顺序/卸载/受管验收：由 Team v0.4.1 与 Guard 发布后并行验证，issue #1096 跟踪。
- [ ] 真实 provider schema/tokenization：需用户提供独立真实凭据/环境；当前不计为已验证。
- [ ] 未支持范围外的远程 MCP/SSH；如要支持需独立设计/上游修复。

## 明确不在已验收范围

- 远程 MCP session-expiry replay、远程执行主机/SSH、真实 provider 的 tokenization/截断/成本。
- 通用审批队列；现有实现是 fail-closed 频控。
- tool-exec-host prefix/parameter 具体副本（switch 风格已验证同一 `exec.host` 拒绝）。
