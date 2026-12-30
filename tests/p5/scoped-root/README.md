# P5 复核 · 单一受管预设与 Agent 工具注册表

2026-12-30 · [Issue #16](https://github.com/ArmourPiercer1/dsh-session-guard/issues/16) · [原双 provider 结论](../../../docs/p5/team-consumer.md)

**建议恢复受管 Team 的最小集成实验，继续禁止通用 adopt。** DSH 只绑定一个预设。该预设仍可在各 Agent 上选择独立的工具注册表。Guard 独占资源执行、只公布固定协作操作，就能避开第二个 provider 的装配要求。当前已验证工具装配、拒绝与清理。真实 Team 的身份和审批链仍待验证。

## 原假设与新证据

原 PoC 在同一预设内加第二个插件。工具名不能约束其实现可以调用什么服务。原实验中额外工具能直接读取受保护的策略文件，这条反例仍成立。原有双装测试证明两个产品默认互斥，未检验由 Guard 承载团队成员的场景。

[Team v0.4.0 已按 Agent 注册协作工具](https://github.com/ArmourPiercer1/dsh-agent-team/blob/v0.4.0/packages/dsh-adapter/src/team-tools.ts#L33-L55)。DSH 的 [setRoot](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/tools/src/index.ts#L414-L472) 支持选择作用域专用注册表，卸载时会保留不可用状态。[工具管道](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/tools/src/index.ts#L556-L600)仍会检查执行前的拒绝条件。

1. 在 Agent setup 中先装空注册表，再挂载唯一的 `dsh-guard-v040`。注册表只读取 DSH 传入的注册源，查询时不递归调用 `ctx.tools`。
2. Guard 校验底层定义，按 Agent 和定义对象身份筛选 `get` 与 `getAll`。固定的 `team_status` 只返回模拟数据。消费者无法通过这个操作传入插件、工具实现或执行回调。
3. 保留 Guard 对资源的检查，协作操作按单独的成员资格处理。实验仅模拟资源撤权后成员仍有效。完整关闭、释放执行绑定或卸载服务时同步清空目录。

## 复跑

使用 Linux x64、Node 24.22.3、npm 11.19.0、Git、GNU tar、GCC 及可构建 Guard 原生组件的环境。使用包含下列基线提交的完整 Guard 克隆。准备只读、已完成依赖安装和构建的 DSH 源码树，包含 CLI、base bundle 与 agent-loop-testkit。运行时只解析包的公开导出。

- Guard 基线为 [a4a72ae](https://github.com/ArmourPiercer1/dsh-session-guard/tree/a4a72ae83bc4ebdc5db5d50fab748e35a64418b6)。
- DSH 0.3.0-rc.1 为 [bb6cdc3](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87)。

在 Guard 仓库根目录执行以下命令。

```sh
DSH_SOURCE=/absolute/path/to/built/deepseek-harness bash tests/p5/scoped-root/replay.sh
```

[脚本](replay.sh)在忽略目录 `tests/homes/scoped-root.*` 内创建独立 Git 副本，首次安装开发依赖可能需要访问 npm。原版先构建和复现，随后只在该副本应用[实验补丁](fixture.patch)并重新构建。三个场景分别启动新进程，使用独立空目录，不启动网络监听。目录保留供复核，不能作为产品安装包。常规构建、CI 和插件加载均不应用此补丁。

[宿主夹具](host.mjs)改编自[原 PoC 的测试夹具](https://github.com/ArmourPiercer1/dsh-session-guard/blob/334dfcda27b7465a9cb5b2ed12f83abf889725e9/tests/p5/poc/host.mjs)。使用真实 Cordis、预设、Agent、工具注册与执行管道、Guard 构建物及本地读文件。Web、设备、审批、子代理等依赖使用测试替身。测试通过 `ctx.tools.execute` 调用，未发起真实模型请求或浏览器会话。

## 结果

[执行断言](check.mjs)与[复跑摘要、构建 SHA-256](evidence.txt)对应。宿主三个模块运行前后摘要一致。

| 场景 | 观察 |
| --- | --- |
| 原版 | 允许的文件可读，策略文件被拒。直接注册的 `team_status` 出现在目录里，调用得到 `managed read refused`。 |
| 实验版启动 | 信任前和信任后未建立租约时目录均为空，直接读取被拒。 |
| 激活 | 只公布 `read` 和 `team_status`。允许文件和固定状态可读，策略文件继续被拒，`bash` 不可调用。 |
| 身份检查 | 同作用域重复注册状态工具报错。新增工具及覆盖原生 `read` 的同名定义均不可见、不可执行，替代实现调用次数为零。另一 Agent 没有收到协作工具。 |
| 撤权与关闭 | 撤资源后仅剩状态查询。关闭后目录为空，再注册同名状态工具也不能执行。移除注册表后查询和调用均得到 `ToolRegistryUnavailableError`。 |
| 卸载 | 单独场景在租约仍有效时 dispose Guard 插件。服务消失，目录为空，读取、状态查询及 bash 均不可调用。 |

初版在插件卸载后仍列出 `read`，虽然实际读取被拒。最终夹具增加服务销毁与执行绑定释放时的同步清理。关闭消费者租约、移除注册表和卸载整个 Guard 插件分别验证。

首次整理复跑时以上三个场景通过，但协议单测为 5/6，过期用例在等待 1100 ms 后仍读到 active。之后未修改测试或断言，基线、同一实验副本和全新副本复跑均为 6/6。另一次同环境采样中，单调时间前进 1101 ms 时系统时间回拨 12881 ms。原失败没有同步时钟记录，因果未确认。建议单独验证时钟回拨与提前触发的定时器，确保租约不会意外延长。

## 交接与停止条件

- **P5.1** 在 Guard 内部实现默认封闭的装配。选择受管模式时持久标记，恢复时先封闭再校验。用受信服务绑定当前 Agent、会话、实例、成员和代际。实验里的 `stageProbe`、`consumer === 'probe'`、硬编码工具与模拟状态不具备生产授权意义。禁止复制进产品。只接受版本化、可校验的数据，禁止动态 provider、通用工具回调和模型可调用的管理入口。
- **P5.2** Team 仓以固定 Guard 包验证真实 Leader 与 Member。使用实际角色允许的工具验证状态、派工、汇报和等待，检查跨成员与跨团队冒用、资源越界、替代定义、重启恢复与任一插件卸载。两种加载顺序都应覆盖，另验普通 Guard 和原生 Team。受管身份未核实、失联或代际改变时禁止退回原生资源执行。
- **再扩大范围**。通过最小闭环后才迁移硬上限、消费者审批与等待唤醒，验证 TTL、在途调用、PTY 回收、跨重启及服务异常。涉及文件、命令、Web、MCP、技能和权限变更的操作要逐项核定效果，不能作为普通通信放行。
- **保留阻塞范围**。注册表约束经 DSH 分派的工具，无法证明任意同进程插件无文件访问能力。遵循[受信插件服务边界](../../../docs/architecture.md)。如果真实 Team 必须装入第二个可执行 provider，或发现恢复时无法先关闭执行，停止该路径并附最小复现，再评估公开接口或[整体替换](../../../docs/forks.md)。本次没有引入宿主 fork，也没有完成 P5 或批准 P6。
