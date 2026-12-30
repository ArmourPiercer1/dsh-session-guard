# P6 组合验收：深目录/规则、外部工具、MCP 与工作区技能

2026-12-31。测试-only 组合场景；未修改运行时。真实宿主是固定 DSH 0.3.0-rc.1 包宿主，Node 24.22.3，P4 workspace job 追加执行。

## 场景

同一普通 Guard 会话、同一激活内同时存在：

- 工作区 `deep/l1/l2/l3/l4/l5/l6/l7/l8/l9/l10`（10 层）下的 100 个文件；策略 `tools.read.read.allow` 恰好配置 100 条文件路径规则。
- 100 个宿主插件工具，按 allow/ask/deny 混合（34 allow、33 ask、33 deny）。
- 10 个真实 stdio MCP 服务、各 2 工具共 20 个（其中 allow 18、ask 1、deny 1，`mcp__poc2__echo` 为 deny）；另加 1 个启动失败的 MCP（其 `mcp__failed__echo`/`mcp__failed__label` 也预配置为 allow，应标为当前不可用）和 1 个信任后才挂载的 late MCP（2 个预配置 allow 工具）。
- 10 个工作区技能（7 allow、2 ask、1 deny）。

策略同时包含 100 条 read 规则、`externalTools` 124 条（100 插件 + 20 初始 MCP + 2 late + 2 failed 预配置）和 `skills` 10 条；Guard `tools` 选择 read 与 bash。外部工具策略触发每新激活人工确认；技能策略随同一次确认生效。

## 断言

- 确认前预览包含全部 100 条 read 路径、124 条外部条目和 10 条技能条目；失败/晚到 MCP 条目明确标为“允许（当前不可用）”；提交后 `enabled`。
- 信任后模型可见集合**精确等于** read/bash/自有 `skill` 加 67 个 allow/ask 插件工具及 19 个初始 allow/ask MCP 工具；deny 项不可见；late 工具不在当前激活；`skill` 说明只列 allow/ask 名称，ask 行标明需批准、ask 描述不提前出现，deny 技能不出现。
- 100 个深目录文件逐一 `read` 成功并返回各自内容；未列入 read 规则的 `allowed/data.txt` 与 `.dsh-guard/policy.yaml` 被拒；native `bash` 可调用，`bash` 只能读取自己的 `allowed` 规则、不会继承 read 工具的 100 条深路径规则。
- 插件工具 allow 调用成功；MCP allow 调用返回服务端内容；技能 allow 加载成功。
- 三类 ask 调用（插件/MCP/技能）均经 `ctx.approval.request` 测试桩触发一次审批并成功。
- 三类 deny 调用均被拒，且不产生审批请求；MCP 日志确认被拒的 `mcp__poc2__echo` 未执行。
- 审批桩改为 rejected 后再次调用 ask 工具被拒，证明一次批准不被复用；ask/deny 之后 native read/bash 仍成功。
- 启动失败的 MCP 不产生工具、不拖垮会话，其预配置工具不可见且直接调用被拒；late MCP 挂载后当前激活仍不可见，新建 Agent 状态为 `needs-review`，经同一策略确认后才可调用 late 工具和工作区技能。

## 证据边界

- 本测试使用 `ctx.approval.request` 测试替身验证 Guard→宿主审批网关的 allow/reject 契约，**不是真实宿主审批卡**；真实卡是 P6 发布门禁。
- 这是同工作区两次新激活的 allow/ask/deny 与规模组合证据，仍不是跨工作区隔离矩阵；隐藏全局工具、pinned 定义变化、managed fail-closed 仍由 `tests/p6/external-policy.mjs` 与 `tests/p6/skills.mjs` 覆盖；late/失败 MCP 已纳入本组合。
- 100 条 read 规则是 100 个 exact-file 规则，不是目录前缀规则；前缀/目录规则由其他策略测试覆盖，此处明确范围。
- 未覆盖 100 工具说明的模型 schema 总大小上限、MCP 重连、非本地 exec host 技能、ask 频率限制和真实 UI 审批卡；这些仍是 P6 发布前工作。
- 该测试通过真实工具调用和 100 次路径读取验证组合，不以 toolsOf 计数替代调用断言。
