# P4 普通会话权限面板（P4a/P4b 已合入；信任作用域已实现；产品残余仍开放）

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

F4/F6 补测（2026-12-30）：`tests/p4/routes.test.mjs` 已覆盖 fake-host 路由的缺人类 peer、无 deviceHub、错误 origin/site、GET、多余/缺少字段、trusted 状态下 details 不可用不泄露 preview/digest、details 不改变 pending 且 commit 仍须原 peer/page、policy-save 隐藏 iframe navigation 和精确表单键。真实浏览器中的 200-unavailable UI 轮询呈现仍待补测。

## 策略文件选择与只读回退（P6 启动硬化）

- `.dsh-guard` 直接子级中符合安全文件名的 `.yaml`/`.yml` 是策略候选；`policy.active` 是工作区级活动文件指针。没有候选时以只读回退启动（自动生效、不写信任表，只开放 read），面板显示「仅可查看」并提示创建；多个候选且无有效选择时同样回退，并在右侧面板显示文件选择。指针由人类操作写入，选择本身不增加信任；之后仍必须 preview/commit。
- 选择文件后，当前激活失去旧配置，下一次状态轮询显示待确认；不会自动信任，也不会在轮询中清掉用户刚打开的预览。已选择文件、来源或身份变化会触发同样的重新确认。`readPolicyDocument`/`writePolicyDocument` 跟随活动文件；多文件未选择时拒绝无目标的保存。
- 已经确认过策略的激活失去策略（删除、多个文件但无有效指针、指针被移除）时暂停，而不是自动回退到只读；因此相对已确认范围不会扩大 read。新激活或插件重载也会在回退前查询该用户+工作区+预设的信任记录：只要曾保存过已确认策略，策略缺失或歧义同样暂停；只有从未确认过策略的新工作区才自动进入只读回退。只读回退也不满足 `sessionGuard.establish` 的人工信任门槛。P1 的启动回退用例使用从未确认过工作区信任的新会话；P4 真实宿主用例验证工作区信任后新建/重载 Agent 在歧义与缺失策略下暂停。
- 面板显示当前仅可查看的原因、文件选择器及选择结果；缺少配置文件时保留创建入口。真实 Firefox P1 回归验证**新会话**缺失目录回退、只读工具集为 `read` 且实际可读、**新会话**多文件回退、明确选择 `strict.yaml` 后确认；同时验证已确认会话移除策略/移除指针后暂停。`p1:unit` 覆盖候选发现、空/无效指针回退、回退自动信任不落盘、自动采用工作区信任后失去策略的暂停，以及 100 路径/12 层目录策略。
- 边界：回退只开放 read；非法/不安全策略仍显示定位并停用工具，不是回退。策略候选 URI 请求体按 12 倍 1 MiB 原始文本上限接收以容纳 URL 编码；解码后的策略仍受 1 MiB 限制。活动策略是工作区级单例，当前工作区信任表仍按 `(user, root, preset)` 生效；不承诺每个会话同时使用不同工作区策略。

## 信任作用域（仅本会话 / 保存到工作区）

- `createGuardTrust` 的人工确认现在必须显式选择 `session` 或 `workspace`。`session` 只存在于当前 Guard 激活的内存中，不写入 SQLite 信任表，其他会话/重启后的激活不会继承；`workspace` 才写入原有的 `(user, root, preset)` 信任行，按既有语义供本工作区其他 Guard 会话使用。
- 会话作用域处于活跃状态时再次请求变更会给出新的挑战，让人类重新确认或升级为工作区信任；预览和取消保留原有 session 信任，不会静默写入磁盘，也不会被状态轮询清掉预览。若同一配置的 workspace 信任已经存在，或同一配置的 workspace 信任在等待确认期间由其他会话建立，显式选择 workspace 会采用该现行信任而不递增其 revision，避免无故使其他会话重新确认。session scope 的 `trustRevision` 是实例内计数，不是工作区 SQLite revision，两者不做数值比较。策略文件内容/身份变化仍立即使该激活失效。会话作用域不改变策略文件本身仍是工作区共享文件这一事实。
- `/dsh-session-guard/commit` 的启用/重新加载必须带 `scope=session|workspace`；缺失或无关值返回 `invalid`，取消操作不需要 scope。`/dsh-session-guard/details` 返回当前 `scope`。
- 面板在确认预览中显示“仅本会话”与“保存到工作区”两个按钮和范围说明；受信任状态显示当前信任范围。共享工作区范围警告仍保留，用于说明保存策略文件会影响本工作区。
- 验证：`npm run p1:unit`（5 项）覆盖会话作用域不写信任表、同一用户/工作区/会话的另一激活不继承、只有显式 `workspace` 才持久化、预览/取消保留 live session、显式晋升采用已现行 workspace 行及等待期间竞态采用；`npm run p4:unit` 验证缺 scope 的 commit 被拒绝并核对传给 activation 的 scope；`npm run p1:ordinary`（**68 项**）真实 Firefox 首次以“仅本会话”信任，验证 Trusted 后更改权限的预览在 1.5s 轮询后仍保留、取消保留 session 信任、显式晋升到 workspace，再在保存策略后以“保存到工作区”重新确认；`npm run p4:workspace:p0` 真实宿主验证同 root 第二会话不继承第一会话的 session-scope 信任，显式 workspace 确认后才共享；P2 service 26 项、P2 gate 31 项和 P5 managed 回归通过。
- **仍有残余**：H5 已由 `p6/officer-policy` 关闭（自动 ask→Officer 配置迁入工作区策略、进入预览/信任绑定、范围受策略 read allow 约束，旧 profile 设置 fail-closed）；H3 自动 ask 真实撤权/父 dispose 负例、设置持久化/队列、跨进程写锁/TOCTOU 硬化、双面板一致性、最终完整 P4 独立审查。不能据此宣称 P4 完整完成。

## P4b 策略读取、候选预检与 CAS 保存（进行中）

- `readConfigCandidate` 是纯候选解析器：校验工作区、策略语法和可表示性，使用 `pending:<digest>` 虚拟 sourceId；不写盘、不进入 trust store。即使 `.dsh-guard/policy.yaml` 不存在也可校验候选。
- `readPolicyDocument` / `writePolicyDocument` 对 `.dsh-guard`、`policy.yaml` 做真实目录/普通文件/硬链接/符号链接检查；写入用同目录临时文件、fsync 和 rename，`.dsh-guard` 以 0700 创建、文件 0600；若当前文件版本与 `expected` 不一致抛 `PolicyConflict`。初始缺失时可创建 `.dsh-guard` 和 `policy.yaml`。
- Owner 路由：
  - `POST /dsh-session-guard/policy` 读取当前策略文件（`exists/content/digest`）；不可读/source 形状错误返回 `unavailable`。
  - `POST /dsh-session-guard/policy-candidate` 只接收 `id,content,expectedDigest`；读取并校验当前文件版本后，若与 `expectedDigest`（缺失文件用空串）不符返回 `stale`；否则通过 `validatePolicy` 生成候选权限预览，返回 `preview`、`previewDigest`、内容 `configDigest`、policy revision、`current` 和一次性 `challenge`/`expires`。challenge 绑定 owner peer、页面、session/workspace 和当前版本；不写盘、不确认 trust。
  - `POST /dsh-session-guard/policy-save` 只接收 `id,challenge`，要求隐藏 iframe navigation（`sec-fetch-user`/iframe/navigate）而非普通 fetch；校验 challenge 绑定和过期后，先用 `writePolicyDocument` CAS 校验当前版本再写入；成功后返回 `saved`，调用 workspace invalidation 检查同 root 其他会话并取消旧 trust pending/当前绑定，**不自动信任**；版本冲突返回 `stale`，token 失效/重放返回 `invalid`。UI 必须在保存后重新走 preview/commit 确认。
- `validatePolicy` 经 `ensure()` 可能创建/回收 activation 条目，不是零副作用；`readConfigCandidate` 纯解析。`previewDigest` 包含虚拟 sourceId，不用作写入 CAS；保存使用内容 `configDigest`/真实文件 digest。`createGuardTrust` 的 `fresh()` 拒绝 `sourceId: pending:*`。
- bwrap 不可用映射为 `unavailable`，不误报为策略无效。
- 产品面板编辑 UI 同时注册在既有 `conversation.input.dock` 和右侧栏：
  - 受信/暂停/待确认等可见状态提供「编辑权限策略」；读取 `/policy` 后显示 textarea，文件缺失时载入最小权限模板并支持从面板创建初始策略；`/policy` 同时返回同 workspace 的 Guard 会话列表，编辑器显示共享工作区信任范围警告与受影响会话 ID；
  - 「预览更改」调用 `/policy-candidate`，在编辑器内展示候选生效权限和逐行 raw YAML diff；任何编辑会清除旧 challenge；
  - 「保存策略」在受信点击 handler 内直接把 challenge 提交到隐藏 iframe（navigation/用户手势），不做异步后再 submit；普通 fetch 保存会被拒；保存不会自动信任，配置或来源实际变化时界面回到待确认，用户需再次 Review/Reload 并确认（同内容且来源未变时既有信任可保留）；
  - 保存失败（stale/invalid/unavailable）显示提示，stale 关闭编辑器，用户必须重新加载/预览；
  - 取消编辑不保存；页面 error / busy 状态与 aria-busy 更新；缺少 userActivation 时给出提示而不是静默失败；隐藏 iframe 导航有 15s 超时复位；保存 saved/stale 清空旧 details；异步 policy/candidate 读回带 sessionRef 防跨会话串写。
### 自动 Ask → Officer

- 自动 ask→Officer 配置现在来自工作区策略顶层 `officerAsk`（`p6/officer-policy`；旧 profile `officerAsk` 被明确 fail-closed 忽略并在 Officer 面板提示）。策略按精确工具名映射到 `{ allowedPaths, checkItems, skills?, timeoutMs? }`；没有通配，未知工具或没有 ask 的工具、空 `allowedPaths`/`checkItems` 均被拒绝。只有列出的工具的 Guard ask 才会先进行建议性 Officer 审查；未配置时默认不自动委托，其他 ask 直接走宿主 approval 卡片。插入逻辑见 `packages/dsh-adapter/src/tools.ts`，Guard 侧由 `packages/session-guard/src/officer-hub.ts` 的共享 hub 调用 P3 `guardOfficer.review`。自动 ask 的 Officer 审查上限为 min(配置 timeoutMs, 120s)。`allowedPaths` 必须是工作区内具体路径，且对能读取的委托工具是该策略下无需批准的 read allow；无 read effect 的委托工具只能使用同一策略其他已选工具允许读取的路径。Officer 不会覆盖策略 read deny，其结论仍只是建议，不能授权执行。详见 [P4 H5：自动 ask→Officer 策略](../p6/officer-policy.md)。
- `officerAsk` 进入预览“自动 Officer 委托（仅建议）”段和预览摘要/activation 身份；策略或范围变化会让既有信任失效并要求重新确认。`officer/state` 的 `delegatedTools` 来自当前受信 activation 的策略配置，而不是静态 profile。
- 自动 ask 的 envelope 含 `askId`、`tool`、`effects`、`summary`、`reason`、`details`、`workspace`、`policyRevision`、`trustRevision`（Guard 回调用当前受信 activation `details()` 解析委托并取得）、`allowedPaths`、`checkItems`、`skills`、`callId`；hub 状态含 kind/state/decision/settledBy。Officer 审查上限 min(timeoutMs, 120s)；宿主卡片只显示 Officer decision（不显示模型可控 reason），并明确建议不可信、详情见 Officer 面板。
- 边界（H6 修订）：自动 ask 的 Officer 审查是**建议性**的，绝不直接授权。Officer 审查结束（批准/拒绝/超时/失败）后，reader 仍必须经过同一宿主 approval 卡片；只有用户在宿主通道批准才 allow-once/执行。用户可在面板对运行中的 Officer 审查接管为 Approve/Reject/Hand to me，但这只设置建议，不改变工具批准结果。若 Guard detach/撤权发生于审查期间，reader 在弹出宿主卡片前用 validLease 失败关闭并拒绝。
- 申请卡片顶栏明确所有 Officer 审查均为建议性；自动条目显示后继 Guard grant/拒绝与 execution receipt。
- 产品面板显示所有审查均为建议性；ask-bound 条目标记工具、effects、policy/trust revision、允许路径和摘要，并明确「仍需宿主审批卡片批准」。
- P1 真实宿主测试保留自动 ask：`glob` 由策略 `officerAsk` 委托，Officer 子 Agent 给出批准建议后，真实 host `approval/request` 仍由 P2 approval-answerer（模拟人类通道）allow，工具才执行；随后一次 `glob` 的 Officer 建议批准但宿主通道 reject，实际工具调用被拒。P1 断言 Officer 建议被覆盖（卡片显示 Officer approved 但 Guard: denied）；UI 分别显示 Guard grant 与 execution receipt。P1 对自动 ask 也使用真实可见的宿主审批卡片（P2 answerer 模式 pass，Web 卡片点击 Allow/Reject），不再由模拟 answerer 直接决定。P1 另有 H1 断言：模型输出 approve+reason='timeout' 时 UI 按权威 settledBy 显示 Officer approved，而不是按 reason 显示 Expired。H5 增量还验证策略/预览可见性、Officer 子 Agent 尝试读取策略不允许的 secret 被拒绝、旧 profile `officerAsk` 不产生 Officer 子 Agent；P1 ordinary 本地 **83 项**通过。

- **右侧栏权限面板**：`guardClient` 注入 `sidebarRightTabs`，注册 `sidebar.right.pane.tab`/`.title` 与 guide 入口 `会话权限控制`/`Session permission control`，使用同一 Panel；原 `conversation.input.dock` 仍保留作紧凑入口以保持 P1/P2 基线，两处同时打开时各自轮询同一会话状态。P1 真实 Firefox 点击 Open right sidebar 并打开该面板。

- **Officer 人工审查（进度/接管）**：owner 路由 `/dsh-session-guard/officer/state|start|takeover|cancel`（沿用 owner/human peer 与 binding 校验）驱动 P3 `guardOfficer` 服务；面板在 Officer 可用时显示「交给 Officer 审查」，可填标题、检查项、允许路径、技能；审查中显示状态并可 Approve/Reject/Hand to me/取消；完成显示决定/理由/证据/不确定性；任务仅存在内存并随清理取消。页面常驻提示区分**手工建议性审查**（不绑定 ask、不批准/执行）和 ask-bound 审查。真实 Firefox（P1）验证了结构化批准、延迟 5s 结果下的用户接管及等待后迟到结果不覆盖、用户取消、页面 advisory 告警。自动按策略工具名路由见上一节；Officer 配置随工作区策略，旧 profile 设置 fail-closed 忽略。取消显示为已撤回，timeout 显示已过期，human-takeover/officer-error/officer-unavailable 有本地化；allowedPaths 无效路径返回 bounded 错误，不再带 raw ENOENT 路径。
- 测试：`tests/p1/guard/config.test.ts` 覆盖候选规则变化、缺失文件、候选不得进入 trust、policy 读写/冲突/初始创建；`tests/p1/ordinary.mjs` 覆盖 policy read、候选有效/无效/不同规则/不写盘/未绑定/过期版本、CAS save 冲突、成功写入、一次性 token 重放、普通 fetch 保存被 403、隐藏 iframe/用户手势保存、source symlink 拒绝、产品编辑器预览/逐行 diff/save/重信任、共享工作区范围警告、缺失文件从面板创建初始策略（含模板全文和 0700/0600 权限）以及 Officer UI 的批准/接管。P1 ordinary 当前 **63 项**通过（含真实宿主卡 Allow/Reject 自动 ask、Officer 建议覆盖、延迟接管、取消、自动 envelope、H1 authoritative-status、Guard approval/execution receipt、右侧栏权限面板）。同 root 第二个会话与长运行 bash PTY 的自动撤权真实宿主回归已由 `tests/p4/workspace-revoke.mjs` 覆盖（固定 DSH 0.3.0-rc.1 + testkit，CI job `p4-workspace`）。F4/F6 的 fake-host 路由负例由 `tests/p4/routes.test.mjs` 覆盖（`p4:unit`，CI boundaries）。
- 独立审查 `.artifacts/research/review-p4b.md`（候选基础）残余 Blocker 0；新增 save 的审查 `.artifacts/research/review-p4b-save.md` 结论残余 Blocker 0但列出 NH1/NH2/NH3：
  - NH1 已修：save 改为 navigation/隐藏 iframe 手势，P1 加普通 fetch 403 和 iframe 成功保存断言；
  - NH2 代码已修：save 成功后调用端内 workspace invalidation，并清理同 root 其他会话的 route pending/records、取消旧 trust pending；真实双会话/长运行 PTY 回归已由 `tests/p4/workspace-revoke.mjs` 覆盖；不同 workspace/fake-host spy 仍待补；
  - NH3 已在本作用域增量实现：新确认必须显式选择 session/workspace；workspace 按原有 `(user, root, preset)` 共享，其他会话继承；session 只在当前激活内生效；预览/取消保留原有 session 信任，workspace 行存在时也要求人类显式选择，显式晋升且配置相同不会递增 trust revision。仍需保留“共享工作区范围”提示，不能宣称 session 是持久化隔离。
  - 其他审查项：CAS 写路径仍为同步 CAS+rename，无跨进程锁/目录 fd 相对写，属于后续硬化；save 写失败/写后读回失败仍 cancel 并报告 unavailable；token ticket 的 digest 未使用；无目录 fsync；这些留待 UI 前/后继续处理。NH2 复审补充的测试中同 root 双会话与长运行 PTY 已补；旧 pending、不同 workspace、fake-host spy 尚未补；跨进程/另一 DSH 实例不覆盖。`makeKey` 也拒绝 pending sourceId。

### P4b 编辑器 UI 独立审查

`.artifacts/research/review-p4b-ui.md`：残余 Blocker 0，无自动信任、静默扩权、模型可达写策略、XSS/注入或凭据泄露；编辑器/旧按钮不残留。H1（共享工作区信任与产品承诺）现在通过显式 session/workspace 选择和共享范围警告处理，会话作用域不等于持久隔离；H2 文档一致性已随本节和“尚未完成”清单修正；M1（手势特性提示）、M2（iframe timeout）、M3（保存后清 details）、M5（sessionRef 防串会话）已修；M4/M6/M7 部分保留；跨会话/PTY 回归已由 `tests/p4/workspace-revoke.mjs` 覆盖。

### P4b 人工 Officer UI 独立审查

`.artifacts/research/review-p4b-officer.md`（HEAD b058682）：残余 Blocker 0；人工 UI 可作为 P4 内部增量，但不能作为自动 ask 路由基础。
- H2 已修：页面显示 advisory-only 告警；决定文本不可信说明。
- H3 仍是自动 ask 前置门禁：人工 job 的内存状态/固定标题/仅 parent 归属不满足未来自动 review 的接管与展示；自动路由前需要共享 registry 和稳定 envelope。
- M1 已修：status hidden/失败分支同步清 `officerRef`；M3 已改：取消/超时/接管/失败状态本地化；M5 已改：P3 `canonicalAllowed` 捕获 realpath/stat 错误并返回 bounded 文案。
- 仍保留：同源页面 bearer reviewId/peer-page 绑定未收紧（M2，当前单 owner 模型）；Officer 文本展示层脱敏未做（M4，已有 advisory 提示）；页面关闭/父 session dispose 不取消 review（M6，仅超时/手动取消/插件 clean 清理）；one-active 无队列（M7）；补充负例/超时/模型失败等测试（M10）。

### P4b 自动 Ask→Officer 独立审查

`.artifacts/research/review-p4b-autoask.md`（基线 369dc90，含 1cead2d 侧栏）：**残余 Blocker 0，但不应按“安全的自动审批/P4 完成”合入 main**；必须修 H1–H6。已修/仍开放：

- H1（已修）：P3 `OfficerDecision` 增加权威 `settledBy`（officer/user/timeout/error）；hub 不再从 reason 推断，UI 不再按 reason 显示过期/用户接管/失败；H1 P1 测试验证 approve+reason='timeout' 仍显示 Approved。P3 仍需独立复审新增字段。
- H2（H5 改写后）：Guard 回调不再使用静态 `handles(tool)`；每次 ask 都从当前受信 activation `details()` 解析策略委托并取得 trustRevision，未委托、未受信、配置变化或 details 异常都返回 undefined，直接回退宿主 approval。`details()` 在检测到配置变化时仍可能 detach，这是 fail-closed 行为而不是旧的 profile 风险。
- H3（代码部分修）：Guard detach/agent-preset/agent-disposed 触发 `officerHub.cancelSession`；活跃 ask 的 Officer review 会被取消。reader 在 Officer 完成后、宿主卡片前以及宿主批准后、decide/consume 前都重新校验 validLease；撤权直接拒绝，不记允许或弹卡，并取消遗留 approval 记录；真实撤权/父 dispose 负例测试仍缺。
- H4（已修）：reader 通过 `reportOfficer` 回写宿主 Guard approval（allowed/denied/fallback/apply-failed/expired/cancelled）与 toolResult execution（executed/failed）；UI 将 Officer 建议、Guard grant 和 execution receipt 分开显示；批准窗口现在从 Officer 审查结束、宿主卡片打开时起算；宿主卡只显示 Officer decision（advisory/untrusted，reason 只留 Officer 面板）；Officer 完成后、宿主卡后 decide/consume 前均复核 validLease，失败时收尾 approval 记录。P1 真实宿主卡验证 Officer approve + 卡 Allow → glob 执行、Officer approve + 卡 Reject → 工具被拒；TTL/apply-failed/execute-failed 测试仍缺。
- H5（已关闭，`p6/officer-policy`）：`officerAsk` 已迁入工作区策略并进入预览/信任身份；按精确工具名校验、无通配，`allowedPaths` 必须落在策略 read allow 内并拒绝 `.dsh-guard`/工作区外/ask/deny 路径，`checkItems` 非空有界；旧 profile 设置 fail-closed 忽略。Officer 只读子会话不覆盖策略 deny；自动委托仍只是建议，宿主审批卡仍是唯一授权。手动 Officer 的 `allowedPaths` 仍由人类在面板选择（显式人类动作）。
- H6（授权风险按架构关闭、建议注入风险保留）：自动 ask 的 Officer 结论不授权，所有实际 grant 都来自宿主用户卡片；trusted checkItems/allowedPaths 与 P3 prompt 限制建议；宿主卡只显示 decision，不展示模型 reason，减少社会工程面。提示注入仍可能影响用户看到的建议，UI 明确为不可信建议；用户仍是授权决定者。
- M2/M4/M6/M7/M9/M10 等和完整负例矩阵仍记录在报告中。H5 的策略可见/最小范围关闭不改变 P4 自动 ask 的建议性定位，也不宣称安全自动审批或 P4 完成。

## 审查指出的 P4 High 设计前置项（尚未实现）

1. 信任作用域：已实现 per-activation 内存 session scope + `(user, root, preset)` workspace 持久行 + 显式 scope；`session` 不落盘、不跨激活继承，`workspace` 仍共享。持久会话/跨重启审计未实现，不作为本增量承诺。
2. 候选预检/写入：P4b 已有候选预检、内容 CAS、一次性 token、source 形状检查、符号链接安全写，以及产品 UI 的预览/逐行 diff/明确保存/初始创建/重信任真实 Firefox 流程；仍需最终独立审查与 cross-process/TOCTOU 硬化。previewDigest 绑定 sourceId，写入后必变，不能拿旧 challenge 做“写入即确认”。
3. ask→Officer 接线：自动 ask 委托已由工作区策略 `officerAsk`、dsh-adapter 的 askOfficer 回调和共享 `officer-hub` 实现；配置进入预览/信任并在变化后要求重新确认，旧 profile 设置 fail-closed。仍缺 UI 直接编辑/专用持久化（当前随策略文件编辑/保存）、队列、跨进程 registry，以及自动失败/超时/取消回退的更完整真实宿主负例。非委托/回退保留宿主 Approval 卡片，Officer 建议不授权。

## 尚未完成

- 右侧栏/输入 dock 双面板共享会话状态的一致性与 O(n) 轮询去重（两者同时打开时可能各自请求/各自 notice）；P1 已打开右侧栏但未做双面板操作一致性测试。
- 信任作用域：仅本会话与保存到工作区的显式区分已实现并验证；持久化信任仍按共享工作区范围生效，这是产品明确的 workspace scope，不再宣称未实现本会话作用域。
- 工作区级保存重启后的行为；同 root 第二会话/长运行 PTY 自动撤权已由真实宿主回归覆盖（`tests/p4/workspace-revoke.mjs`，CI `p4-workspace`）。
- P2 ask 自动路由由工作区策略 `officerAsk` 和共享 hub 实现，配置随策略预览/信任；仍需按 effect/更细粒度配置、队列、跨进程 registry、以及完整自动 ask 失败/超时/取消回退的负例真实宿主测试。人工 Officer 审查/进度/接管 UI 仍为 advisory。
- 编辑 UI/范围警告/手势超时修复与人工 Officer UI 的复审（review-p4b-officer.md 残余 Blocker 0；H2 advisory 已修；M1/M3/M5 已修；M2/M4/M6/M7 等记录）；自动 ask 的策略配置/缓存 hub 增量尚未做最终独立复审；当前未完成 P4。
- 完整 P4 真实 Firefox 回归与独立审查/CI；H5 策略范围增量关闭后，仍未完成的是自动 ask 撤权/父 dispose 完整负例、队列、跨进程写锁/TOCTOU、双面板一致性及其余已列残余，不能视为 P4 完成。

## 既有事实与接口

- C 证据：右栏标签、会话 view、owner-only 管理端点及页面能力测试见 [实验 C](../p0/experiment-c.md) 与 `tests/p0/webbundle/client.js`。
- P2 的 host approval 卡片已真实验证（`tests/p2/gate.mjs`）；P3 的 Officer 引擎与 `guardOfficer` 服务见 [P3 Officer](../p3/officer.md)。
- 现有 Guard 路由在 `packages/session-guard/src/routes.ts`，受信状态与预览文本由 `trust.ts`/`preview.ts` 产生。后续写入 API 必须先处理“候选内容预检/差异/确认后写入”和全局 trust store 的并发语义，不能绕过现有确认。
