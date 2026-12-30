// Real DSH host P5.1 contract test. The only Team side is the test trusted
// service plugin; no Team source, database, provider injection or host fork.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { callTool, mountHost, newHome, toolsOf, toolText, trust } from './scoped-root/host.mjs'
import { MANAGED_PRESET_ID } from '../../packages/dsh-adapter/src/managed.ts'

assert.equal(process.version, 'v24.22.3', 'run P5 real-host tests on the host-supported Node 24.22.3')
const world = newHome('managed')
world.guardRoot = JSON.parse(readFileSync('.artifacts/probe/bundle.json', 'utf8')).root
const preset = MANAGED_PRESET_ID
const { ctx, routes, origin, plugin } = await mountHost(world, preset)
try {
  const teamPlugin = await import(pathToFileURL(join(process.cwd(), 'tests', 'p5', 'plugins', 'p5-team-test-service.mjs')).href)
  const teamFiber = await ctx.plugin(teamPlugin, {})
  const team = ctx.p5TestTeam
  assert.ok(team, 'test Team service provided')
  await team.ready

  const sessionId = randomUUID()
  let binding
  const created = await ctx.agents.create({
    sessionId,
    agentOptions: { provider: 'poc', model: 'none' },
    meta: { cwd: world.workspace, agentPreset: preset },
    async setup(scope, agent) {
      const result = await team.bind(scope, agent, {
        generation: 1, allowedTools: ['team_status'], teamId: 'team-test', memberId: 'member-test', role: 'member',
        instanceId: 'instance-test',
      })
      assert.equal(result.ok, true, JSON.stringify(result))
      binding = result.value
    },
  })
  const { agent } = created
  const root = ctx.workspaceRegistry.list().find(item => item.path === world.workspace)
  assert.ok(root, 'workspace registered')
  await root.attachSession(sessionId)
  assert.equal(ctx.agentPresets.composedPreset(agent.ctx), preset)
  assert.equal(ctx.agentPresets.presetForSession(agent.session), preset)
  function names() { return toolsOf(ctx, agent) }
  function expectTools(stage, expected) {
    assert.deepEqual(names(), expected, stage)
    console.log('managed', stage, JSON.stringify(names()))
  }
  const allowed = { file_path: 'allowed/data.txt' }
  const policy = { file_path: '.dsh-guard/policy.yaml' }
  expectTools('after managed bind (before trust)', ['team_status'])
  const statusBeforeTrust = await callTool(ctx, agent, 'team_status', {})
  assert.equal(statusBeforeTrust.isError, false)
  assert.match(toolText(statusBeforeTrust), /"state":"ready"/)

  await trust(ctx, routes, origin, sessionId)
  expectTools('trusted but no resource lease', ['team_status'])
  const deniedBeforeLease = await callTool(ctx, agent, 'read', allowed)
  assert.equal(deniedBeforeLease.isError, true)

  const lease = await ctx.sessionGuard.establish({ sessionId, consumer: 'p5-test-resource', tools: ['read'] })
  assert.equal(lease.ok, true, JSON.stringify(lease))
  expectTools('resource lease active', ['read', 'team_status'])
  const allowedRead = await callTool(ctx, agent, 'read', allowed)
  assert.equal(allowedRead.isError, false)
  assert.match(toolText(allowedRead), /POC_ALLOWED_LINE/)
  const refusedPolicy = await callTool(ctx, agent, 'read', policy)
  assert.equal(refusedPolicy.isError, true)
  assert.match(toolText(refusedPolicy), /managed read refused/i)
  const statusActive = await callTool(ctx, agent, 'team_status', {})
  assert.equal(statusActive.isError, false)
  assert.match(toolText(statusActive), /"state":"ready"/)

  assert.equal((await ctx.sessionGuard.revoke({ leaseId: lease.value.leaseId })).ok, true)
  expectTools('resource lease revoked', ['team_status'])
  assert.equal((await callTool(ctx, agent, 'read', allowed)).isError, true)
  assert.equal((await callTool(ctx, agent, 'team_status', {})).isError, false)
  const unavailableBash = await callTool(ctx, agent, 'bash', { command: 'true' })
  assert.equal(unavailableBash.isError, true)

  const released = await team.release(binding.bindingId)
  assert.equal(released.ok, true, JSON.stringify(released))
  expectTools('managed binding released', [])
  assert.equal((await callTool(ctx, agent, 'team_status', {})).isError, true)
  console.log('PASS managed real-host collaboration/resource separation')

  const unbound = await ctx.agents.create({
    sessionId: randomUUID(),
    agentOptions: { provider: 'poc', model: 'none' },
    meta: { cwd: world.workspace, agentPreset: preset },
    async setup(scope, agent) { await ctx.agentPresets.mount(scope, preset) },
  })
  await root.attachSession(unbound.agent.session.id)
  assert.deepEqual(toolsOf(ctx, unbound.agent), [], 'default-managed Agent must be closed without a Team binding')
  const unboundTool = await callTool(ctx, unbound.agent, 'read', { file_path: 'allowed/data.txt' })
  assert.equal(unboundTool.isError, true)

  const activeAgent = await ctx.agents.create({
    sessionId: randomUUID(),
    agentOptions: { provider: 'poc', model: 'none' },
    meta: { cwd: world.workspace, agentPreset: preset },
    async setup(scope, agent) {
      const result = await team.bind(scope, agent, {
        generation: 1, allowedTools: ['team_status'], teamId: 'team-test', memberId: 'member-test', role: 'member', instanceId: 'instance-test',
      })
      assert.equal(result.ok, true, JSON.stringify(result))
    },
  })
  await root.attachSession(activeAgent.agent.session.id)
  assert.deepEqual(toolsOf(ctx, activeAgent.agent), ['team_status'])
  await plugin.dispose()
  assert.equal(ctx.sessionGuard, undefined)
  let afterGuardDispose
  let afterGuardDisposeError
  try { afterGuardDispose = toolsOf(ctx, activeAgent.agent) } catch (error) { afterGuardDisposeError = error }
  assert.ok(afterGuardDisposeError?.name === 'ToolRegistryUnavailableError' || (Array.isArray(afterGuardDispose) && afterGuardDispose.length === 0),
    'Guard unload must not expose ordinary or native tools for a managed Agent')
  console.log('PASS default-closed unbound Agent and Guard unload')

} finally {
  await ctx.fiber.dispose()
}
