# P6 性能与缓存（H-2）

2026-12-31。对应架构复核 H-2：Guard 的 guard/pre-step 会在每次工具调用重新读取并编译策略、重新生成预览。隔离基准中，278 KB/100 工具/4000 路径的策略下 `trust.current()` 平均约 278 ms/次；1 MiB 或更多工具时会到秒级同步阻塞。

## 实现

- `readPolicyProbe(workspace)`：只读取当前选择/指针和候选目录的文件元数据，不读取或解析策略 YAML。
- 激活内按 `(generation, revision, probe)` 缓存已编译的 Guard 配置；策略内容或选择未变化时，后续 guard/pre-step 不重复读取、编译策略。
- `createGuardTrust` 按配置对象与 bwrap/unshare 可用性缓存预览文本/摘要；可用性改变会重新计算。
- 信任表 `inspect` 按数据库文件 stamp 与完整键缓存状态；审批写入会主动清除缓存，其他进程写入通过 stamp 变化失效。

缓存只影响同一个激活内的只读校验；策略出现、消失、内容/选择变化、预览可用性变化和信任表变化仍会触发重新读取、信任失效或暂停。`readPolicyProbe` 的 token 含 `.dsh-guard` 与策略文件的 inode/ctime/size/mtime 和安全形态检查。

## 验证

- `tests/p6/perf-cache.mjs`（P4 workspace 真宿主 CI job 追加执行，Node 24.22.3，固定 DSH 0.3.0-rc.1 宿主）：确认 4000 路径/236 KB 策略、工作区信任后真实 `read` 工具连续调用的 p95 阈值，并写回策略后验证 `/status` 进入 `changed`（缓存失效）。
- `p1:unit` 13；P1 Firefox 78；P2 service、P4 workspace/H-1 reload、P5 managed 本地回归通过。
- 独立微基准（同一 4000 路径策略，编译一次后）：`createGuardTrust.current()` p50/p95 约 0.10/0.18 ms。端到端真实宿主 `read` 调用（固定 DSH 包、工作区信任）p50/p95 约 13.8/14.7 ms；该值包含 DSH 工具管线和宿主开销，不能与仅 Guard 的 `trust.current()` 微基准直接比较。源宿主对照（session 信任、100/4000 路径）p95 约 7.95/8.69 ms，显示策略规模附加开销低于 1 ms。本 PR 以 `trust.current()` 的 <5 ms 目标为准，不把端到端宿主管线开销归因于策略编译。
- 目标、基线和结果来自 `.artifacts/research/review-current-architecture.md` 与本地 H-2 探针；未修改宿主、Team 或发布物。

## 边界

- 缓存不会跨 Guard 激活、Guard 卸载或会话复用；每个激活独立校验。
- 文件内容未改变但 stat 发生的场景会重新读取；依赖 stat 检测的其他 Guard 信任路径保持相同边界。
- 外部 opaque 工具采用不同的目录/信任边界：目录可用性和定义摘要不进入策略身份/H-2 热缓存键；含外部工具策略的每次新激活都需人类确认并 pin 当前定义，运行中目录变化只拒绝单个工具（见 `docs/p6/external-tools.md`）。
