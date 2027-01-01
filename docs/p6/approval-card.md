# P6 真实宿主审批卡（外部工具与工作区技能）

2026-12-31。测试-only；真实 Web 宿主安装包 + Firefox 审批卡 + 真实审批 waterfall；只有模型和工具执行体是测试替身。由 P2 固定审批 job 在 `p2:gate` 后执行 `npm run p6:approval-card`。

## 场景

工作区策略同时包含：

- `externalTools`: `card_ask=ask`、`card_ask_repeat=ask`、`card_deny=deny`、`card_allow=allow`；另挂一个真实 MCP server（`mcp__card0__echo=ask`、`mcp__card0__label=allow`）。
- `skills`: `card-skill=ask`、`card-skill-deny=deny`。
- 工作区 `.dsh/skills/card-skill` 与 `card-skill-deny` 的正文为测试标记；`card_ask` 类工具在批准后把 marker 写入测试日志，用来证明审批前未执行。
- Web profile 挂测试用卡片/观察插件、P0 脚本模型、P2 审批回答者（mode=pass 时让真实 Web 卡片接手）和 `p6-mcp-mount`（真实 stdio MCP，reconnect=false）；MCP 服务日志记录 initialize/list/call。

## 54 项断言

- 真实 Guard UI 的“受限会话/Review permissions/Save to workspace and enable”确认成功后，审批卡出现。
- 外部工具卡显示工具名 `card_ask` 与 marker；**点击前**工具日志无 `EXT_ALLOW` 执行记录；点击 `Allow once` 后执行并记录。
- 第二次外部调用出现新的 `data-approval-key`（新的审批 key），不重用一次批准，并再次可执行。
- 点击 `Reject` 的调用不执行；marker 日志无对应记录。
- 人工确认前轮询 `p6-mcp-mount` 日志，确认事件 `tools` 已包含 `mcp__card0__echo`，不把“未注册导致卡永不出现”当绿灯；真实 MCP ask 卡显示工具名、`mcp-allow` 参数与外部工具/不分析说明；Allow 前服务 call 计数不变，Allow 后出现 call 与 `P6_MCP_ECHO:card0:mcp-allow` 结果，卡片收起；Reject 后无 `mcp-reject` call，也没有新增成功 MCP 结果；两次 MCP 审批请求均为 pass 模式且申请 reason 含 `external tool mcp__card0__echo`；MCP allow/reject 卡 key 为两个不同字符串。
- 同一 MCP server 的 allow-mode `mcp__card0__label` 不出现审批卡、不新增审批请求，且服务器日志有 label call，证明按工具而非按 server 分级。
- 技能卡只显示 `card-skill`/“workspace skill”，不显示技能正文或描述；点击前观察日志没有任何成功技能结果或正文，点击 `Allow once` 后才出现 `CARD_SKILL_BODY`；Reject 后不产生新的成功加载，错误结果也不夹带正文；技能 Reject 卡使用新的 approval key。
- deny 的外部调用不出现审批卡、不触发审批请求、不执行。
- 审批回答者 `cancel`/`unavailable` 模式下，外部/技能调用失败且不执行/不加载（以宿主取消/通道不可用验证，不声称卡片有 Cancel 按钮）。
- 含 U+202E 的 marker 在卡片中显示为 `[U+202E]`、不显示原始 bidi 控制字符，点击 Reject 不执行。卡片断言命名为 bidi 转义；真实换行/控制字符/截断由 `sanitizeApprovalText` 单元测试和长 marker 卡测试覆盖。
- 超长 marker 的摘要出现 `[truncated; N chars total]`，点击 Reject 不执行；`sanitizeApprovalText` 单元测试单独覆盖真实换行/控制字符/截断，避免把 JSON 转义误当 sanitizer 证据。
- 外部审批请求日志的 `reason` 含 `external tool card_ask`、`displayReason.en` 含 `not effect-analyzed`；卡文本同时断言工具名、参数与“外部工具/不分析”语义。
- 成功决策后旧卡不可见；下一张卡使用新的 `data-approval-key`。
- 审批请求日志到达外部工具与技能，并记录 pass/cancel/unavailable 模式；Web 退出零码、清理 world、启动 token 不出现在全部证据文本文件（`.log/.json/.txt/.yml` 等）。
- 不点击的人审批卡等待约 120 秒后过期（实测 120,685 ms），模型收到失败文本，被请求工具不执行且卡片从界面消失；这不替代 Officer 与审批卡并存的既有 P1 真实宿主用例。

## 边界

- 这是外部工具、工作区技能与 MCP ask 的真实卡闭环，并覆盖 Guard 120 秒未回答超时；Officer 建议与审批卡并存的真实宿主用例由 P1 的自动 ask 路径覆盖。宿主侧模型 payload 已在 [schema-size.md](schema-size.md) 单独测量；真实 provider 的 schema/tokenization 仍是发布门禁。
- 真实卡只有 `Allow once`/`Reject`；本测试不写“点击 Cancel”的假用例；取消以宿主 abort/回答者模式验证。
- 本测试复制了 P2 gate 的 Web/Firefox 装配；尚未抽出共享 `ordinary-web` helper，属于测试维护性债务。
- 安全文本展示只有控制/格式字符转义与截断，不承诺脱敏密钥或 PII。
