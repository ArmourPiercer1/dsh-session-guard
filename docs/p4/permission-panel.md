# P4 普通会话权限面板（P4a 已合入，P4b 进行中）

P4 目标：在 C 与 P2 已验收的基础上接入右侧「会话权限控制」面板、配置差异确认与持久修改；先完成用户审批，再接入 Officer 进度与接管；配置保存使用预期版本，冲突时重新确认。P4a 权限详情/面板增量为 PR #10（merge `16f11e8`）已合入 main；P4b 继续完整 P4，尚未完成。

## 已完成的首个增量（P4a，已合入）

- Guard 受信激活新增 `trust.details()` / `GuardActivation.details()` / `GuardHostActivation.details(sessionId)`，返回当前受信配置的 `trustRevision`、`preview` 文本与 `digest`。`trustRevision` 是人工确认递增的 trust store 修订，与每次 activation 内部的 policy revision 分开命名；`digest` 取自绑定时的 previewDigest。
- 新增 owner 路由 `POST /dsh-session-guard/details`；仍使用现有页面同一来源/人类 peer 校验。它只返回已受信配置的预览和修订，不接受写入。读取路径需要走当前受信校验，检测到配置/信任变化时可能触发 Guard 的 suspend/detach（再次进入待确认），因此不是绝对无副作用的只读查询；它不会创建 challenge 或接受确认。
- 现有 Guard 面板在受信状态显示「当前生效权限」及 `受信任修订`，不再只在待确认预览中出现权限文本；details 每 5 秒重取并在失败时显示当前配置不可用，之后的变更可刷新。此增量不改变信任/确认动作或权限执行。
- `tests/p1/ordinary.mjs` 增加五项面板/API 断言（生效权限、details API 的 trustRevision/preview、受信任修订 UI、无 Cookie 401、未绑定会话 403），当前该普通会话回归共 **26 项**通过；P1/P2 单测通过。

## 独立审查（当前增量）

`review-p4.md` 与 `review-p4-followup.md` 的结论是当前 details API/Panel 无 Blocker，可保留并并入后续 P4；F1/F2/F3/F5 实质关闭，F4/F6 部分修复：

- F1：details 的修订改为 `trustRevision`，与 activation/policy revision 区分，文档/客户端/测试同步；
- F3：details 的 digest 使用确认时绑定的 `previewDigest`，不重新生成；
- F4：P1 普通会话测试新增无 Cookie 401、未绑定 session 403；
- F5：断言覆盖 details API 的 preview 工具列表与受信任修订，UI 修订号取自 API 而非硬编码；
- F6：details 每 5 秒重取；200 返回 `outcome: unavailable` 也显示“暂时无法读取当前权限，将自动重试”，每次请求取消上一在途请求并用序号防止乱序，失败提示带 status 角色；
- F2：文档说明 details 仍可能在检测到配置变化时触发 Guard suspend/detach，不能称为完全无副作用。

F4 残余：缺少 fake-host 路由负例覆盖非 answer/无 deviceHub/错误来源/GET/多余 field/trusted 后 c=None 不泄露 preview、details 不应影响 pending/records。F6/F4 测试残余和 200-unavailable 真实用例列为后续 P4 补测。

## P4b 候选预检基础（进行中）

- `readConfigCandidate(context, registry, text)` 是纯候选解析器：校验工作区、策略语法与可表示性，计算候选内容 SHA-256，使用 `pending:<digest>` 虚拟 sourceId，不写盘、不进入 trust store；即使 `.dsh-guard/policy.yaml` 不存在也可校验候选（工作区必须真实存在）。
- `GuardActivation.validatePolicy(content)` / `GuardHostActivation.validatePolicy(sessionId, content)` 与 owner 路由 `POST /dsh-session-guard/policy-candidate` **只接收字段 `id,content`**，返回候选生效权限预览、`previewDigest`（包含虚拟 sourceId，不能作写入 CAS）、`configDigest`（候选内容 SHA-256，可供后续保存校验）、策略 revision。该路由仍只允许 owner page、同源；**不接收 `expectedDigest`，不生成或存储一次性 challenge，不写盘、不确认 trust**。`validatePolicy` 经 `GuardHostActivation.validatePolicy` 的 `ensure()` 可能创建/回收 activation 条目，因此不是零副作用的查询；`readConfigCandidate` 本身是纯解析。
- 已在 `tests/p1/guard/config.test.ts` 增加候选解析/不同规则/候选不得进入 trust 的断言，在 `tests/p1/ordinary.mjs` 增加真实宿主候选有效、无效、不同规则、不写盘和未绑定 403 断言（P1 ordinary 当前 **31 项**）。候选路由的 bwrap 不可用使用独立 `PreviewAvailabilityError` 映射为 `unavailable`，不再误报为策略无效。
- 尚未完成写入：没有 `expectedDigest`/CAS、没有一次性 challenge 存储或 save route、没有 policy read/写入、没有 UI 编辑器/差异展示，候选也不检查 `.dsh-guard`/`policy.yaml` 的符号链接/硬链接。下一次 P4b 增量先完成 policy read、source 形状检查、内容 CAS、challenge 校验、确认后写入和对应 Firefox 测试，再接编辑面板和右侧栏。`previewDigest` 不可作为写入 CAS；保存必须使用 `configDigest`/真实文件 digest。`createGuardTrust` 的 `fresh()` 已拒绝 `sourceId` 以 `pending:` 开头的候选配置，避免候选进入 trust store。

### P4b 候选预检独立审查

`.artifacts/research/review-p4b.md`（worktree 与主仓副本）结论：残余 Blocker 0，候选预检增量可保留并继续 P4b。已修/记录：

- H1：文档/PR 原先误称路由接收 `expectedDigest`、生成一次性 challenge；已改为实际的 `id,content`、无 CAS/challenge、无写入。
- H2：候选 `previewDigest` 含虚拟 sourceId，不能作写入 CAS；返回字段已明确 `previewDigest` 与内容 `configDigest`，后续保存必须用 `configDigest`/真实文件 digest。
- H3：`createGuardTrust` 拒绝 `sourceId: pending:*`，加测试防止候选配置进入 trust store。
- M1：bwrap 不可用以 `PreviewAvailabilityError` 映射为 `unavailable`，不误报策略无效。
- M3：候选测试增加不同规则、不写盘、未信任/未绑定路由、候选不得信任等断言；P1 ordinary 31 项。
- M4：文档明确 `validatePolicy` 经 `ensure()` 可能创建/回收 activation 条目，不是零副作用查询。
- M2（source 形状/符号链接）与真正写入/CAS/challenge/UI/trust scope/ask→Officer 留待下一增量；保存实现前必须先补。

## 审查指出的 P4 High 设计前置项（尚未实现）

1. 信任作用域：当前 `(user, root, preset)` 全局行使同工作区新会话可自动继承确认。P4 需要明确“仅本会话”与“保存到工作区”的信任/生效边界，避免其他会话未经确认扩权；最小方案是 per-activation 内存会话记录 + workspace 持久行 + 显式 scope，如需持久会话/审计则升级 trust schema 与迁移。
2. 候选预检/写入：P4b 已有纯候选解析/预览，但写入仍未实现；preview digest 绑定 sourceId（inode/ctime），写入后必变，不能拿旧 challenge 做“写入即确认”。仍需候选 source 形状检查、内容 CAS、一次性 token、符号链接安全写、明确确认/写入顺序的测试。当前没有写入 API。
3. ask→Officer 接线：P2 的 ApprovalBroker 仍是 createReader 局部对象，宿主 approval 通道不携带稳定 ask 元数据；需要 AskCenter/adapter 接线和稳定 envelope（askId/parent/workspace/policyRevision/trustRevision/actor），并在用户预配置后才允许 Officer 的 allow-once。人类审批仍保留宿主的 Approval 卡片。

## 尚未完成

- 右侧栏 `sidebarRightTabs` 入口和权限面板（当前面板仍是 `conversation.input.dock` 中的既有 Guard 组件）。
- 权限编辑/初始 `.dsh-guard/policy.yaml` 创建；候选策略预检、权限差异展示、明确确认后写入；工作区级保存对受影响会话的提示，以及避免其他会话未经确认扩权。
- 会话级 vs 工作区级的持久修改区分、保存的预期 revision/版本冲突、失败重确认与重启后的行为。
- P2 ask 到 Officer 的用户路由、进度、证据/不确定性展示、真实接管按钮；`guardOfficer` 服务已由 P3 合入但尚未接入普通会话审批。
- 完整 P4 真实 Firefox 回归与独立审查/CI；当前只做 P3 合入与 P4 首增量的开口，不能视为 P4 完成。

## 既有事实与接口

- C 证据：右栏标签、会话 view、owner-only 管理端点及页面能力测试见 [实验 C](../p0/experiment-c.md) 与 `tests/p0/webbundle/client.js`。
- P2 的 host approval 卡片已真实验证（`tests/p2/gate.mjs`）；P3 的 Officer 引擎与 `guardOfficer` 服务见 [P3 Officer](../p3/officer.md)。
- 现有 Guard 路由在 `packages/session-guard/src/routes.ts`，受信状态与预览文本由 `trust.ts`/`preview.ts` 产生。后续写入 API 必须先处理“候选内容预检/差异/确认后写入”和全局 trust store 的并发语义，不能绕过现有确认。
