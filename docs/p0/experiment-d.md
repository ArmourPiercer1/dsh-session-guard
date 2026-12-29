# P0 实验 D：不装 Guard 的原生 Team

2026-12-30。锁定对象是 Team v0.4.0 正式发布附件（标签 `v0.4.0`，提交
`67957acd751c8b33e0b2863cdf277aed9ffc1b24`，`dsh-agent-team-0.4.0.tgz` SHA-256
`304796e8f18cb341f0d672e043b983a0c4dc02a77f204f31041fc92864a412d7`），宿主仍是 rc.1。
命令：`npm run p0:team`（下载并校验发布包）后 `npm run p0:d`（可加 `-- --keep`）；Team 安装由
发行包自带的 `dsh plugin --profile web add --offline --ignore-scripts` 完成，需要 `pnpm` 在 PATH（本机
11.28.5）。实验 world 是空 DSH_HOME、0700 权限的 Team 家目录与独立工作区；未安装
`dsh-session-guard`，也不加载 Guard 的任何 preset、工具或服务。最近一次本机运行
**39 项检查全部通过**；Team 发布包已在隔离缓存后，在仅启用 loopback 的 `unshare -rn` 中重跑也通过。

## 结果

| 检查组 | 观察 |
| --- | --- |
| 产品隔离 | profile 依赖只有 `dsh-agent-team@0.4.0`；profile bundles 只有宿主 base/web-app 与 Team；没有 `dsh-session-guard` 包或目录；Team manifest 没有 Guard 依赖 |
| 受管蓝图拒绝与恢复 | 同一份 v7 蓝图仅把 `teamHardEnvelope.rules` 从空变为一条 read/deny 规则：空规则版本可预览并启用“下一步”；非空版本被拒绝，HTTP 409 `TEAM_POLICY_UNAVAILABLE`，UI 显示“蓝图需要当前环境无法提供的工具或权限”，没有创建团队。取消导入后，正常示例蓝图仍能创建团队 |
| 原生 Team | 通过 Team 页面输入工作区、创建“P0 原生 Team”、选择 Researcher 并“确认添加”；成员从 CREATED 进入工作流后变为 SETTLED |
| 分工/等待/通信 | Leader 模型调用 `team_delegate` 创建 work 并返回 acknowledged；Researcher 收到 Team assignment，依次 `team_report_progress`、`team_send_message`（请求 Leader）、一次受管 `read`、`team_finish`；Leader 等待后 `team_collect` 得到 `{result: "P0 finished"}`，最后显示“Leader saw the member result”。Team 状态显示 assign/finish 事件、message.claimed/delivered 事件 |
| 角色实际权限（执行） | Researcher 尝试读取工作区外的 `outside.txt`，Team 受管 read 返回 `Error: managed read refused`，文件内容未进入结果或事件 |
| 角色权限（目录/模型边界） | 角色目录只给 Researcher/Operator 暴露 `read`，允许读根为工作区、允许写为空、没有 bash/write/edit/web/plugin_manager/cordis_inspect/subagent/workflow；Researcher 实际模型工具只有 `read, skill, team_collect, team_finish, team_inbox, team_report_progress, team_send_message`；Leader 模型工具只有 `ask_user_question, skill, team_archive_member, team_collect, team_create_member, team_delegate, team_grant_permission, team_inbox, team_member_permissions, team_restore_member, team_revoke_permission, team_send_message, team_status, wait_agent` |
| 不得意外 Full access | 宿主 observer 在 Team Leader/Member 创建时看到 `agentPreset: dsh-team-v040`、`permission: workspace-write`、`sandboxOverride: workspace-write`、`approvalOverride: ask`；Web UI 也显示 Workspace Write，未出现 Full access。宿主默认普通会话同样是 workspace-write |
| 隔离与清理 | 所有 Team 数据在 world 内；场景结束后进程干净退出、world 删除；证据文本不含 Web launch token |

## 对 Guard/Team 边界的结论

- **Team v0.4.0 是独立产品**：Team 自带领域、存储、角色、受管执行与 UI，不要求 Session Guard；
  不装 Guard 时 Team 仍能建团、分工、受管执行和回收。这补上了 A/B/C 的测试垫片与真实 Team
  运行时之间的接口空白，但**不是新 Guard 的产品集成**；P5 仍需要 Team 作为 Guard 消费者重新接线。
- **受管要求不能静默降级**：Team 对无法在原生执行面表达的硬信封（非空 `teamHardEnvelope.rules`）
  在预览阶段拒绝，不会删掉规则后把团队当普通 Team 运行；同一蓝图空规则时可以正常预览/创建，
  说明拒绝来自受管要求而非文档本身。已创建的 Team 自带受管 read（成员实测工作区外读取被拒绝）、
  角色工具/IO 限制和宿主 workspace-write 权限，在没有 Guard 的环境中保持生效。
  本实验没有构造 v0.3.6 旧 Team 数据或旧 Guard 的强化团队数据；团队旧库归档由 Team 自身的
  发布边界和测试覆盖，不把旧数据导入本仓或用 Guard 访问它。
- **Team 的“等待”由调用方完成**：`team_delegate` 返回 work id 与 acknowledged（即使 `mode: sync`
  也先返回）；Leader 必须稍后用 `team_collect` 读结果，`team_collect` 在完成前返回 null。D 的
  mock Leader 用 6 秒模型延迟等待成员完成，然后 collect；这是公开 Team 工具契约，不是 Guard 的
  审批状态机。`team_report_progress` 与 `team_send_message` 会写入 Team 的 message 队列并由
  Leader 收取（send_message 实测 delivered，进度消息为 queued 后领取/送达）。
- **角色权限来自 Team 自己的策略编译**：角色目录由 Team 的蓝图/成员 ceilings 编译得到，实际工具
  列表对每个 Agent 冻结；成员读取在工具执行端被 Team 再次拒绝。这个“目录+执行”双证据支持了角色
  实际权限的观察；Guard 在 P5 只应提供资源执行/审批/撤权能力，不应复制 Team 的组织与角色逻辑。
- **宿主事实**：Team v0.4.0 要求 `DSH_HOME` 为本用户 0700；Team 注册 `dsh-team-v040` preset，Leader
  与 Member 都由该 preset/作用域创建，宿主权限是 workspace-write。Team 的安装依赖 `pnpm`；正式
  产品安装/升级与 Team 数据旧版归档应先看 Team 的发布说明，而不是由 Guard 改写 Team 目录。

## 边界与未覆盖

- D 使用 Firefox headless 真实浏览器、模拟模型和 Team 正式发布附件；不使用真实 Team 源码或使其
  构建产物进入 Guard 运行时。Team 的最新代码/未发布版本、Team 数据迁移、真实模型提供方、跨机
  远程 UI 不在 D 范围。
- Team 的蓝图审批、待裁决/已裁决控制通道、成员容量、外部工具、网络/MCP、归档/恢复、重启恢复
  只做了目录/存在性观察，没有逐项端到端验收；这些在 P5 的新 Team 集成和后续产品测试中覆盖。
- 只创建了 Researcher 成员；Operator 角色只通过 Team 的角色目录观察权限，没有实例化为成员。
- Team 自己的执行层（受管 read、bash 镜像、沙箱/网络约束）不是本次 Guard 执行后端；不要把这个
  实验当作 Guard 已接管 Team 的证明。P0 D 的结论只到“原生 Team 在不装 Guard 时保持自身行为”。
