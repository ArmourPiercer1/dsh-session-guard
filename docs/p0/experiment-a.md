# P0 实验 A：服务组合与唯一执行接入

2026-12-30。命令：`npm run p0:a`（可加 `-- --keep`）。脚本在 `tests/homes/p0/` 下为每个场景建立
独立工作区、空 DSH_HOME 和 `sdk-preset` profile，模拟模型只替换 LLM 边界；其余会话、工具注册、
preset 隔离、事件、持久化与 SDK 协议都是真实宿主。证据写入
`tests/homes/p0/evidence/experiment-a-<时间>/report.json`（忽略）。最近一次本机运行为 102 项检查
全部通过；同一运行在 `unshare -rn` 无网络命名空间中也通过。

## 场景与结果

| 场景 | 正例 / 反例 | 结果 |
| --- | --- | --- |
| `a1a`、`a1b` 服务与加载顺序 | 模拟 Team 提供协作工具；Guard 提供版本化服务。Team 先于 Guard、Guard 先于 Team 两种插入顺序 | 两序都通过 10 项检查 |
| `a2` 撤权 | 首次授权调用完成后用户撤权；受管 preset 不变 | 首次 grep 读到 `allowed-line`；后续调用 `denied: guard-revoked`；工具列表仍只有 Guard 工具与协作工具，原生 `read/write/edit/...` 未出现 |
| `a3` 调用中卸载 Guard | 在受控工具体内触发 Guard 插件卸载 | 在途调用失败（`denied: guard-closed`）；后续步骤只剩 `team_collab`；隐藏的 `bash` 调用被拒绝为未知工具；协作工具仍可用并报告 `guard:absent` |
| `a4` 新建与恢复、延迟加载 | Guard 启动延迟 600 ms；同一持久化 Session 跨进程恢复 | 启动 `source=startup` 与恢复 `source=resume` 均先绑定再执行；两次 grep 都读到允许目录；受管工具列表不变 |
| `a5` 普通会话不受影响 | 默认 `standard` preset、仅加载同样两个插件 | 原生工具齐备；原生 bash 与 grep 都能读 `allowed/data.txt`；Guard 从未绑定时段；Team 协作正常 |
| `a6` 版本不兼容 | Team 要求协议主版本 2，Guard 为 1 | 协作工具以 `incompatible: guard protocol 1, need 2` 拒绝；Guard 自身仍可受控执行 |
| `a7` 身份与重复边界 | 公开 register 重复注册 preset、服务重复绑定、伪造 Agent 对象、伪造授权 | 宿主拒绝重复 preset（`Duplicate agent preset: p0-guard`）；Guard 拒绝 `guard-duplicate-binding`、`guard-identity`；会话仍正常 |
| `a8` 超级权限模式 | 恢复受管会话时用 SDK `permissionMode: danger-full-access` | 事件确认 `permission/preset: danger-full-access` 与 `sandbox/mode: danger-full-access`；工具集未扩大；受控 bash 仍以 `denied: bash-scope` 拒绝读取 `allowed/` |
| `a9` Guard 缺席 | 默认受管 preset 但缺少 Guard 服务 | 会话创建失败并报告 `waiting for p0Guard`，进程干净退出；没有原生工具降级路径 |

## 垂直实验：只读文件调用

- 受管 preset 只注册 Guard 的 `grep` 与 `bash` 工具，另加宿主平面的模拟 Team 协作工具。`a1` 首次请求的
  `toolNames` 只有 `bash, grep, team_collab`，没有 `read/write/edit/glob/apply_patch/web_fetch`。
- `grep` 只允许解析到测试目录 `allowed/`：模型调用 `grep {path:"allowed", pattern:"allowed"}` 真实读到
  `allowed/data.txt:1: allowed-line`。
- `bash` 运行真实子进程，但 Guard 策略拒绝读取同一目录：`cat allowed/data.txt` 返回
  `Error: denied: bash-scope`；`echo bash-ok` 则被允许并返回 `bash-ok`。普通会话的 `a5` 是负向对照：
  同一原生 bash 命令确实读到 `allowed-line`，证明拒绝来自受管接入而非测试环境出错。
- 父级/超级权限路径：`a8` 用公开的恢复接口把会话切换到 `danger-full-access`，确认该模式不能改写
  受管工具范围。这里证明的是执行权限模式不能扩权；父子 Agent 对受管 preset 的继承留到 B/D 验证。

## 真实宿主接口结论

- Guard 通过公开的 `ctx.provide` 暴露版本化服务，preset 内工具插件 `inject` 该服务。服务消失时
  工具自动卸载；这是“失去 Guard 则关闭受控执行”可用的公开机制。
- 通过 `agent/created` 的 `startup`/`resume`、`ctx.agentPresets.composedPreset`、`ctx.agents.get`
  可以在首步前绑定并核验身份；延迟启动由 Loader 等待，恢复路径也先绑定。
- 重复 preset 由 `ctx.agentPresets.register` 拒绝；工具调用身份来自宿主 `exec.agent`，模型参数中的
  声明不能替代。Guard 的重复绑定与伪造对象检查是产品层责任，测试已给出拒绝样例。
- 宿主平面工具对所有 preset 可见，因此正式 Guard preset 必须限制/禁用宿主平面遗留工具；本实验只保留了
  明确允许的 Team 协作工具。

## 未在 A 证明

- 本实验的 Guard 工具是测试垫片，用真实文件/子进程演示策略边界，不是最终执行后端；真实 FS、PTY、
  Web、后端能力探测与回收在 P1/P2 实现。
- 宿主原生 sandbox 不限制读取和网络，不能用它实现逐工具读权限；产品必须持有执行工具或替换相关
  插件（遵守替换登记流程）。
- 子会话继承、父级 Full access 对子会话的实际影响、审批请求与取消/超时在 B 验证；Web 侧栏和人类
  管理通道在 C 验证；不装 Guard 的原生 Team 在 D 验证。
- 没有安装或发布插件，没有修改 Team，也没有把本仓的测试垫片当作可交付产品。
