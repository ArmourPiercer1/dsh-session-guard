# P6 跨工作区隔离

2026-12-31。测试-only；固定 DSH 0.3.0-rc.1 包宿主，Node 24.22.3，P4 workspace job。

## 场景

同一真实宿主内注册两个工作区根 A/B，各自有独立 `.dsh-guard/policy.yaml` 与 `.dsh/skills`，分别建立普通 Guard Agent：

- A 策略：`externalTools` 中 `p6_extra_000=allow`、`p6_extra_001=deny`、`p6_extra_002=ask`；技能 `shared-skill` 与 `a-only` allow。
- B 策略：`externalTools` 中 `p6_extra_000=deny`、`p6_extra_001=allow`、`p6_extra_002=ask`；技能 `shared-skill` 与 `b-only` allow。
- 两个工作区都有同名 `shared-skill`，但正文分别为 `SHARED_BODY_A` 与 `SHARED_BODY_B`；各自有自身独有技能。
- 宿主全局插件提供 3 个外部工具；native read 仅允许各自 `allowed` 目录。

## 断言

- A 确认工作区信任后，B 仍为 `needs-review`，必须独立确认；信任记录不跨工作区生效。
- A/B 的可见外部工具分别只有 allow/ask 的 000/002 与 001/002；对方 allow 的本工作区 deny 工具不可见且调用被拒。
- `skill` 工具说明分别只列 A/B 的技能；共享技能名按各自工作区加载各自正文，A 只出现 `a-only`，B 只出现 `b-only`；对方独有技能调用被拒。
- 两个 Agent 的 native read 在各自工作区成功；用绝对路径读取对方工作区文件均被拒。
- 两个工作区 Agent 共存，不共享外部定义、技能正文或信任行。

## 范围

- 这是同宿主两个工作区根、两个 Agent 的最小隔离用例；未覆盖同工作区多会话不同信任作用的矩阵（由 P4 信任作用域测试与其他 P6 新激活测试分别覆盖），也未覆盖远程/非本地执行主机。
- 跨工作区只验证了 Guard 自己的验证与政策分离，不声称 Team 侧组织权限与本测试等价。
