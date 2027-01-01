# P6 MCP 重连、耗尽与工具列表变化

2027-01-01。测试-only；固定 DSH 0.3.0-rc.1 P4 host harness，Node 24.22.3，P4 workspace job。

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

## 重连耗尽

测试文件 `tests/p6/reconnect-exhaustion.mjs`，与成功重连相同地安装真实 stdio MCP 服务，但只配置 `reconnect: { enabled: true, initialDelayMs: 100, maxDelayMs: 200, maxAttempts: 2 }`。测试先用一个 `P6_MCP_CONTROL` 控制文件让初始服务正常启动并完成人工确认与一次 `echo` 调用，然后把控制文件切换为“启动即退出 7”，再杀掉当前服务 PID。

- 断言最终 `mcp__poc0__echo` / `mcp__poc0__label` 从 host 工具注册表注销，旧激活的可见工具集不再包含它们，直接调用返回 Guard 的 `managed tool not enabled` 而不是传输错误或新的定义；服务日志没有该调用。
- 断言耗尽前没有新的 `initialize`、没有新的 `tools/list`，因此没有发布任何新定义；旧激活的 native `read` 继续成功，Guard 状态仍为 `trusted`，不因 MCP 不可用而暂停或扩权。
- 断言失败重启次数有界并停止：固定宿主版本协商会为一次连接尝试启动探测和回退两个进程，因此 `maxAttempts=2` 时日志中恰有 `2 * 2` 个失败 `start`，之后静默窗口内不再出现任何 `start`；所有记录的 PID 都已退出，没有进程残留。
- 新 Agent 仍为 `needs-review`，预览把两个工具标为“当前不可用”，不会自动发布或自动信任。

## 重连后工具列表变化

测试文件 `tests/p6/reconnect-tools.mjs`。策略预先配置 `mcp__poc0__echo`、`mcp__poc0__label`、`mcp__poc0__fresh`；初始服务只暴露 `echo` 与 `label`（`fresh` 在初始预览中为“当前不可用”）。测试切换控制文件为 `variant: tools-b` 后杀掉服务 PID，新的真实进程暴露：描述已变化的 `echo`、新增的 `fresh`、移除的 `label`。

- 服务日志证明第二个 `initialize` 来自不同 PID，重连后的 `tools/list` 名称从 `[echo,label]` 变成 `[echo,fresh]`；host 注册表中的 `echo` 换成了新定义对象，`label` 被注销，`fresh` 已全局注册。
- 旧激活：同名但已变化的 `echo` 被 Guard 以 `managed tool not enabled` 拒绝；移除的 `label` 同样被 Guard 拒绝；新名字 `fresh` 不在旧激活可见工具中，直接调用由 host 返回 `unknown tool "mcp__poc0__fresh"`。服务日志证明这些旧激活调用都未到达服务器。
- 旧激活的 native `read` 继续成功，状态仍为 `trusted`；旧激活不因重连后的工具定义变化而获得新名字或新定义。
- 新 Agent 为 `needs-review`；新预览显示 `echo` 的新定义摘要、`fresh` 当前可用、`label` 当前不可用。人工确认前调用 `echo`/`fresh` 均被 Guard 以 `managed read requires a live binding` 拒绝且不触达服务；人工确认后才 pin 当前目录，`echo` 与 `fresh` 调用成功，`label` 保持不可用，可见 MCP 工具恰为 `[echo,fresh]`。

## 测试用 MCP fixture

`tests/p6/plugins/mcp-server.mjs` 保持默认的 `echo`/`label` 行为，并支持测试专用的 `P6_MCP_CONTROL` JSON 控制文件：

- `{ "variant": "tools-b" }`：每个新进程暴露变化后的 `echo` 与 `fresh`，移除 `label`。
- `{ "fail": true }`：进程记录 `start` 后退出 7，模拟持续性启动失败。
- 进程启动、`initialize`、`tools/list`（含工具名列表）和每次工具调用都写入 `P6_MCP_LOG`，供 PID、初始化、目录和“拒绝调用未到达服务”断言使用。

## 范围

- 覆盖本地 stdio 服务的一次成功自动重连、重连尝试耗尽（有界重试、工具注销、进程回收），以及重连后工具目录变化（同改描述、移除、新增）。旧激活始终按定义身份/已发布目录受限，新激活必须人工复核后才有新定义或新名字。
- 未覆盖同连接上的 `notifications/tools/list_changed` 实时刷新（测试 fixture 声明 `listChanged: false`，本测试只覆盖进程重连后的目录变化）、Guard 插件卸载/重载、服务内部状态或语义变化、真实远程 MCP。
- 验证的是 Guard 的 definition identity/lease 行为与 MCP client 的公开 stdio reconnect 行为；不声称 MCP 服务内部状态、幂等性或外部效果可恢复。
- **未覆盖的远程 MCP 风险**：mcp-client 在 Streamable HTTP session-expiry 时可在 Guard 之下重放请求；该路径不等于本地 stdio 进程重启，当前旧激活的 Guard 检查只覆盖第一次 execute。远程 MCP 重连/re-pin 需要独立运行时或上游门禁，不能由本测试关闭。
- 与外部工具晚到测试互补：MCP 重连后新定义不会自动发布给旧激活，需要新激活的人类确认。
