# P6 MCP 重连与定义 re-pin

2026-12-31。测试-only；固定 DSH 0.3.0-rc.1 P4 host harness，Node 24.22.3，P4 workspace job。

## 场景

- 普通 Guard 会话，策略只额外显式允许一个真实 stdio MCP 服务的 `mcp__poc0__echo` 与 `mcp__poc0__label`；其余 native 为 read。
- 测试显式设置 `reconnect: { enabled: true, initialDelayMs: 100, maxDelayMs: 1000, maxAttempts: 10 }`（DSH 默认也是 enabled、500/30000/10，缩小退避仅为确定性）；测试-only `mcp-server` fixture 在 initialize 日志写入 PID。
- 初始确认并 pin 定义，调用 `echo` 证明服务可用。
- 测试向服务器进程发送 `SIGTERM`，等待 MCP client 自动重启、产生第二个 `initialize` 记录和新 PID；确认 `ctx.tools.get('mcp__poc0__echo', agent)` 是新定义对象。

## 断言

- 旧激活调用重连后的同名 MCP 工具被拒（旧 binding 仍 pin 旧定义对象），不会因为重名而使用新定义；MCP 日志证明该 `after` 调用未到达重启后的服务器。
- 旧激活 native `read` 继续成功，Guard 状态仍为 `trusted`；重连不在 native 可见性 manifest 上触发暂停。
- 同工作区新 Agent 为 `needs-review`；人类确认后 pin 新定义并成功调用 `echo`，两个 MCP 工具可见；MCP 日志证明 `next` 调用到达重启后的服务器。
- MCP 服务日志显示两次 initialize 与不同 PID，证明测试真的经历进程重启而非仅复用对象。

## 范围

- 覆盖一次成功自动重连；未覆盖重连尝试耗尽（`maxAttempts` 后工具注销）、重连期间工具列表动态增删、服务定义语义变化、Guard 插件卸载重载或真实远程 MCP。
- 验证的是 Guard 的 definition identity/lease 行为与 MCP client 的公开 stdio reconnect 行为；不声称 MCP 服务内部状态、幂等性或外部效果可恢复。
- **未覆盖的远程 MCP 风险**：mcp-client 在 Streamable HTTP session-expiry 时可在 Guard 之下重放请求；该路径不等于本地 stdio 进程重启，当前旧激活的 Guard 检查只覆盖第一次 execute。远程 MCP 重连/re-pin 需要独立运行时或上游门禁，不能由本测试关闭。
- 与外部工具晚到测试互补：MCP 重连后新定义不会自动发布给旧激活，需要新激活的人类确认。
