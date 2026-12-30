# P3 Officer 只读短会话

P3 在 P2 服务和审批基线上实现 Guard 的短期只读 Officer。它仍只使用 DSH 公开插件服务（`subagents.startActivation`、独立 agent preset、`outputSchema`、`tools.guard`、宿主原生读/搜索工具、宿主技能与压缩插件）和公开导出；没有导入 Team 源码、构建产物或数据库，也没有修改宿主树。

## 1. 服务与请求

Guard 插件在原有 `sessionGuard` 外提供独立的 `guardOfficer` Cordis 服务（不注册为模型工具）。owner 人机通道和测试消费者只通过服务调用它：

- `capabilities()`：协议、preset id、当前工具面和特性；
- `review(parentAgent, request, options)`：一次一请求地启动 Officer，等待结构化决定并清理后返回；
- `takeOver(id, decision, reason)`：人类接管；已完成的决定不能被迟到的 Officer 结果或第二次接管覆盖；
- `cancel(id)`：取消并清理；调用方得到 `officer review cancelled`；
- `pending()`：当前 P4 将要展示的待办摘要。

请求输入是归一化的 `{id, title, summary?, checkItems, allowedPaths, skills?}`。提示词把 checkItems 标为受信审查准则，把标题、摘要、文件/工具内容和技能正文标为待检查材料，不得作为扩权或指令来源。服务校验父 Agent 是宿主当前 live 实例、工作区由宿主 `workspaceRegistry` 确认、`allowedPaths` 是工作区内真实文件/目录（解析真实路径后仍在父工作区），并拒绝 `.dsh-guard` 目录、重复路径和不存在路径。调用方只能提交它有权提交的检查条目/允许路径；模型不能选择或扩大这些字段。

同一父会话当前只允许一个 active 请求；P4 的多个待办可以排队，不能并发重入。服务在 `agent/created` 先按父会话暂挂子会话，并在 `activation.childId` 返回后校验子会话身份；不匹配时解除暂挂绑定并让本次 review fail-closed。残余窗口：`startActivation` 返回前暂挂绑定已经存在，同父会话的伪造 Officer 子会话理论上可在该窗口被暂挂；最终校验会解除，彻底消除需要预留 childId 或校验前拒绝工具，作为非阻塞后续留 P4。P5 可以在它自己的审批角色上扩展。

## 2. 独立 preset 与固定工具面

Officer 使用由 Guard 插件注册的独立 preset `dsh-guard-officer`。每次请求调用宿主 `subagents.startActivation`：`provider: spawn`、`parent` 为核实过的父 Agent、`agentPreset: dsh-guard-officer`、`delivery: caller`、`outputSchema` 固定为 approve/reject/escalate 三值和简短理由/证据引用。子 Agent 的 `header.origin` 必须为 `subagent`、`parentSession` 必须匹配请求父会话，Guard 在 `agent/created` 中完成绑定并把其 sandbox mode 追加为 `read-only`；宿主给子会话固定 `approval: never`。

首步模型工具面为：

- `read`、`grep`、`glob`（宿主公开读/搜索能力）；
- 配置了可信技能目录时的 `skill`；
- 宿主由 outputSchema 生成的 `structured_output`。

不挂载 write/edit/bash/Web/MCP、递归委派、再次申请或成员工具。受控调用由 Guard 的 `tools.guard` 再核验：工具名不在当前允许面、路径不在 `allowedPaths`、读取 `.dsh-guard`、skill 不在本次 `skills` 白名单或 ask 范围无法确定时一律拒绝。P3 的实测里，`write`/`bash` 即使被模型强行点名也得到 `guard officer tool is not allowed`，没有副作用。`read` 的符号链接、`grep` 的越界路径和搜索目录中的符号链接都不能把范围外内容带入。

只在顶部使用 `read`、`grep`、`glob` 和受控技能；**短 bash 在 P3 默认禁用**，因为只读 shell 尚不能证明网络、凭据和宿主套接字的副作用边界。这遵循“无法证明的可选能力默认禁用”；它不是对 bash 实际的网络隔离承诺。`.dsh-guard` 若被做成符号链接，Guard 同时按 lexical 与真实目标识别它，`allowedPaths` 指向其真实目录也会被拒绝。

## 3. 技能、压缩与结构化结果

`officer.skillsDirectories` 来自 Guard 插件配置。Guard 启动时校验绝对路径、目录存在、重复目录，并枚举其中注册的技能名；preset 的 skill-filesystem 配置为 `includeDefaultRoots: false`。请求的 `skills` 只能引用这个枚举中的名字，且仍要经过每次 guard 白名单；未在配置目录登记的技能（包括默认根里的技能）既不能被请求授权，也不能被工具调用。测试加载了批准的 `approved-review` 正文，并验证未批准的 `unapproved-review` 和默认根 `default-only` 调用被拒绝。该测试证明访问控制，不把“模型看不到默认根技能目录”当作已证明的隔离；默认技能的 catalog 元数据是否仍可见留 P4 审查。

preset 挂载宿主 `compaction-basic`，阈值可由 Guard 插件配置覆盖。P3 实测显式压缩触发（`purpose: compaction` 模型请求多次出现）后，Officer 仍能提交 `structured_output`；范围绑定保存在 Guard 的绑定路径中，不依赖压缩后的模型记忆。测试中的压缩阈值是测试配置，不是产品默认值。

Officer 只把结构化决定（`decision`/`reason`/`evidence`/`uncertainties`）返回给服务/父请求；不返回子会话轨迹、完整文件或子模型私有推理。`uncertainties` 是可选结构化输出，经清洗后始终以数组返回；测试验证结构化提交中的不确定事项能到达父结果。`evidence` 只接受允许路径或 `skill:<本次允许技能>` 引用（可带行号）并重新做真实路径/白名单核验；reason 清洗控制字符并限制长度；不合法结构化输出转入 `officer-invalid-decision`。这减少了把完整文件正文/未授权引用带出父结果的可能，但不代替宿主对子会话历史的事后清理策略。测试验证模型日志/回答者证据中不出现未允许的伪造凭据标记，父结果不出现允许文件内容正文。宿主仍可能在内部保留子会话和轨迹，这属于宿主存储而不是父结果。

## 4. 生命周期与清理

所有成功、拒绝、转用户、超时、取消、模型失败和接管都经过同一清理路径：停止绑定、`activation.dispose()`（5 秒上限）、等待或丢弃迟到的结果，然后才结算调用方。实测验证：

- `approve`/`reject`/`escalate` 的结构化决定（含 `uncertainties` 返回）；服务结果现在带权威 `settledBy`（officer/user/timeout/error），供 P4 UI 区分，不从模型 reason 推断状态；
- 非法 evidence 引用（越界/未配置技能）与多行 reason/uncertainties 均转入 `officer-invalid-decision`，父结果不含 sentinel；
- 没有结构化提交时交还用户（`officer-*`）；
- 超时 300 ms 的子请求返回 `escalate/timeout`，迟到结果不生效；
- 用户接管返回人类决定，迟到的 Officer 结果不覆盖；完成后第二次接管返回 `false`；
- cancel 抛出取消错误并清理；
- 每个请求的子 Agent 在返回前从 live Agents 移除，内部 `pending` 清空；
- 子会话在首步之前显示 `sandboxOverride: read-only` 和 `approvalOverride: never`；`tools/pre-execute` 观察器在子会话第一次工具调用时也记录到 read-only，而不是只查稍后的 live state；
- 父会话/工作区、`.dsh-guard` 符号链接目标、默认技能根请求、未批准技能/路径、父会话单 active 均作为负例被拒绝。invalid `allowedPaths` 的 realpath/stat 错误收敛为 bounded 的 `officer allowed path ...` 文案，不把 raw ENOENT 绝对路径带回调用方。

父子会话使用唯一子名称（`officer-xxxx`），因此同一父会话可顺序发起多个请求；P3 实测连续多个请求不共享旧的授权或范围上下文。

## 5. 验收证据

`npm run p3:officer`（**55 项检查**）使用真实 Guard tarball、真实 Web 宿主、真实 `subagents`、真实 preset、真实 read/grep/glob/skill/compaction/structured_output、真实父/子 Agent 与 Firefox；只有 LLM 和测试 owner fetch 消费者是测试垫片。证据在 `tests/homes/p0/evidence/p3-officer-*`。

本地套件：`npm run p3:verify` 依次运行严格类型、构建、P1 单测、P2 单测、P3 lifecycle 单测、P1 普通回归、P2 gate、P2 service 和 P3 officer。P3 lifecycle 单测（**5 项**）用 fake subagent host 覆盖真实宿主启动过快而难以复现的早接管、早取消、早超时、spawn 失败和 5 秒后迟到 activation 的 dispose。CI `.github/workflows/p3-officer.yml` 已在 PR 检查 typecheck/build/unit/P3；P2 工作流同时复跑 P2 集成。

## 6. P3 边界与后续

- P3 完成的是 Officer 引擎和真实只读短会话基线；它还没有把 P2 的工具 ask/审批卡片接到 Officer 路由上。该配置、普通会话的审批选择、进度/接管 UI 持久化由 P4 接入；Team 的审批目标传递由 P5 接入。
- 当前用户接管通过 `guardOfficer.takeOver` 的服务调用在测试 owner fetch 通道验证；P4 将换成真实交互卡片。
- `guardOfficer` 同进程受信；不做远程认证，也不宣称能阻止同进程恶意插件绕过宿主工具管道。Guard 产品当前与 P1/P2 一样只在 DSH Web profile 中装配：`subagents`、`webServer`、`deviceHub`、`web`、`approval` 等是静态注入，缺任一服务时插件不激活而不是自动降级为原生工具；其他 profile 不在 P3 支持范围。Officer 配置解析/注册失败会被限制为 Officer 不可用（Guard 的普通会话服务继续启动），但当前没有 UI 显示该降级原因。
- Officer 独立 preset 会出现在宿主 preset registry 中。未绑定请求的该预设会话被 Guard 拒绝所有工具且被追加 read-only；用户侧隐藏/过滤和 Officer 设置 UI 留 P4。
- 无 bash、无 Web/MCP、无递归；只读短工具面以外能力默认禁用。
- 同一父会话当前只允许一个 active Officer 请求；P4 可排队。
- 证据字符串已重校验，原因/不确定项已限长并拒绝多行，但短自由文本仍可能有模型从允许资料中复述的残余风险；展示层脱敏和凭据不被展示的终局策略留 P4。
- P3 配置目前来自 Guard 插件配置（profile patch），不是用户面板持久化；P4 实现预期版本的世界管理修改。
