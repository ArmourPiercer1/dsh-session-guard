# P6 宿主侧模型请求 payload 测量

2026-12-31。测试-only；未改运行时。固定 DSH 0.3.0-rc.1 Web 宿主，真实安装 Guard 包与 Firefox，模型为 P0 脚本 mock。它测量**宿主交给 provider 的** `options.tools` / messages / system prompt，而不是真实模型的 tokenization、服务端截断或上下文接受度。

## 场景

- 124 条 `externalTools`（100 宿主插件工具 + 20 MCP 工具 + 4 late/failed 预配置不可用名称），模型可见 89 个工具：read、bash、Guard 自有 skill、67 个插件工具、19 个 MCP 工具。
- 10 个工作区技能仅在 1 个 Guard `skill` 工具说明中承载（工具说明上限 16 KiB）；不产生 10 个独立工具。
- 100 条 exact-file read 规则（10 层工作区目录）；规则本身不进模型工具 schema。
- 2 个真实 stdio MCP 服务（16+4 工具）用于低成本保持本场景的 20 MCP 工具规模；10 服务/失败/晚到的韧性由 `tests/p6/extreme.mjs` 单独覆盖。
- Mock model 日志新增字段：`hostToolSchemaCount`、`hostToolSchemaBytes`、`hostToolSchemaSha256`、`hostMessageBytes`、`hostSystemPromptBytes`、`messageCount`、`toolNames`。

## 断言与结果（本地真实 Web 运行）

- 89 个工具名的精确集合与策略 allow/ask 计算一致；late/failed/deny 工具不在 schema。
- `hostToolSchemaCount=89`；`hostToolSchemaBytes=18060`；SHA-256 为 64 位十六进制；消息快照 7,661 字节；system 角色消息 3,701 字节；request messageCount 3。
- 证据日志只记录名称、数量、字节、哈希，不记录完整工具说明或消息正文。
- 证据目录所有文本文件（含 JSONL）不含启动 token；Web 零码退出、world 清理。
- 测试由 P2 approval job 在 `p6:approval-card` 后执行（`npm run p6:schema-size`）。

## 边界与未完成

- 这是 host-side payload 证据；真实 provider 的 schema 接受度、token 预算、服务端截断、上下文压缩和成本仍是 P6 发布门禁，不能用 mock 绿色替代。
- 没有对多轮工具历史/工具更新、长消息压缩或 provider 特定 JSON 序列化做验收；工具 schema 只有 18,060 字节，但真实 token 数仍未知。
- 100 条 read 规则、10 技能、124 external 的合法性与 trust 由同策略确认覆盖；真实 provider 不在本测试。
- Web/Firefox 装配重复了 P2 gate/approval-card 的 setup；尚未抽共享 `ordinary-web` helper，是测试维护债务。
