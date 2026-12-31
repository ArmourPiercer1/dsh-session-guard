# P6 Guard 包级安装/重启/卸载/重装

2026-12-31。测试-only；固定 DSH 0.3.0-rc.1，Node 24.22.3，P2 approval job。它验证 Guard 自己作为真实 DSH Web profile bundle 的生命周期，不使用 Team 或每日 DSH_HOME。

## 场景与断言

- 构建 tarball，`dsh plugin --profile web add --offline --ignore-scripts` 安装到隔离 `DSH_HOME`；profile dependencies 与 bundles 包含 `dsh-session-guard`。
- 用真实 DSH Web host + Firefox 打开新 profile：Guard `受限会话` preset 可选。
- 停止 Web，再用同一 `DSH_HOME`/workspace 重新启动 Web：Guard preset 仍可选（真实包级重启，不是插件热重载）。
- 停止 Web，执行 `dsh plugin --profile web remove dsh-session-guard`；profile bundles 移除 Guard；重启 Web 后 Guard preset 不再出现。
- 再安装同一 tarball、重启 Web，Guard preset 恢复。安装、重启、卸载、重装、清理各步检查。
- 证据修正在 `tests/homes/p0/evidence/`；CI 通过 `npm run p6:release-lifecycle`。

## 范围

- 目前是 **Guard-only** 的安装/重启/卸载/重装基线；没有跨仓 Team 双装、Team 顺序、升级/回退、旧版不兼容、受管团队恢复或 GitHub 标签安装路径（这些仍需 release-matrix 工作）。
- 没有在重启后重新确认信任；该测试只验证包加载和 preset 生命周期，不把 session-only 信任声称为跨重启持久。
- 没有发布标签、SHA256SUMS 或 GitHub Release；版本当前仍是工程版本。发布轮另做，且需要版本/许可证/支持范围的用户决定。
