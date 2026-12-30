# P2 审批与服务协议

P2 在 P1 独立 Guard 基线之上加入普通会话的工具审批和版本化消费者服务。它仍然只使用 DSH 公开插件服务与公开导出；宿主源码、Team 源码、Team 构建产物与 Team 数据库均未导入。审批的人类通道是宿主 `ctx.approval`，不是模型工具，也不是 Guard 自己生成的决定。

## 1. ask 策略与配置期拒绝

普通 Guard 配置继续使用静态 `allow`/`deny`，P2 增加以下 ask 语义：

- `read`/`write` 文件路径规则增加 `ask: [路径]`；
- `execute: ask`（只对已登记的进程能力）；
- `web: ask`（只对已登记的 Web 能力）。

`ASK_EFFECTS` 是 `@dsh-session-guard/policy` 提供的唯一支持表：`read`/`write`/`edit` 支持其文件效果，`grep`/`glob`/`bash` 只支持 `execute: ask`，`web_search`/`web_fetch` 支持 `web: ask`。未登记或不支持 ask 的工具效果、`default: ask`、同一路径同时出现在 allow/ask/deny 列表，均在读取策略文件时拒绝，不会进入预览或信任记录。配置解析与 adapter 的实参→效果映射都从这张表派生，并有一个遍历表中每个工具的映射不变式测试；新增 ask 工具若不更新参数映射会测试失败。无法根据实参确定 ask 范围时，pre-execute 直接拒绝，不回退为执行快照 allow。这满足“登记工具支持 ask，否则配置期拒绝”的要求；P2 的配置单测与真实策略预览覆盖了接受和拒绝两种情况。

策略编译产生两个快照：

- `snapshot`：保留 ask 规则，用于配置预览、审批评估和守卫检查；
- `bodySnapshot`：把 ask 路径/开关作为执行体授权，仅传给受控工具 reader。

ask 被批准后，工具执行体如何获知？P2 让 `pre-execute` 评估审批快照、执行宿主审批，批准后在 `tools/guard` 中核销本次调用的授权。reader 的 guard 会拒绝任何 ask 调用，除非该调用已通过本会话的 pre-execute 审批。真实 `tests/p2/gate.mjs` 用一个 `{ prepend: true }` 的恶意 pre-execute 监听器直接返回 allow 的负例证明这个 guard 是承重的：该调用被 `tools/guard` 拒绝为 `managed approval required`，且没有审批请求。直接调用工具定义 `execute` 绕过整个宿主管道属于同进程受信插件绕过，第一版架构已声明不能防止；执行层按调用 grant 留作 P5/P6 硬化。

## 2. 审批状态机

`packages/approval` 是独立、无宿主依赖的审批状态机，包含：

- `pending → allowed | denied | cancelled | expired`；
- `allowed → consumed`，单次消费只能有一个胜者；
- `consumed → executed | failed | unknown`；
- 请求过期、授权过期、执行期限过期（`unknown`）；
- 拒绝、取消、撤回、重复决定冲突；
- 每次转换写入审计，记录真实的前后状态；
- 绑定的 callId 只能由同一调用消费，防止授权被别的调用挪用。

状态机方法在单进程内同步执行，因此一次调用的 `consume` 是临界区；单测覆盖重复消费只有一个胜者、过期后决定/消费失败、执行期限过后变为 `unknown`、拒绝/取消/撤回、重复决定以及审计边。跨进程并发消费尚未在这个内存状态机中实现；测试使用调用方时钟，不依赖真实等待。真实宿主集成覆盖重复 ask 会再次询问、cancel、`unavailable` 拒绝和 Guard 关闭阻断；执行超时与 `unknown` 目前是状态机单测，尚无端到端慢命令用例。

Gate 的实际流程：

1. reader 在 `tools/pre-execute` 用审批快照评估该工具效果；
2. 只有效果判定为 `ask` 才进入审批，不把 `deny` 变成询问；
3. 调用宿主 `ctx.approval.request`，携带宿主 Agent、工具名、callId、原因和由 Guard deadline 与调用 signal 组合出的 AbortSignal；
4. 将宿主结果映射到本地状态机（`allow-once`、`reject`、`cancel`/`unavailable`）；宿主不可用、异常、超时或取消一律拒绝；
5. 批准请求的 reason/displayReason 由工具参数生成（bash 显示 command，FS 显示 file_path，grep/glob 显示 pattern/path，Web 显示 URL/queries；不使用模型自写的 description 代替），C0/C1 控制字符、Unicode 格式字符（如双向覆盖/零宽）和行分隔符会被显式转义后再展示；超长参数在 1600 字符处截断并写入 `truncated; N chars total` 提示（当前仍未展示全部内容，属于已知限制）；
6. 批准后记录本次调用的 grant 并返回 `next()`；`tools/guard` 只接受已批准本次调用，否则拒绝；
7. `tools/result` 将执行结果结算为 `executed/failed`；reader 暂停或关闭时把未结清执行清为过期/未知。

真实集成测试 `tests/p2/gate.mjs` 使用真实构建的 Guard 包、真实 Web 宿主、真实文件/进程/Web 工具和真实 `ctx.approval` waterfall。它既有测试回答者插件，也通过真实 Web 客户端审批卡片完成 Allow once/Reject 点击（不是模拟宿主或模拟工具）。它验证：

- bash 在拒绝回答时返回 `guard approval denied`，并且写入副作用不存在；
- bash 在允许一次后真正执行并写出标记；
- ask read 只能经批准后读到 ask 路径内容；
- ask grep 经批准后实际执行 RIPgrep；
- ask web_fetch 经批准后实际执行并读取本地 HTTP 响应；
- Guard 工具集、策略文件强制保护和未配置工具隐藏仍保持；
- 真实 Web 审批卡片显示命令参数并成功 Allow once/Reject，拒绝后无副作用；
- 第二次 shell 调用再次询问，cancel/unavailable 均无副作用，恶意 pre-execute allow 短路被 guard 拒绝；
- 测试回答者确实收到 bash/read/grep/web_fetch 的宿主 approval/request，并记录带命令/路径/pattern/URL 的 reason 与 displayReason。

`tests/p2/config-ask.test.mjs` 检查 ask 策略的接受、两个快照的差异、`.dsh-guard` 强制保护以及不支持/冲突配置的拒绝。

## 2.1 尚未由 P2 完成的审批边界

- 宿主 Web 审批卡片已经由真实 Firefox 点击 Allow once/Reject 验证；Guard 自有侧栏审批 UI 仍属于 P4。
- 宿主审批在无回答者或回答者返回 `unavailable` 时拒绝，这是 fail-closed；P2 gate 的回答者插件模式覆盖 `unavailable` 拒绝路径，真实无回答者场景仍沿用 P0 B 证据，P2 没有另建 headless 实例。
- 审批等待没有持久化到磁盘；P2 状态机是内存状态。持久化审计/恢复留 P3/P4/P6。
- 工具 `tools/pre-execute` 的审批目前由 Guard reader 直接调用宿主审批，而后再进入 `tools/guard`；绑定授权按调用对象生效。P2 实测确认宿主调用顺序是 pre-execute → Guard guard。
- 执行回执窗口当前为 30 分钟，超过窗口且仍无 `tools/result` 才会被 sweep 为 `unknown`；`unknown` 可能在下一次状态机操作时才出现。真实慢命令的超窗路径尚无集成用例，只有状态机单测。
- 同进程作弊插件直接调用工具定义 `execute` 绕过整个宿主管道不在第一版受信插件契约内；这一边界与后续执行层 grant 硬化记录在 [架构](../architecture.md)。

## 3. 版本化消费者服务与会话租约

Guard 插件通过 Cordis `ctx.provide('sessionGuard', ...)` 提供版本化服务（协议名 `dsh-session-guard`，major 1），不注册为模型工具。消费者是同进程受信插件；本服务不是远程身份认证层。

协议操作：

- `capabilities()`：返回协议、已知 Guard 工具、执行后端和特性；
- `establish({ sessionId, consumer, tools? })`：将一个消费者租约绑定到已经由 Guard 预设管理的宿主会话；一个会话同时只允许一个 active 消费者租约；`tools` 是可选的工具天花板，必须是 Guard 已知工具的重复-free 子集；
- `update({ leaseId, expectedRevision, tools })`：修改工具天花板，成功则 `revision + 1`；过期 revision 返回 `REVISION_CONFLICT` 与 `currentRevision`；
- `revoke({ leaseId })`：将租约置为 revoked、天花板清空，后续 Guard 工具调用被拒绝；这是消费者租约层面的撤权，不删除用户的策略信任记录；
- `close({ leaseId })`：将租约置为 closed、要求 Guard 关闭当前受管执行绑定，并保留闭状态用于阻断和幂等；关闭后新工具调用由该租约拒绝，直到新的 `establish` 租约替代；
- 服务提供的工具天花板通过独立的 `tools.guard` 检查在每次调用进入工具体前拒绝未列入的工具；它只能缩小 Guard 已拥有的授权，不能扩大用户策略；

该实现固定了“Guard 是唯一执行接入者、消费者只能提供更窄上限”的边界。模型看不到服务，也不能调用它；测试消费者插件通过宿主的 owner fetch 通道调用服务，测试框架再以浏览器同源请求驱动，不把服务变成模型工具。

真实消费者测试 `tests/p2/service.mjs`（**26 项**）验证：

- 真实服务由 Guard 插件提供，消费者插件注入并调用；未受信任的 Guard 会话 `establish` 被拒绝；
- 初始租约只允许 `read`，真实 bash 调用因租约天花板被拒绝且无副作用；
- 调用 `update` 改为 `['read','bash']` 后，新 revision 的 bash 正式执行并写出标记；
- 旧 revision 更新返回 `REVISION_CONFLICT`；
- `revoke` 后真实 read 调用被租约拒绝，且必须 `close` 后才能重新建立租约；
- `close`、重复 `close` 幂等；即使通过 Guard 状态接口重新绑定，closed 租约仍拒绝后续工具调用；关闭后新的 `establish` 租约恢复 `read`。

当前协议只实现 P2 所需的建立、权限变更、撤权、关闭四个生命周期。`establish` 只接受已经由宿主信任的 Guard 会话；`revoke` 后同一会话需先 `close` 才能重新 `establish`，测试覆盖了该冲突和 close 后可重建。`close` 后即使 Guard 状态接口重新绑定，closed 租约仍阻断调用；新 `establish` 才恢复一个合法租约。close 会先要求 Guard 释放当前绑定，用户 Guard 面板若继续工作需要重新通过状态接口 re-arm（测试中在 close 后显式调用过该接口）；消费者插件崩溃/卸载时租约不会自动释放，需要重新加载消费者并显式 close/重新建立，这项监督/订阅能力留给 P5。查询/订阅、路径级消费者上限、审批身份传递、把消费者上限映射为工具隐藏，以及远程认证属于后续阶段（尤其 P5 Team 消费者）的协议扩展；当前 `sessionGuard` 服务版本与接口是后续扩展的基线。P5 已落地 minor 1 的 `reserve/status/list/release/renew`、TTL、subject 和被拒绝的 limits/consumer approval，详见 [P5 Team 消费者](../p5/team-consumer.md)；仍不包含工具隐藏与消费者审批。

## 4. 运行与验收

P2 验收脚本：

- `npm run p2:approval`：状态机单测；
- `npm run p2:config`：ask 配置测试；
- `npm run p2:unit`：状态机、ask 配置与 ask 支持面不变式三组；
- `npm run p2:gate`：真实工具、宿主审批卡片、拒绝/取消/不可用/绕过负例集成（31 项）；
- `npm run p2:service`：真实消费者服务/租约集成（26 项）；
- `npm run p2:verify`：类型检查、构建、P2 单测、P1 普通回归、P2 gate 与服务测试。

CI `.github/workflows/p2-guard.yml` 运行类型检查、构建、P1 单测、P2 单测、P1 普通回归、P2 gate 和 P2 服务集成。P2 的环境安装与浏览器工具复用 P0/P1 的固定版本准备，禁止使用日常 DSH_HOME 或真实凭据。
