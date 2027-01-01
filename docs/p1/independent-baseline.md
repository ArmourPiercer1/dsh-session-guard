# P1 独立运行基线

2026-12-30。P1 只移植 Session Guard 自身需要的源码，不在本仓引入 Team 产品、Team 数据或 Team 的安装包依赖；
Team 仓库现有的 v0.4.0 发布能力保持不变。

## 来源与布局

来源仓库：`ArmourPiercer1/dsh-agent-team`，固定提交
`67957acd751c8b33e0b2863cdf277aed9ffc1b24`（`v0.4.0`）。按文件移植：

| 新位置 | 原位置 | 说明 |
| --- | --- | --- |
| `packages/policy` | `packages/policy/src` | 规则、能力、编译与判定 |
| `packages/execution` | `packages/execution/src` | 文件/进程/终端/Web 执行与回收 |
| `packages/dsh-adapter` | `packages/dsh-adapter/src` | 宿主 preset、工具、作用域、安装 |
| `packages/session-guard` | `packages/session-guard/src` | Guard 插件入口、配置、信任、路由、客户端 |
| `native/guard.c`, `native/supervisor.c` | `packages/runtime/sandbox-provider/launcher` | 静态受限执行 helper |
| `scripts/build.mjs`、`dev/engineering/v040/targets/native.json` | Team v0.4.0 对应文件 | 只保留 Guard 构建路径，按 Guard 包改名 |

包作用域从 `@dsh-agent-team/*` 改为 `@dsh-session-guard/*`；产品包名仍为 `dsh-session-guard`。
`READ_KEY.owner` 也改为 `dsh-session-guard`。Team 产品分支已从移植源码移除：不再有 `product: 'team'`
subject、Team 工作区根/角色、Team 工具集、Team 外部工具声明、Team 技能与提问接线、`team-tools.ts`、
`skills.ts` 和对应 Host/绑定字段。构建脚本去掉了 Team 产品/客户端/headless 工作区分支和 pnpm 专用指纹。

`packages/session-guard` 不作为根 `workspaces` 成员参与开发安装，避免宿主插件管理器在源树里先解析到未构建的
本地符号链接；真实安装测试从 `npm run build` 生成的 tarball 安装到隔离 profile。根 workspaces 只包含
policy/execution/dsh-adapter 三个内部包，根 `npm ci` 用于类型检查与构建。产品源码仍由构建脚本显式读取。

## 构建与检查

- `npm ci --ignore-scripts --no-fund --no-audit`
- `npm run typecheck`：TypeScript 严格检查 37 个产品源文件（`strict`、`noUncheckedIndexedAccess`、NodeNext）。
- `npm run build`：rolldown 打包 `dist/index.mjs`，抽取独立 `dist/client.js`，生成 Guard 的 `cordis.patch.yml`，编译静态 `dist/dsh-tool-guard` 并校验包内依赖闭包与原生资产摘要。输出在忽略目录 `.artifacts/v040/packages/guard-*/`。
- 构建脚本校验宿主 peer 使用情况、YAML 输入、原生源文件、包内引用和原生 helper 摘要；原生构建使用固定的 Ubuntu 静态库摘要（缺失时下载，不使用本机未核对对象）。构建要求 Linux x64、gcc、curl、dpkg-deb（本机 gcc 15.2.0）。
- `npm run p1:unit`：从固定提交移植的配置保护、信任状态、backend 可表达性 3 组测试。
- `npm run p1:ordinary`：将构建出的 Guard tarball 真实安装到隔离 Web profile，在真实 Firefox 中选择“受限会话”，读取/确认 `.dsh-guard/policy.yaml`，然后验证受控 read 允许/拒绝、策略文件保护以及 bash 读边界。需要 `npm run p0:install`、`npm run p0:browser` 和 `pnpm` 在 PATH（CI 已安装 pnpm 11.28.5）。
- `npm test` 仍检查工程结构、文档链接、旧边界检查、包边界检查器及其反例。

最近一次本机构建归档摘要：

- tarball SHA-256：`0939f1a3fcf97a3e7fbd1f73cf4b9b845364a2f36589d644e3861253c0c339a2`（由 `npm run build` 打印的 `hash`；不同源码改动会改变它）
- helper SHA-256：`9c748cfd2a538b60e5e94bdbab111973dbabcb72a5790cb3905f38e92f8d1a9c`
- 当前 P1 验证：`npm run typecheck` 通过；`npm run build` 通过；`p1:unit` 15/15 通过（含信任作用域 session/workspace、显式晋升与竞态采用、策略候选/选择/空与无效指针回退、只读回退不落盘、自动采用工作区信任后的失去策略暂停、重载后已确认工作区记录的暂停、外部工具模式/可用性/定义摘要、工作区技能策略与预览 digest、技能读取在路径换 symlink 时仍固定 fd，以及 100 路径深层规则）；P4/P6 扩展后的普通会话回归 `p1:ordinary` 79 项检查通过（启动回退会话不继承任一已确认工作区信任，显式晋升移到末尾以保留回退起点；新建 Guard 会话按新会话 ID、Guard 面板状态轮询、preset 选择、只读 details 和模型请求逐步同步，并新增 `p1-fallback-prompt-targets-new-session` 负向检查，确认回退提示进入新会话且未发给旧会话）（P1 基线为 21 项，后五十八项包含 P4/P6 新会话启动回退、多策略文件选择、 生效权限/details API/受信任修订、负向路由、候选预检、policy read/CAS save/一次性 token/导航手势/source 形状、产品编辑器/逐行 diff/save/重信任、共享工作区范围警告、初始创建（模板/权限）、自动 ask 批准/接管拒绝/自动 envelope、人工 Officer advisory/批准/延迟接管/取消、H1 authoritative-status、真实宿主卡 Allow/Reject、Guard approval/execution receipt 和右侧栏面板断言）；`npm test` 的工程检查通过。

## 未决

- P1 是运行基线，不是产品发布：版本为 `0.0.0-p1`，没有新增标签或安装包附件；现有可安装版本仍是 Team 仓库的 `dsh-session-guard-0.4.0.tgz`。
- P1 不包含 P2 的审批状态机/路由、P3 的 Officer、P4 的完整 Web 配置面板、P5 的 Team 集成。Guard 自带的受限 preset、静态策略预览/确认、受控工具执行与回收已移植，但没有本仓规划中的新增人类审批体验。
- 普通会话回归使用模拟 LLM、真实宿主、真实浏览器和发布包构建产物；没有真实模型提供方、跨工作区/多会话压力、重启恢复或卸载矩阵（P6 做发布验收）。
- P1 未引入第三方状态库；配置/信任仍使用宿主允许的 `node:sqlite` 和内置 YAML 解析依赖（`yaml` 作为构建时打包输入）。
