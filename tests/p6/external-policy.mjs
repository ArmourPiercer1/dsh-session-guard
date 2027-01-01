// Product-level real-host test for explicit opaque/plugin/MCP tool modes.
// Runs on the pinned DSH host; skills are covered separately.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname } from 'node:path'
import { callTool, createAgent, mountHost, newHome, peer, routeRequest, toolsOf } from '../p5/scoped-root/host.mjs'

assert.equal(process.version, 'v24.22.3', 'run P6 external policy tests on Node 24.22.3')
const here = dirname(fileURLToPath(import.meta.url))
const world = newHome('p6-external')
world.guardRoot = JSON.parse(readFileSync('.artifacts/probe/bundle.json', 'utf8')).root
const extraModes = {}
for (let index = 0; index < 100; index += 1) {
  extraModes[`p6_extra_${String(index).padStart(3, '0')}`] = index % 3 === 0 ? 'allow' : index % 3 === 1 ? 'ask' : 'deny'
}
const mcpNames = []
for (let index = 0; index < 10; index += 1) for (const tool of ['echo', 'label']) mcpNames.push(`mcp__poc${index}__${tool}`)
const lateNames = ['mcp__late__echo', 'mcp__late__label']
const external = { ...Object.fromEntries([...Object.entries(extraModes), ...mcpNames.map(name => [name, 'allow']), ...lateNames.map(name => [name, 'allow'])]), hidden_extra: 'allow', pinned_extra: 'allow' }
// The external map is explicit; the absent failed/late MCP tools must still be
// reviewable entries, not silently dropped or treated as an invalid policy.
const externalYaml = Object.entries(external).map(([name, mode]) => `  ${name}: ${mode}`).join('\n')
const policyFile = join(world.workspace, '.dsh-guard', 'policy.yaml')
writeFileSync(policyFile, `${readFileSync(policyFile, 'utf8')}externalTools:\n${externalYaml}\n`)

const { ctx, routes, origin } = await mountHost(world, 'dsh-guard-v040')
const fibers = []
const mcp = await import(pathToFileURL(join(process.env.DSH_PACKAGE_ROOT, 'node_modules', '@deepseek-ai', 'dsh-mcp-client', 'lib', 'index.js')).href)
const serverPath = join(here, 'plugins', 'mcp-server.mjs')
async function mountMcp(serverName, fail = false) {
  const config = mcp.Config({
    transport: 'stdio', serverName, command: process.execPath,
    args: fail ? ['-e', 'process.exit(7)'] : [serverPath, serverName],
    env: fail ? {} : { P6_MCP_LOG: join(world.root, `mcp-${serverName}.log`), P6_MCP_TOOL_COUNT: '2' },
    cwd: world.workspace, toolCallTimeoutMs: 5000, startupTimeoutMs: 3000,
    closeTimeoutMs: 2000, failOnStartupError: false, reconnect: { enabled: false },
  })
  return ctx.plugin({ name: mcp.name, inject: mcp.inject, apply: mcp.apply }, config)
}
async function trustAgent(agent) {
  const human = peer()
  const preview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: agent.session.id }, { peer: human })
  assert.equal(preview.status, 200, JSON.stringify(preview.body))
  if (preview.body.outcome === 'trusted') return
  assert.equal(preview.body.outcome, 'preview', JSON.stringify(preview.body))
  const committed = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
    id: agent.session.id, challenge: preview.body.challenge, action: preview.body.action, scope: 'workspace',
  }, { navigation: true, peer: human })
  assert.equal(committed.status, 200, JSON.stringify(committed.body))
  assert.ok(['enabled', 'reloaded'].includes(committed.body.outcome), JSON.stringify(committed.body))
}

try {
  const extra = await import(pathToFileURL(join(here, 'plugins', 'extra-tools.mjs')).href)
  fibers.push(await ctx.plugin(extra, { count: 100 }))
  for (let index = 0; index < 9; index += 1) fibers.push(await mountMcp(`poc${index}`))
  fibers.push(await mountMcp('failed', true))
  // 9 servers * 2 tools are available, the failed server has none.
  assert.equal(ctx.tools.getAll().filter(tool => /^mcp__poc\d__/.test(tool.name)).length, 18)
  assert.equal(ctx.tools.getAll().some(tool => /^mcp__failed__/.test(tool.name)), false)

  const rawTool = (name, description) => ({
    name, description,
    parameters: { type: 'object', properties: { value: { type: 'string' } }, additionalProperties: false },
    output: { schema: { type: 'object', properties: { ok: { type: 'boolean' }, version: { type: 'string' } }, required: ['ok'] }, render: (_a, v) => [{ type: 'text', text: `${v.ok}:${v.version ?? ''}` }] },
    async execute() { return { ok: true, version: description } },
  })
  const disposePinned = ctx.tools.register(rawTool('pinned_extra', 'v1'))
  ctx.tools.register(rawTool('hidden_extra', 'hidden'))
  const { agent } = await createAgent(ctx, world, 'dsh-guard-v040')
  // H-A: a globally registered tool that another Agent restriction hides is
  // unavailable, not an expected-but-missing tool that breaks the session.
  agent.ctx.tools.restrict({ allow: toolsOf(ctx, agent).filter(name => name !== 'hidden_extra') })
  assert.equal(toolsOf(ctx, agent).includes('hidden_extra'), false)
  assert.equal(toolsOf(ctx, agent).filter(name => /^p6_extra_/.test(name)).length, 100)
  assert.equal(toolsOf(ctx, agent).filter(name => /^mcp__poc\d__/.test(name)).length, 18)
  assert.equal(ctx.approval.request !== undefined, true)

  let approval = 'unavailable'
  const approvalCalls = []
  ctx.approval.request = async request => { approvalCalls.push(request.toolName); return approval }

  const preview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: agent.session.id }, { peer: peer() })
  assert.equal(preview.body.outcome, 'preview', JSON.stringify(preview.body))
  assert.match(preview.body.preview, /外部工具/)
  assert.match(preview.body.preview, /mcp__late__echo：允许（当前不可用）/)
  assert.match(preview.body.preview, /hidden_extra：允许（当前不可用）/)
  await trustAgent(agent)

  const after = toolsOf(ctx, agent)
  // 34 allow + 33 ask extra tools and 18 MCP tools are visible; 33 deny extra
  // tools and all absent tools are hidden. Native selected tools remain 2.
  assert.equal(after.filter(name => /^p6_extra_/.test(name)).length, 67)
  assert.equal(after.filter(name => /^mcp__poc\d__/.test(name)).length, 18)
  assert.equal(after.filter(name => /^p6_extra_/.test(name) && /_(002|005|008)$/.test(name)).length, 0)
  assert.equal(after.length, 88, JSON.stringify(after.sort()))

  const allowed = await callTool(ctx, agent, 'p6_extra_000', { marker: 'allow' })
  assert.equal(allowed.isError, false, JSON.stringify(allowed.content))
  const hot = []
  for (let index = 0; index < 7; index += 1) {
    const start = performance.now()
    const call = await callTool(ctx, agent, 'p6_extra_000', { marker: `hot-${index}` })
    assert.equal(call.isError, false, JSON.stringify(call.content))
    hot.push(performance.now() - start)
  }
  hot.sort((a, b) => a - b)
  assert.ok(hot[Math.ceil(hot.length * 0.95) - 1] < 50, `100-tool opaque hot-call p95 ${hot[Math.ceil(hot.length * 0.95) - 1].toFixed(2)} ms should stay below 50 ms`)
  const hiddenCall = await callTool(ctx, agent, 'hidden_extra', {})
  assert.equal(hiddenCall.isError, true, 'a configured tool hidden by an Agent restriction must remain unavailable')
  const native = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
  assert.equal(native.isError, false, JSON.stringify(native.content))

  // H-B: a pinned definition that disappears or is replaced only denies that
  // tool; the native lease and trust status stay intact.
  const pinnedAllowed = await callTool(ctx, agent, 'pinned_extra', { value: 'v1' })
  assert.equal(pinnedAllowed.isError, false, JSON.stringify(pinnedAllowed.content))
  disposePinned()
  const afterDisappear = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: agent.session.id }, { peer: peer() })
  assert.equal(afterDisappear.body.state, 'trusted', JSON.stringify(afterDisappear.body))
  assert.equal((await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })).isError, false)
  assert.equal((await callTool(ctx, agent, 'pinned_extra', { value: 'gone' })).isError, true)
  ctx.tools.register(rawTool('pinned_extra', 'v2'))
  const afterReplace = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: agent.session.id }, { peer: peer() })
  assert.equal(afterReplace.body.state, 'trusted', JSON.stringify(afterReplace.body))
  assert.equal((await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })).isError, false)
  assert.equal((await callTool(ctx, agent, 'pinned_extra', { value: 'replaced' })).isError, true, 'a replaced pinned definition must be denied until a new activation')

  approval = 'allowed-once'
  const asked = await callTool(ctx, agent, 'p6_extra_001', { marker: 'ask' })
  assert.equal(asked.isError, false, JSON.stringify(asked.content))
  assert.deepEqual(approvalCalls, ['p6_extra_001'])
  approval = 'rejected'
  const rejected = await callTool(ctx, agent, 'p6_extra_001', { marker: 'rejected' })
  assert.equal(rejected.isError, true)
  assert.deepEqual(approvalCalls, ['p6_extra_001', 'p6_extra_001'])

  // The same session/tool gets at most ten approval cards per 60 seconds;
  // the eleventh fails closed without consuming another human interaction.
  approval = 'allowed-once'
  for (let index = 0; index < 8; index += 1) {
    const limited = await callTool(ctx, agent, 'p6_extra_001', { marker: `rate-${index}` })
    assert.equal(limited.isError, false, JSON.stringify(limited.content))
  }
  const rateLimited = await callTool(ctx, agent, 'p6_extra_001', { marker: 'rate-over' })
  assert.equal(rateLimited.isError, true, 'the eleventh request in the window must fail closed')
  assert.match(rateLimited.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? '', /guard approval rate limit reached/)
  assert.equal(approvalCalls.length, 10, 'the rate-limited call must not open another approval card')

  const denied = await callTool(ctx, agent, 'p6_extra_002', { marker: 'deny' })
  assert.equal(denied.isError, true, 'deny-mode external tools must not execute')
  const failedDenied = await callTool(ctx, agent, 'mcp__poc9__echo', { text: 'down' })
  assert.equal(failedDenied.isError, true, 'unavailable MCP tools must not execute')

  // A late tool is not in the pinned catalog: the enforced native tools remain
  // trusted, the late tool stays hidden/denied, and only a new activation must
  // obtain fresh human confirmation before the refreshed catalog is published.
  const late = await mountMcp('late')
  const unchanged = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: agent.session.id }, { peer: peer() })
  assert.equal(unchanged.body.state, 'trusted', JSON.stringify(unchanged.body))
  const afterLate = toolsOf(ctx, agent)
  assert.equal(afterLate.includes('mcp__late__echo'), false, 'late tool must remain outside the active pinned catalog')
  assert.equal(afterLate.length, 88)
  const nativeStillWorks = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
  assert.equal(nativeStillWorks.isError, false, JSON.stringify(nativeStillWorks.content))
  const lateBefore = await callTool(ctx, agent, 'mcp__late__echo', { text: 'before' })
  assert.equal(lateBefore.isError, true, 'late tool must not be callable before a new activation is confirmed')

  const next = (await createAgent(ctx, world, 'dsh-guard-v040')).agent
  next.ctx.tools.restrict({ allow: toolsOf(ctx, next).filter(name => name !== 'hidden_extra') })
  const nextStatus = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: next.session.id }, { peer: peer() })
  assert.equal(nextStatus.body.state, 'needs-review', JSON.stringify(nextStatus.body))
  await trustAgent(next)
  const nextLate = await callTool(ctx, next, 'mcp__late__echo', { text: 'after' })
  assert.equal(nextLate.isError, false, JSON.stringify(nextLate.content))
  assert.match(nextLate.content?.[0]?.text ?? '', /P6_MCP_ECHO:late:after/)
  assert.equal(toolsOf(ctx, next).filter(name => /^mcp__late__/.test(name)).length, 2)
  assert.equal(toolsOf(ctx, next).length, 90)

  // Managed preset must fail closed on a shared policy that carries
  // externalTools, without throwing into the host or disturbing ordinary Guard.
  const teamPlugin = await import(pathToFileURL(join(process.cwd(), 'tests/p5/plugins/p5-team-test-service.mjs')).href)
  fibers.push(await ctx.plugin(teamPlugin, {}))
  const team = ctx.p5TestTeam
  await team.ready
  const managedId = randomUUID()
  const managedCreated = await ctx.agents.create({
    sessionId: managedId, agentOptions: { provider: 'poc', model: 'none' },
    meta: { cwd: world.workspace, agentPreset: 'dsh-guard-managed-v040' },
    async setup(scope, managedAgent) {
      const result = await team.bind(managedAgent, { generation: 1, allowedTools: ['team_status'], teamId: 'team-external', memberId: 'member-external', role: 'member', instanceId: 'instance-external' })
      assert.equal(result.ok, true, JSON.stringify(result))
    },
  })
  const root = ctx.workspaceRegistry.list().find(item => item.path === world.workspace)
  assert.ok(root)
  await root.attachSession(managedId)
  const managedStatus = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: managedId }, { peer: peer() })
  assert.equal(managedStatus.body.state, 'paused', JSON.stringify(managedStatus.body))
  assert.match(managedStatus.body.reason ?? '', /external tools are not supported by the managed Guard preset/)
  const ordinaryStatus = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: agent.session.id }, { peer: peer() })
  assert.equal(ordinaryStatus.body.state, 'trusted', JSON.stringify(ordinaryStatus.body))
  await late.dispose()
  console.log('PASS external plugin/MCP allow/ask/deny, partial MCP startup, native continuity, per-activation opaque re-confirmation and managed fail-closed')
} finally {
  for (const fiber of fibers.reverse()) {
    try { await fiber.dispose() } catch {}
  }
  await ctx.fiber.dispose()
}
