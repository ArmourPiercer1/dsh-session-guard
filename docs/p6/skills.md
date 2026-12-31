# P6 工作区技能：Guard 自有工具与 provider

2026-12-31。本增量只支持普通受限会话；技能是模型指令，不是授权，加载后所有工具调用仍受 Guard 策略约束。

## 策略

顶层 `skills` 是显式映射，默认拒绝、无通配、重复键拒绝、最多 64 项：

```yaml
skills:
  review: allow
  release-notes: ask
  legacy: deny
```

技能名使用 DSH kebab-case 规则（`[a-z0-9]+(?:-[a-z0-9]+)*`，≤64 字符），模式为 `allow`、`ask` 或 `deny`。`skill` 仍保留在外部工具保留名下；`externalTools.skill` 继续在编译期拒绝。技能名和模式进入策略身份与预览 digest；技能文件内容和摘要不进入 trust。仅含 `skills` 的策略按普通 workspace trust 自动生效，不额外要求每激活确认；若同时含 `externalTools`，仍按外部工具的每激活确认规则。

预审以“工作区技能”段落列出全部配置名称和模式；实际工具说明只列出 allow/ask 且当前可发现的技能名称；allow 附描述，ask 只列名称与待批准标记。未列出、deny、不可用或工作区外的技能不会出现在工具说明中，调用也被拒绝。

## 工具与 provider

Guard preset 挂一个 Guard 自有的 skills 插件（`cordis:dshSessionGuardSkills`），不挂 stock `tool-skill`，也不依赖 host 全局 skill 工具。插件通过公开的 `ctx.skills.registerProvider` 注册 `guard-filesystem` provider：

- 只扫描 Agent 工作区根（cwd）下的 `.dsh/skills` 与 `.agents/skills`；不扫描 user、custom、bundled 根，也不向上搜索 `.git` 父项目根，因此不需要改变 base bundle。Guard 会话的 cwd 即其工作区；子目录会话不会读取父目录技能。
- 只支持本地 execution host；检测到 workingDirectory 报告的非本地 host 时，激活和调用都显式拒绝 skills，不会按本地 cwd 读取。
- 两类根分别标记 `project-dsh`/`project-agents`，深度上限 8；跳过所有 symlink，大小上限 256 KiB；文件读取使用 `O_NOFOLLOW` 打开文件描述符、对 fd 做 `fstat`、通过 `/proc/self/fd`（或 `/dev/fd`）核对真实路径仍在工作区内且不在 `.dsh-guard` 下，再从 fd 读取，避免检查后再跟随 symlink 的竞态。平台缺少 `O_NOFOLLOW` 时技能不可用。
- 解析 SKILL.md frontmatter 的 `name`、`description`、`whenToUse`、`disable-model-invocation`、`user-invocable`，布尔值遵循 DSH（true/false、yes/no、on/off、1/0）；接受 manifest 的技能按 rank 去重；非法布尔值使技能不可用。为保持 dsh-adapter 的依赖边界，frontmatter 解析是内置的受限 YAML（标量和 `|`/`>` 块）；嵌套/复杂 YAML 结构视为技能不可用，不引入 yaml 依赖。

Guard 为每个激活注册自己的 `skill` 工具；它是 Agent 自有工具，不靠 `restrict` 隐藏。工具定义和该激活使用的技能模式一起写入 lease，并作为 Guard 可见性 manifest 的 own 工具逐次校验：定义丢失、替换或出现同名外部工具不对应本 lease 时拒绝。`restrict` 只列出继承工具，不列出 own `skill`。

工具说明是一份当前快照，总长上限 16 KiB：只含 `allow`/`ask` 且此时可发现的名称。allow 技能附描述，描述作为不可信工作区元数据折叠空白/控制字符并截断到 200 字符；ask 技能只列名称和“需要人类批准”，不提前展示描述。调用时再通过公开的 `ctx.skills.list/get` 校验 provider 为 `guard-filesystem`、source 为 project 根、`lstat` 为普通文件、`realpath` 在工作区内且文件 ≤256 KiB，随后才加载正文；`get` 返回后再次校验 provider/source。Ask 走现有 ApprovalBroker/宿主审批通道，批准只对当次调用有效；Officer 建议不替代人类批准。技能正文不纳入权限判断。

managed preset 对含 `skills` 的策略 fail-closed，managed 会话暂停；同工作区普通会话不受影响。P5.2 Team 的成员技能闭包另由 Team/后续接口决定。

## 内置插件生命周期与限制

Guard preset 通过 `claimBuiltin`/`removeBuiltin` 认领 `guard-skills` 与 reader 两个 builtin，卸载时移除，重载时重新认领。真宿主测试覆盖 Guard 卸载后 builtin 无残留、重放 Guard 插件后重新创建会话并加载技能。

## 未完成与限制

- 工具说明在激活时生成；运行中新增/改名技能不会更新当前模型可见列表，需新激活重新确认；已列技能的正文修改会直接加载新正文。
- 没有单独的 `skill-catalog` 消息/客户端呈现；当前以工具说明承载可发现技能列表，且说明只在激活时生成（新技能/改名需新激活，正文修改即时读取；动态 pre-step 刷新仍待补）。
- 真实宿主技能审批卡已由 [approval-card.md](approval-card.md) 覆盖（Allow once/Reject、拒绝前不加载、新审批 key、取消/不可用通道、安全文本）；ask 频率限制、session-only trust 重载的 H-1 Medium、文件删除/改名后的动态说明刷新仍待补齐；非本地执行主机上的技能调用已由 [exec-host.md](exec-host.md) fail-closed 拒绝，MCP ask 真实卡已由 [approval-card.md](approval-card.md) 覆盖；跨工作区最小用例已由 [isolation.md](isolation.md) 覆盖，同工作区多会话矩阵仍开放；这些按复核意见作为 P6 发布门禁。P4 H5/P5.2/P6 发布也未完成。

## 验证

- 单元 `tests/p1/guard/external-tools.test.ts` 覆盖 `skills` 解析/模式/非法名称/上限/预览文本与名称模式 digest；`p1:unit` 15（新增技能读取 fd 固定竞态单元：`tests/p1/guard/skills-read.test.ts`）。
- 真宿主 `tests/p6/skills.mjs` 在 P4 workspace job 中执行：10 个工作区技能按 allow/ask/deny 混合；工具说明只显示 allow/ask 可用技能（allow 描述折叠、ask 仅名称），恶意多行描述不伪造条目；deny、未列出、disable-model（含 `yes`）、超大、工作区外 symlink、user root 技能和缺失技能均不显示且调用拒绝、不泄漏内容；allow 加载、ask 允许/拒绝、native `read` 连续、技能正文修改后加载新正文、替换为外部 symlink 后拒绝；工作目录被移动后仍读取已确认工作区技能；Guard 卸载清理两个 builtin 并重载后继续加载技能；managed 含 skills 暂停且普通会话保持 trusted。
- 设计依据：`.artifacts/research/review-current-skills.md`。该复核要求不挂 stock tool-skill、限制 user/bundled 根与 symlink、把 own skill 纳入 manifest；本实现用 Guard 自有 provider 与工具满足这些约束。
