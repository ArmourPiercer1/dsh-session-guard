# P0 固定宿主与隔离基线

2026-12-30。本阶段只验证真实宿主接口，不发布产品、不迁移 Team 运行时代码。下列指纹来自
`node scripts/p0-host.mjs fingerprint`，完整 JSON 留在忽略的
`tests/homes/p0/evidence/host-fingerprint.json`；仓库只保存可复现命令、关键摘要和结论。

## 锁定对象

| 项 | 值 |
| --- | --- |
| 安装包 | `@deepseek-ai/dsh@0.3.0-rc.1`，安装到忽略目录 `tests/homes/p0/install` |
| 源码锁定提交 | [`bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87)（0.3.0-rc.1 发行合并） |
| 环境 | Node v24.21.0、npm 11.19.0、Linux x64；宿主声明 `engines.node: ^24.22.3 \|\| >=26.13.1` |
| 安装树 | 390 个 `@deepseek-ai/*` 包；各包版本与公开导出子路径写入指纹 JSON |
| 安装摘要 | `package-lock.json` SHA-256 `e290539aed8e5ffb702e5401bc75044ff42c2c8bb46dd9856d9d91b6bbe8f592` |
| `lib/bin.js` | SHA-256 `d35e3bd512c438ff509e4b0d0a39fc63d07076d340ea9d6a2a848c3a7c7e74ce` |
| 包完整性 | `sha512-phmaf91dmom0fQ7aHhLz37fV8jl6NAbpZYCUd3/g8AJ6ifwRvly5bWRr9nzgoAFPJ/n0SGiGgJG9ksaSLmWPKA==`（来自 package-lock） |

Node v24.21.0 低于该包的 engines 声明；本次全部实验仍正常完成，安装只产生 `EBADENGINE` 警告，
没有引擎版本闸门。CI 应至少沿用 Node 24 最新版本；在下次宿主升级前记录这一差异，不修改宿主。

## 隔离与重放

- `npm run p0:install` 只把固定版本装进 `tests/homes/p0/install`；`npm run p0:fingerprint` 只写
  忽略的 `tests/homes/p0/evidence/`。两者都不写入宿主源码树或日常 `~/.dsh`。
- 实验子进程只拿到允许列表环境：`PATH`、隔离的 `HOME`/`DSH_HOME`/`DSH_AGENTS_HOME`/`TMPDIR`、
  `DSH_TELEMETRY_DISABLED=1` 与测试通道变量。真实凭据、`DEEPSEEK_*`、`NODE_OPTIONS` 和日常
  `DSH_HOME` 都不传入。每个场景在 `tests/homes/p0/worlds/` 创建独立工作区和空 profile，结束后
  默认删除并检查目录消失；证据留在 `tests/homes/p0/evidence/`。
- 模型只替换最外层 LLM 适配器（`ctx.llm.registerAdapter` 的公开接口，零依赖插件），会话、
  工具、preset、持久化和审批仍是真实宿主。关闭 session-title-llm、DeepSeek 适配器与 HMR，
  避免额外模型调用与网络访问。A 实验在本机 `unshare -rn` 无网络命名空间中通过 102 项检查。
- 重放命令：`npm run p0:install && npm run p0:fingerprint && npm run p0:a`。可加 `-- --keep`
  保留场景目录排查；否则脚本验证清理完成。

## 已确认的公开接口事实（A 及配套调研）

1. **agent preset 是公开的 Cordis 插件行**：`@deepseek-ai/dsh-agent-preset` 的 `config.id/plugins`
   经 `ctx.agentPresets.register` 生效；重复 ID 被宿主拒绝（实测消息 `Duplicate agent preset: p0-guard`）。
   preset 的插件在隔离作用域中运行，仍可通过 `inject` 使用宿主公开服务；`ctx.agentPresets.composedPreset(agent.ctx)`
   可识别会话当前组合，`serviceFor` 可读隔离服务。
2. **工具可见性在每一步开始时冻结**：`AgentLoop` 在 `agent/pre-step` 前捕获 `ToolStep`。要让受管会话从
   第一步就只有受控工具，应让 preset 只声明受控工具并限制宿主平面遗留工具，而不是在调用后临时过滤。
   宿主平面的工具会进入每个 preset；A 的 SDK 组合中只剩模拟 Team 的协作工具，Web 组合还需逐项处理。
3. **绑定时机**：`agent/created` 事件带 `source: startup | resume`，且先于首步捕获工具、在创建/恢复
   完成前被等待。`ctx.agents.get(sessionId) === agent` 可确认主机身份。A 的 Guard 测试垫片在这两个
   来源绑定；绑定失败则受控工具拒绝调用，不会退回原生工具。
4. **唯一执行接入与失联封闭**：受管 preset 的工具插件 `inject` Guard 服务。Guard 服务卸载时依赖
   插件自动卸载，受控工具消失；在途调用因关闭标志失败，后续步骤没有原生工具可退回。Guard 缺席时
   会话创建直接失败（`waiting for p0Guard`），而不是降级到原生工具。
5. **审批与子会话（B 已实测）**：`ctx.approval` 的 `ask` 在无 answerer 时返回 `unavailable` 并拒绝；
   没有内置超时，只有 `signal` 取消。子会话的审批被宿主固定为 `never`，sandbox 只继承父级显式 override，
   父级 `danger-full-access` 会复制到子会话；Guard 必须在子会话首步前写入 `read-only` 才能关闭继承。
   子会话可用 in-process `spawn` 申请独立 preset 和 `outputSchema`，`fork`/外部后端拒绝；结构化结果
   由宿主校验。见[实验 B](experiment-b.md)。
6. **原生 sandbox 只约束写入**：0.3.0-rc.1 不承诺读取、网络、凭据或宿主 socket 隔离。因此 A 的
   “grep 读某目录、bash 不能读同目录”不能靠修改宿主原生配置实现；Guard 必须自己持有受控执行工具，
   用公开的 preset/工具注册服务替换受控工具。A 已用真实文件读取和真实子进程验证这条接入路径；
   真正的 FS/PTY/Web 执行后端仍属 P1/P2。

## 尚未证明（不在本轮 PR 声明范围）

- 面向普通会话的 Web 面板、审批卡片与人类管理通道（C）尚未完成真实浏览器验收。
- Officer 的独立只读子会话、压缩、结构化结果和销毁在 B 已通过接口验收（见[实验 B](experiment-b.md)）；
  但受约束短进程、OS 级网络/凭据隔离和真实人类接管通道仍待 P1/P2/C。公开宿主 sandbox 只约束写入，
  不能提供这些边界。
- 不装 Guard 的原生 Team 行为（D）待下一次实验；本仓未导入 Team 源码、构建产物或数据库。
- P0 的 Guard 是测试垫片，只证明公开接口和生命周期；产品策略、Approval 状态机与执行后端没有在此
  实现。阶段 PR 不发布插件，不修改 Team。
