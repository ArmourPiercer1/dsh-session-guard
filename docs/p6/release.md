# P6 独立发布范围与门禁（待用户决定版本/许可证）

2026-12-31。当前状态：**尚未打 Guard 标签、尚无 SHA256SUMS/Release、无标签 CI**。本文件是发布范围与剩余发布工程的清单，不是发布授权。

## 建议的发布身份（待确认）

- 版本 `0.5.0`，注释标签 `guard-v0.5.0`（与 Team 的 `v0.4.0` 分离）。`0.5.0` 用于取代 Team v0.4.0 附件中的 Guard `0.4.0`；当前包版本仍是工程版本，必须发布前升级。
- 许可证：仓库与 Team v0.4.0 一样没有 LICENSE 文件；默认法律状态是保留所有权利。若要公开给他人使用，需先由用户选择许可证并加入仓库与包元数据；**这是打标签前的用户决定**。
- 发布安装路径：以 GitHub Release 附件 `dsh-session-guard-0.5.0.tgz` + `SHA256SUMS` 为准。当前仓库不提交 `dist`，因此不推荐/不支持 `github:...#tag&path:` 形式的 git 安装；若需要，必须在发布提交中固定 dist 并增加 CI 校验。

## 支持范围（建议）

- 普通受限 Guard 会话；本地执行主机；本地 stdio MCP；显式 `externalTools`/`skills` 策略；真实宿主审批卡与包级安装生命周期。
- 受管 Team（P5.2）不在本次 Guard 独立发布范围；若声称支持受管 Team，必须等两仓实现与真实 Team 双装/恢复验收。
- 远程 MCP Streamable HTTP、远程执行主机/SSH、真实模型 provider schema/tokenization 未验证。远程 MCP session-expiry 重放只能在支持说明中排除或标实验性；当前 Guard 对非本地执行主机 fail-closed。
- Officer 自动 ask 仍是静态管理员 profile、非默认、实验性；不得宣称安全自动审批。P4 H5（Officer 配置/数据范围）仍是已知缺口。
- ask 频率限制未实现；无自动批准，仍由人类卡片授权。120 秒超时与 Officer 卡并存的端到端证据仍缺；发布说明不得写成已验证。

## 发布前必须解决的工程项

- [ ] 用户确定版本、许可证、支持范围与是否允许推送新标签/创建 Release。
- [ ] `scripts/release.mjs`：干净树、HEAD==标签、标签与包版本一致、确定性构建、`dsh-session-guard-0.5.0.tgz`、`SHA256SUMS`、提交/DSH lock/Node/原生构建来源记录。
- [ ] 包元数据（license、os/cpu 等，按用户决定）。
- [ ] 真实包矩阵：仅 Guard、仅 Team v0.4.0、两种安装顺序、重启、包级卸载、旧版升级/回退、受管 Team 恢复；至少 Guard-only 已由 `tests/p6/release-lifecycle.mjs` 覆盖，其他待补。
- [ ] 标签 CI（仅 `guard-v*`，不响应 Team 的 `v*`）：校验注释标签、主线提交、版本、干净构建、sha256 校验、发布产物。
- [ ] 发布轮：main CI 全绿、创建并推送新注释标签（不移动旧标签）、跟进标签 CI、下载附件、`sha256sum -c`、对发布附件重跑安装/重启/卸载矩阵、记录 HANDOFF。

## 当前已验证

- `tests/p6/release-lifecycle.mjs`：真实 CLI 安装、Web 重启、`plugin remove`、重启后无 Guard preset、重装恢复（仅 Guard，13 checks）。
- P0/P1/P2/P4/P6 的真实宿主安装、负向权限、审批、隔离、MCP 重连/ask、host payload、exec-host 等测试；详见 HANDOFF。
- 独立构建与原生二进制权限、输入闭包/摘要机制在 `scripts/build.mjs`；尚无发布清单/标签。

## 明确不在已验收范围

- 受管 Team、P5.2 双仓集成与恢复；Team v0.4.0 双装、升级/回退、旧版不兼容尚未实测。
- 真实 provider 的 schema 接受度、tokenization、上下文截断/成本；当前只有 host-side payload 观测。
- 远程 MCP session-expiry replay、远程执行主机/SSH、tool-exec-host prefix/parameter 的具体副本（switch 风格已验证同一 `exec.host` 拒绝）、ask 限流、120s/Officer 端到端、P4 H5。
