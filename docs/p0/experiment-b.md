# P0 实验 B：审批、只读 Officer 与子会话边界

2026-12-30。命令：`npm run p0:b`（可加 `-- --keep`）。仍然只在固定 rc.1 宿主上运行，模型只替换
LLM 边界；父会话、Officer 子会话、preset、技能、压缩、结构化结果、子会话生命周期都是真实宿主。
证据写入 `tests/homes/p0/evidence/experiment-b-<时间>/report.json`（忽略）。最近一次本机运行 **95 项
检查全部通过**；同一运行在 `unshare -rn` 无网络命名空间中也通过。

## 场景与结果

测试用一个请求预设 `p0-requester` 和一个独立审查预设 `p0-officer`。父会话的
`request_operation` 工具调用阻塞在审批代理上；代理用公开
`ctx.subagents.startActivation({ provider: 'spawn', delivery: 'caller', agentPreset: 'p0-officer',
outputSchema })` 启动 Officer。Officer 的首步工具集就是预设的固定工具（加宿主自动挂载的
`structured_output`）。

| 场景 | 正例 / 反例 | 结果 |
| --- | --- | --- |
| `b1` 独立只读 Officer | 父级默认权限；Officer 读 `scripts/release.mjs` 与 `scripts/referenced.mjs` 两层、加载批准技能、触发压缩、调用 `structured_output` 提交决定 | 95 项检查中的正向部分全部通过；工具集仅 `read_script, skill, structured_output`；两次读取、技能正文、`compaction/start` 与压缩模型请求、结构化决定都出现 |
| `b2` 父级 Full access | 父会话先切到 `danger-full-access`，再请求 Officer | 父级事件确认为 `permission/preset: danger-full-access`、`sandbox/mode: danger-full-access`；父工具集和 Officer 工具集未扩大；子会话继承了 `danger-full-access` 的 delegation 事件，但 Guard 在首步前追加 `sandbox/mode: read-only`，最终生效为 `read-only` |
| `b3` 越界读、隐藏工具、技能与凭据 | Officer 尝试读 `secrets/token.txt`，直接调用未挂载的 `write`、`bash`、`web_fetch`，并加载未登记技能 | 越界读 `denied: read-scope`；隐藏工具为 `unknown tool` 且没有写文件、没有生成 bash 标记；未登记技能被拒绝；伪造的凭据标记未进入任何模型日志或通知 |
| `b4` 递归审批 | Officer 额外尝试 `officer_escalate` 的审批请求 | 宿主把子会话 approval policy 固定为 `never`（`source: delegation`）；请求返回 `rejected`，审计产生一条 `approval/asked`/`approval/decided` 且没有第二层 Officer |
| `b5` 用户接管 | Officer 延迟提交决定时，外部人类决定 `reject / human-takeover` | 父请求工具收到人类决定；Officer 的迟到结果为 `aborted`、没有结构化决定，未覆盖人类决定；Officer 已从 live Agents 移除 |
| `b6` 超时 | 代理配置 300 ms 超时，Officer 响应延迟 1.5 s | 返回 `escalate / timeout` 交还用户；迟到 Officer 结果被丢弃且为 `aborted`；子 Agent 被移除 |
| `b7` 取消 | 外部取消触发 | 父工具调用失败并显示 `officer review cancelled`；Officer 结果 `aborted` 且被丢弃；子 Agent 被移除；父会话继续完成 |

## 真实宿主接口结论

- **独立 preset 与首步工具**：子会话显式 `agentPreset` 会独立挂载当前修订；`ToolStep` 在首步实际只
  声明 preset 的固定工具和宿主为 `outputSchema` 自动增加的 `structured_output`。没有宿主平面的原生
  读写、shell、Web 或委派工具漏入该 Officer。
- **结构化结果**：`startActivation` 的 `outputSchema` 生成子会话专用 `structured_output` 工具；
  未完成提交时结果为 `escalate`，提交后 `result.structured` 保留经宿主校验的值。调用方以
  `delivery: 'caller'` 接收结果，不向父模型注入完成通知。
- **技能与压缩**：`skill-filesystem`（`includeDefaultRoots: false`、`customSkillDirs` 只指测试目录）和
  `tool-skill` 在 preset 内正常工作，只提供登记技能；`compaction-basic` 在 preset 内按真实 token
  压力触发，压缩模型请求带 `purpose: 'compaction'`；压缩后 Officer 仍能加载技能并提交结构化决定。
- **父子权限**：宿主给 delegated 子会话写入 `approval/policy: never`（`source: delegation`）并复制
  父级显式 sandbox override。父级 `danger-full-access` 确实被复制成子会话的 delegation 事件；Guard
  必须在子会话首步前写入新的 `sandbox/mode: read-only`（与公开的 `setSandboxMode` 写路径相同的事件）
  才能关闭继承。`b2` 记录了“继承事件在前、Guard 覆盖在后”的完整顺序。
- **审批审计与递归**：子会话的 `ctx.approval.request` 在策略 `never` 下直接 `rejected`，不阻塞、
  不进入人类问答；审计事件成对出现。子会话没有可用的递归审批链。
- **取消、超时、接管与回收**：`activation.dispose()` 能取消在途子会话并等待清理，测试代理给 dispose
  加了 5 s 上界；`activation.result` 的迟到结果保持 `aborted`，不能覆盖先到的决定。宿主
  `ctx.agents.list()` 在回收后不含子 Agent。SDK 对子会话直接 `session/resume` 会拒绝（“subagent
  session ... cannot be resumed directly”）。Officer 绑定核验子会话 `header.origin === 'subagent'` 且
  来自本次审批代理登记的父会话，非预期来源的 p0-officer 子会话不绑定；`sandbox/mode: read-only` 走
  公开 Session 事件写路径（与导出的 `setSandboxMode` 相同事件），因为零依赖测试插件无法从宿主安装
  树解析该包的裸导入。
- **请求者阻塞不阻塞 Officer**：父 `request_operation` 的 `tool/call` 通知先出现，Officer 的读取、
  压缩与结构化提交都在父 `tool/result` 之前完成；父工具结果随后携带 Officer 决定。

## 边界与未在 B 证明

- 0.3.0-rc.1 的宿主 sandbox 只约束写入，不隔离读取、网络、凭据或宿主 socket；因此 P0 的只读 Officer
  **故意不挂载 bash 与 Web 工具**，凭据只通过受限读取工具无法到达。受约束短进程、真正的网络/凭据
  隔离与 OS 进程残留测试留到 P1/P2：必须由 Guard 自己的执行后端或外部隔离环境兑现，否则应拒绝该
  审批配置。B 已证明“不挂载就无法调用”与子 Agent 清理，但没有声称 OS 级网络隔离。
- 用户接管与取消由测试触发文件驱动，不是真实 Web 人类通道；C 验证浏览器侧栏与人类管理端点。
- 父级 `auto` 权限预设未在 `sdk-preset` 组合中挂载；B 用更强的 `danger-full-access` 覆盖了父级
  显式 sandbox override 的继承路径。Auto 的同样继承机制留到 C/后续组合验证。
- 这里的 Officer 工具、审批代理和策略是接口测试垫片，不是产品状态机；没有实现多申请、审计持久化、
  凭据范围或产品生命周期。阶段 PR 不发布插件，不改 Team。
