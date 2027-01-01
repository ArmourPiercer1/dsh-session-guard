import { createHash } from 'node:crypto'
import { decide } from '@dsh-session-guard/policy'
import type { Region, Snapshot, Verdict } from '@dsh-session-guard/policy'
import type { GuardConfig } from './config.ts'

type GuardTool = Snapshot['tools'][number]
type RegionKey = readonly [string, readonly string[]]
type Resolved = Readonly<{ name: string; tool: GuardTool; read: readonly RegionKey[]; write: readonly RegionKey[]; askRead: readonly string[]; askWrite: readonly string[]; execute: Verdict | null; web: Verdict | null }>
export type SandboxAvailability = Readonly<{ bwrap: boolean; unshare: boolean }>
export class PreviewAvailabilityError extends Error {}
const cmp = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0
function regions(list: readonly Region[]): readonly RegionKey[] {
  return list.map(item => [item.root, [...new Set(item.except)].toSorted()] as const)
    .toSorted((left, right) => cmp(left[0], right[0]) || cmp(left[1].join('\0'), right[1].join('\0')))
}
const sorted = (values: readonly string[] | undefined): readonly string[] => values ? [...values].toSorted(cmp) : []
const listed = (values: readonly string[] | undefined): string => { const value = sorted(values); return value.length > 0 ? value.join('、') : '无' }
const regionText = ([root, except]: RegionKey): string => except.length > 0 ? `${root}（排除 ${except.join('、')}）` : root
const regionsText = (label: string, list: readonly RegionKey[]): string => list.length > 0 ? `${label}：${list.map(regionText).join('；')}` : `${label}：拒绝`
const verdictText = (verdict: Verdict | null): string => verdict === 'allow' ? '允许' : verdict === 'ask' ? '需要批准' : '拒绝'
function effective(config: GuardConfig, tool: GuardTool, effect: 'execute' | 'web'): Verdict | null {
  if (!tool.capability.effects.includes(effect)) return null
  return decide(config.snapshot, { context: config.context, key: tool.capability.key, effects: [{ effect }] }).verdict
}
function resolve(config: GuardConfig): readonly Resolved[] {
  const byName = new Map<string, GuardTool>()
  for (const tool of config.snapshot.tools) byName.set(tool.capability.key.name, tool)
  const result: Resolved[] = []
  for (const name of [...new Set(config.tools)].toSorted(cmp)) {
    const tool = byName.get(name)
    if (!tool) continue
    const read = regions(tool.read)
    const write = regions(tool.write)
    const askUnlessProtected = (effect: 'read' | 'write', paths: readonly string[]) => paths.filter(path =>
      decide(config.snapshot, { context: config.context, key: tool.capability.key, effects: [{ effect, target: path }] }).verdict === 'ask')
    const askRead = askUnlessProtected('read', sorted(tool.template.read?.ask))
    const askWrite = askUnlessProtected('write', sorted(tool.template.write?.ask))
    result.push(Object.freeze({ name, tool, read, write, askRead, askWrite, execute: effective(config, tool, 'execute'), web: effective(config, tool, 'web') }))
  }
  return result
}

function assertAvailable(config: GuardConfig, availability: SandboxAvailability): void {
  const launchTools = config.snapshot.tools
    .filter(tool => tool.capability.executor === 'process' || tool.capability.executor === 'terminal')
    .map(tool => tool.capability.key.name)
    .toSorted(cmp)
  if (launchTools.length === 0) return
  // Guard pins managed process launches to the bwrap namespace provider even
  // when the policy backend is landlock. The binary path matches plan.ts and
  // bwrap.ts exactly; PATH lookup would accept a different executable than
  // the one the launch plan verifies.
  if (!availability.bwrap) {
    throw new PreviewAvailabilityError(`field policy.tools.${launchTools[0]}: managed process tools (${launchTools.join(', ')}) require an available bwrap executable (/usr/bin/bwrap); install bwrap or remove the process tools`)
  }
}

export function previewConfig(config: GuardConfig, availability?: SandboxAvailability): Readonly<{ text: string; digest: string }> {
  if (availability !== undefined) assertAvailable(config, availability)
  const tools = resolve(config)
  const guardDir = config.controlDir
  const permissions = tools.map(({ name, tool, read, write, askRead, askWrite, execute, web }) => {
    const parts: string[] = []
    if (tool.capability.effects.includes('read')) parts.push(regionsText('读取', read))
    if (askRead.length > 0) parts.push(`需批准读取：${askRead.join('、')}`)
    if (tool.capability.effects.includes('write')) parts.push(regionsText('写入', write))
    if (askWrite.length > 0) parts.push(`需批准写入：${askWrite.join('、')}`)
    if (execute !== null) parts.push(`执行：${verdictText(execute)}`)
    if (web !== null) parts.push(`Web：${verdictText(web)}`)
    return `- ${name}：${parts.length > 0 ? parts.join('；') : '全部效果：拒绝'}`
  })
  const dependencies = tools
    .filter(({ tool }) => tool.capability.executor === 'process' || tool.capability.executor === 'terminal')
    .map(({ name, tool, execute }) => {
      const runtime = tool.capability.runtime
      return `- ${name}：执行器 ${tool.capability.executor}；服务 ${tool.capability.service}；运行文件读取：${listed(runtime?.read)}；运行文件写入：${listed(runtime?.write)}；执行：${verdictText(execute)}`
    })
  const fallback = config.fallback === undefined ? [] : [config.fallback === 'missing'
    ? '当前仅可查看：未找到 .dsh-guard 下的权限配置文件。请在右侧栏创建或选择配置文件。'
    : config.fallback === 'multiple'
      ? `当前仅可查看：发现多个权限配置文件（${config.policyFiles.join('、')}）。请在右侧栏选择要使用的配置文件。`
      : `当前仅可查看：policy.active 选择无效。请在右侧栏选择配置文件（${config.policyFiles.join('、')}）。`]
  const externalLines = config.externals.map(entry =>
    `- ${entry.name}：${verdictText(entry.mode)}${entry.available ? '' : '（当前不可用）'}${entry.fingerprint === undefined ? '' : `；定义摘要：${entry.fingerprint.slice(0, 16)}`}`)
  const skillLines = config.skills.map(entry => `- ${entry.name}：${verdictText(entry.mode)}`)
  const officerLines = config.officerAsk.map(entry => {
    const timeout = Math.min(entry.timeoutMs ?? 60_000, 120_000)
    return `- ${entry.tool}：Officer 读取范围：${entry.allowedPaths.join('、')}；检查项：${entry.checkItems.join('；')}；` +
      `技能：${entry.skills.length > 0 ? entry.skills.join('、') : '无'}；审查超时上限：${timeout} 毫秒；仅提供建议，仍需宿主审批卡片由用户批准`
  })
  const lines = [
    '会话守卫配置预览', `规则来源：${config.source}`,
    ...fallback,
    `工作区：${config.context.workspace}`, `沙箱后端：${config.snapshot.backend}`,
    `内容摘要（SHA-256）：${config.digest}`, `已选工具：${tools.length > 0 ? tools.map(item => item.name).join('、') : '无'}`,
    '',
    '生效权限',
    ...(permissions.length > 0 ? permissions : ['- 无']),
    '未列出的工具、未声明的效果以及无能力支持的效果一律拒绝。',
    '',
    '外部工具',
    ...(externalLines.length > 0 ? externalLines : ['- 无（未配置额外插件工具或 MCP 工具）']),
    '',
    '工作区技能',
    ...(skillLines.length > 0 ? skillLines : ['- 无（未配置 Guard 控制的技能）']),
    '',
    '自动 Officer 委托（仅建议）',
    ...(officerLines.length > 0 ? officerLines : ['- 无（未配置自动 ask→Officer；ask 直接进入宿主审批卡片）']),
    '- 自动委托只对列出的精确工具名生效，没有通配符；未列出的 ask 不会启动 Officer。Officer 只读取上列路径，这些路径必须落在当前策略允许读取的范围内。',
    '- Officer 结论只是不可信建议；实际批准、拒绝和执行仍只由宿主审批卡片中的用户决定。',
    '',
    '执行依赖',
    ...(dependencies.length > 0 ? dependencies : ['- 无（未选择可启动进程的工具）']),
    '',
    '限制',
    `- 强制保护：读取与写入 ${guardDir} 及其子树一律拒绝，任何 allow 都不能覆盖。`,
    '- 工作区外读写一律拒绝；标为“需批准”的路径或执行由用户在单次调用前批准。',
    '- 外部工具只按工具名整体 allow/ask/deny；Guard 不分析其内部文件、网络、进程或凭据副作用。只有配置且当前可用的工具会在本激活中发布；运行中可用性或定义摘要变化只拒绝该工具，新的激活需要重新确认当前可用目录。',
    '- 工作区技能工具只列出本策略中 allow/ask 的技能；未列出的技能不会出现在该工具的说明中，也不能加载。技能正文是模型输入，加载后仍受本策略的其他工具限制。',
    '- 技能预览只显示配置的名称和模式；是否可用按激活时的工作区发现结果判断，未发现、越界或超大的技能不会发布。',
    '- Web 仅按已选 Web 工具的 allow/ask/deny 生效，不限制其他进程、终端或模型网络。', '- 执行权限仅由已选 grep、bash 的实际能力推导；能力缺失或未选择时拒绝。',
    '- 本预览只描述当前配置与依赖，不代替执行层对身份、版本和真实对象的实时核验。',
  ]
  const payload = JSON.stringify([
    'dsh-session-guard-preview-v1', config.context.workspace,
    config.rootId, config.source,
    config.sourceId, config.digest,
    config.snapshot.backend, guardDir,
    tools.map(({ name, tool, read, write, askRead, askWrite, execute, web }) => [
      name, tool.capability.key.source, tool.capability.key.owner, tool.capability.key.name, tool.capability.service, tool.capability.executor,
      [...tool.capability.effects].toSorted(cmp),
      tool.capability.runtime ? [sorted(tool.capability.runtime.read), sorted(tool.capability.runtime.write)] : null,
      read, write, askRead, askWrite, execute, web,
    ]),
    ...(config.externals.length === 0 ? [] : [config.externals.map(entry => [entry.name, entry.mode])]),
    ...(config.skills.length === 0 ? [] : [config.skills.map(entry => [entry.name, entry.mode])]),
    ...(config.officerAsk.length === 0 ? [] : [config.officerAsk.map(entry => [
      entry.tool, [...entry.allowedPaths].toSorted(cmp), [...entry.checkItems].toSorted(cmp), [...entry.skills].toSorted(cmp), entry.timeoutMs ?? null,
    ])]),
  ])
  const digest = createHash('sha256').update(payload ?? '').digest('hex')
  return Object.freeze({ text: lines.join('\n'), digest })
}
