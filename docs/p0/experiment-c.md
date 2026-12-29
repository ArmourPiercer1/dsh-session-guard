# P0 实验 C：普通会话的人类入口与审批轨迹

2026-12-30。命令：`npm run p0:browser`（首次安装隔离浏览器工具）后 `npm run p0:c`（可加 `-- --keep`）。
固定 rc.1 宿主 Web profile，独立 DSH_HOME、`tests/homes` 内工作区、3181–3199 端口、模拟模型；
只替换 LLM 边界。真实 Firefox headless 通过 `tests/homes/p0/browser-tools` 对宿主 Web UI 做操作；
证据写入 `tests/homes/p0/evidence/experiment-c-<时间>/report.json`（忽略）。最近一次本机运行
**44 项检查全部通过**；同一运行在仅启用 loopback 的 `unshare -rn` 网络命名空间中也通过。本机 Chromium headless shell 能启动并在简单页面上执行脚本，但宿主 Web UI
在该环境中主线程不可响应（连 document.title 的 Runtime.evaluate 也超时）；Firefox 可正常加载和操作，
因此本轮真实浏览器验收使用 Firefox。这个浏览器差异作为工具链事实记录，不当作宿主接口结论。

## 场景与结果

测试包 `tests/p0/webbundle` 是 P0 测试用 Web 插件：宿主半提供 `p0GuardWeb` 服务、三个仅 owner 可达的
`/api/p0-guard/*` 端点、一个由 answer Peer 页面注入的管理 nonce 和按 session 的待办/历史；浏览器半注册
一个 `sidebar.right.pane.tab` 面板、一个 `sidebar.right.tab.guide.entry` 入口和一个
`conversation.view` 的 “Guard Audit” 视图。`guard-strict` 预设在新建会话选择器里名为“强化管控”，
其唯一模型工具是 `guard_request`。

| 检查组 | 正例 / 反例 | 结果 |
| --- | --- | --- |
| 新建会话预设 | 新建会话默认 Standard mode；打开预设菜单能看到并选择“强化管控” | 选择后按钮显示“强化管控”；会话的 preset 为 `guard-strict`，managed=yes |
| 管理面板 | 右侧栏 guide 打开 Guard 面板；展示 session、preset、权限、sandbox、approval、revision、工具、待办和历史 | A 面板显示 `workspace-write / workspace-write / ask`；工具集精确为 `guard_request`（没有宿主平面或 `cordis_inspect`/插件管理工具泄漏） |
| 等待期间可操作 | A 等待审批时新建并写入 B 会话，等待 B 完成；切换回 A 后待办仍存在 | A 的 pending=1 保留；B 独立完成；A 之后由用户决定继续完成 |
| 右栏跟随会话 | 在同一 Web UI 切换 A/B 会话，分别打开同一 Guard 标签 | 面板 `sessionId`、preset、managed、权限与工具集随会话变化；B 是 `standard`、managed=no，工具集不含 `guard_request` 或管理操作 |
| 用户决定 | A 待办卡片点击 Allow once | pending 1→0、history 0→1、模型继续并完成；面板与模型历史一致 |
| 重复决定 | 已决定请求再次 POST 同一决定 | 409 `already-decided`；历史仍为 1，不重复记账 |
| 审批轨迹 | 会话视图环中打开 Guard Audit | 视图显示对应 session 的 `allow · revision 1 · operation review-release · reason panel` |
| 配置变更与过期卡片 | A 第二次待办在 B 页面尝试提交（session mismatch）；随后模拟配置变更 revision 1→2，再让 A 的旧卡片提交 | 跨会话提交 409 `session-mismatch`；配置变更后旧卡片标 stale，提交返回 409 `stale`；pending 仍 1、history 仍 1；页面显示错误 |
| 不抢焦点 | 待办出现前聚焦面板 note 输入；等待待办出现；再触发配置变更 | `document.activeElement` 在待办和 revision 更新后仍是 note 输入，面板/卡片没有自动聚焦 |
| 管理端点认证 | 无 Cookie；持有 launch Cookie 但没有页面 nonce；页面有 nonce | 401 / 403 / 200 |
| 普通 Agent 不能调用 | 标准会话模型先直接调用 `guard_decide` 工具名，再用 bash `curl` 访问 `/api/p0-guard/state`（无浏览器 Cookie/nonce） | 工具名是 `unknown tool "guard_decide"`；curl 得到 `HTTP:401`；标准会话完成，Guard 状态未被改变 |
| 隔离与清理 | 场景目录删除；启动 token 不落盘；Web 进程干净退出 | 全部通过；证据文本文件不包含 launch token |

## 真实宿主接口结论

- **人类通道与模型工具分离**：管理读取、决定和模拟配置变更只注册为 `ctx.connection.fetch` 路由，
  `connection.fetch` 的 owner-only 门禁之外再加一层页面 nonce。nonce 通过公开的
  `webserver/index-inject` 事件（table, peer）只注入给 `interactions: 'answer'` 且 principal 为 owner 的
  页面。普通模型工具没有 Cookie 或 nonce；标准会话的 bash 探测得到 401，直接工具名调用失败。
  端点在无 Cookie 时 401、只有 owner Cookie 时 403、浏览器页面带 nonce 时 200。
- **owner ≠ 人类**：launch token 和 Cookie 只证明 owner Peer；管理操作还需要 answer 页面才能拿到的
  nonce。P0 的 nonce 是进程级、由页面注入，并非每名人或每位审批者的强身份认证；它足以验证“模型
  工具拿不到人类能力”的边界，不宣称成为完整的多人认证方案。页面若被同源自动化脚本控制，仍然以人类
  页面能力行动。
- **侧栏与 view 公开扩展点**：`ctx.sidebarRightTabs.register` 定义 `kind`、`title`、`guide`；
  `sidebar.right.pane.tab`/`.title` 用 implementation id 注册正文与 chip；
  `conversation.view` 列表条目自动进入会话 view 环并可按 label 选择。严格 session 作用域的组件随
  会话切换重新挂载，`sessionId` 自动变化。不需要自建会话列表订阅。
- **预设选择**：`@deepseek-ai/dsh-agent-preset` 声明的自定义 preset 出现在新建会话的预设选择器；
  选择的 id 在首个模型步骤前成为会话组合，面板和 guard 服务都以宿主记录的 preset 为准。
- **过期与重复**：宿主层没有内置的审批超时；测试服务的 revision 与 pending 状态由 Guard 状态机负责。
  session mismatch 拒绝跨会话复用卡片；revision 变更使旧卡片 stale；already-decided 拒绝重复提交；
  在 UI 中这些拒绝都被显示为面板错误而非静默成功。
- **不抢焦点**：基于 slot 的 React 面板在轮询和卡片状态更新时保持不变的关键 DOM；输入焦点保留。
  这不是宿主强制保证，而是客户端扩展自身的行为，验收用例用 activeElement 断言。

## 未在 C 证明 / 边界

- 没有改动宿主内建的 Trajectory 视图；审批摘要是新增的“Guard Audit”会话视图（同一 view 环）。
  把摘要嵌入内建轨迹、显示更多事件字段与导出是后续产品工作。
- 管理 nonce 注入依赖 answer 页面的 `webserver/index-inject`；未验证多用户/多页面 nonce 隔离。
  P0 只证明模型工具与 HTTP 无凭证调用不能到达端点，不证明对浏览器拥有者的内部攻击防护。
- 未运行 Auto 权限模式和真实 Web 审批卡（`ctx.approval`）。本轮“待办卡片”是 Guard 测试服务的
  状态机卡片，不是宿主 user-approval 的 composer 卡；真实 approval 生命周期由 B 的接口验证覆盖，
  Web 的 owner 页面卡由后续 P2/P4 实现。
- 强化 preset 只含测试工具；未实现完整工具权限面板字段、Web/MCP 开关、持久配置或审计导出。
  `guard-strict` 没有 `cordis_inspect`/`plugin_manager`，标准预设仍有这些宿主既有工具；本实验不修改
  标准预设。产品化的强化模式必须继续关闭可绕过传输层的进程内工具（尤其 `dsh-tool-cordis`）。
- Firefox 是真实浏览器但不等同于 Chrome/WebKit 兼容验收；宿主正式支持的浏览器组合在 P4/P6 复核。
  浏览器工具与本地运行库只装在忽略的 `tests/homes` 内，不安装系统包、不写入用户日常 DSH。
