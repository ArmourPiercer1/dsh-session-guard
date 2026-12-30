// Real DSH host P5.1 contract test. The only Team side is the test trusted
// service plugin; no Team source, database, provider injection or host fork.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { callTool, mountHost, newHome, peer, routeRequest, toolsOf, toolText, trust } from './scoped-root/host.mjs'
import { MANAGED_PRESET_ID } from '../../packages/dsh-adapter/src/managed.ts'

assert.equal(process.version, 'v24.22.3', 'run P5 real-host tests on the host-supported Node 24.22.3')
const world = newHome('managed')
world.guardRoot = JSON.parse(readFileSync('.artifacts/probe/bundle.json', 'utf8')).root
const preset = MANAGED_PRESET_ID
const { ctx, routes, origin, plugin } = await mountHost(world, preset)
try {
  const teamPlugin = await import(pathToFileURL(join(process.cwd(), 'tests', 'p5', 'plugins', 'p5-team-test-service.mjs')).href)
  let teamFiber = await ctx.plugin(teamPlugin, {})
  let team = ctx.p5TestTeam
  assert.ok(team, 'test Team service provided')
  await team.ready

  const sessionId = randomUUID()
  let binding
  const created = await ctx.agents.create({
    sessionId,
    agentOptions: { provider: 'poc', model: 'none' },
    meta: { cwd: world.workspace, agentPreset: preset },
    async setup(scope, agent) {
      const result = await team.bind(agent, {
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
  async function ensureTrust(targetSession) {
    const trustPeer = peer()
    const preview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: targetSession }, { peer: trustPeer })
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    if (preview.body.outcome === 'trusted') return
    assert.equal(preview.body.outcome, 'preview', JSON.stringify(preview.body))
    const committed = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
      id: targetSession, challenge: preview.body.challenge, action: preview.body.action, scope: 'workspace',
    }, { navigation: true, peer: trustPeer })
    assert.equal(committed.status, 200, JSON.stringify(committed.body))
    assert.equal(committed.body.outcome, 'enabled', JSON.stringify(committed.body))
  }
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
  assert.equal((await ctx.sessionGuard.close({ leaseId: lease.value.leaseId })).ok, true)
  expectTools('resource lease revoked', ['team_status'])
  assert.equal((await callTool(ctx, agent, 'read', allowed)).isError, true)
  assert.equal((await callTool(ctx, agent, 'team_status', {})).isError, false)
  const unavailableBash = await callTool(ctx, agent, 'bash', { command: 'true' })
  assert.equal(unavailableBash.isError, true)

  const promote = await team.update({ bindingId: binding.bindingId, expectedRevision: 1, generation: 3 })
  assert.equal(promote.ok, false, 'generation cannot be advanced through update')
  assert.equal(promote.error.code, 'GENERATION_CONFLICT')
  assert.equal((await team.status(binding.bindingId)).value.generation, 1)

  const released = await team.release(binding.bindingId)
  assert.equal(released.ok, true, JSON.stringify(released))
  expectTools('managed binding released', [])
  assert.equal((await callTool(ctx, agent, 'team_status', {})).isError, true)

  const staleGeneration = await team.bind(agent, {
    generation: 1, allowedTools: ['team_status'], teamId: 'team-test', memberId: 'member-test', role: 'member', instanceId: 'instance-test',
  })
  assert.equal(staleGeneration.ok, false, 'a released generation cannot be bound again')
  assert.equal(staleGeneration.error.code, 'GENERATION_CONFLICT')
  const rebound = await team.bind(agent, {
    generation: 2, allowedTools: ['team_status'], teamId: 'team-test', memberId: 'member-test', role: 'member', instanceId: 'instance-test',
  })
  assert.equal(rebound.ok, true, JSON.stringify(rebound))
  expectTools('live rebind remains closed for resources', ['team_status'])
  const blockedLease = await ctx.sessionGuard.establish({ sessionId, consumer: 'p5-test-restored-resource', tools: ['read'] })
  assert.equal(blockedLease.ok, false)
  assert.equal(blockedLease.error.code, 'UNAVAILABLE')
  await ensureTrust(sessionId)
  const restoredLease = await ctx.sessionGuard.establish({ sessionId, consumer: 'p5-test-restored-resource', tools: ['read'] })
  assert.equal(restoredLease.ok, true, JSON.stringify(restoredLease))
  expectTools('fresh human confirmation reopens resources', ['read', 'team_status'])
  const oldReleasedStatus = await team.status(binding.bindingId)
  assert.equal(oldReleasedStatus.ok, true)
  assert.equal(oldReleasedStatus.value.state, 'released')
  assert.equal(oldReleasedStatus.value.leaseId, undefined, 'released binding must not reveal the successor lease')
  const staleCallback = await team.release(binding.bindingId)
  assert.equal(staleCallback.ok, true)
  const staleUpdate = await team.update({ bindingId: binding.bindingId, expectedRevision: 1, role: 'intruder' })
  assert.equal(staleUpdate.ok, false)
  assert.equal(staleUpdate.error.code, 'CLOSED')
  assert.equal((await team.status(rebound.value.bindingId)).value.state, 'active')
  assert.equal((await team.status(rebound.value.bindingId)).value.leaseId, restoredLease.value.leaseId)
  const restoredRead = await callTool(ctx, agent, 'read', allowed)
  assert.equal(restoredRead.isError, false)

  const added = await team.update({
    bindingId: rebound.value.bindingId, expectedRevision: 1, allowedTools: ['team_status', 'team_report'],
  })
  assert.equal(added.ok, true, JSON.stringify(added))
  expectTools('collaboration tool added', ['read', 'team_report', 'team_status'])
  assert.equal((await callTool(ctx, agent, 'team_report', {})).isError, false)
  assert.equal((await callTool(ctx, agent, 'read', allowed)).isError, false)
  const removed = await team.update({
    bindingId: rebound.value.bindingId, expectedRevision: 2, allowedTools: ['team_status'],
  })
  assert.equal(removed.ok, true, JSON.stringify(removed))
  expectTools('collaboration tool removed', ['read', 'team_status'])
  assert.equal((await callTool(ctx, agent, 'team_report', {})).isError, true)
  assert.equal((await callTool(ctx, agent, 'read', allowed)).isError, false)
  const readded = await team.update({
    bindingId: rebound.value.bindingId, expectedRevision: 3, allowedTools: ['team_status', 'team_report'],
  })
  assert.equal(readded.ok, true, JSON.stringify(readded))
  expectTools('collaboration tool re-added', ['read', 'team_report', 'team_status'])
  assert.equal((await callTool(ctx, agent, 'team_report', {})).isError, false)
  assert.equal((await callTool(ctx, agent, 'read', allowed)).isError, false)

  assert.equal((await ctx.sessionGuard.revoke({ leaseId: restoredLease.value.leaseId })).ok, true)
  assert.equal((await ctx.sessionGuard.close({ leaseId: restoredLease.value.leaseId })).ok, true)
  expectTools('resource lease revoked after collaboration changes', ['team_report', 'team_status'])
  assert.equal((await callTool(ctx, agent, 'team_report', {})).isError, false)
  assert.equal((await team.release(rebound.value.bindingId)).ok, true)
  console.log('PASS live rebind, generation, lease attribution and collaboration re-authorization')

  let unboundPreMount = []
  let unboundPostMount = []
  const unbound = await ctx.agents.create({
    sessionId: randomUUID(),
    agentOptions: { provider: 'poc', model: 'none' },
    meta: { cwd: world.workspace, agentPreset: preset },
    async setup(scope, agent) {
      unboundPreMount = toolsOf(ctx, agent)
      await ctx.agentPresets.mount(scope, preset)
      unboundPostMount = toolsOf(ctx, agent)
    },
  })
  await root.attachSession(unbound.agent.session.id)
  assert.deepEqual(unboundPreMount, [], 'unpublished Agent has no tools before the preset mount')
  assert.deepEqual(unboundPostMount, [], 'preset-scoped managed root must close the directory before Agent publication')
  assert.deepEqual(toolsOf(ctx, unbound.agent), [], 'default-managed Agent must be closed without a Team binding')
  const unboundTool = await callTool(ctx, unbound.agent, 'read', { file_path: 'allowed/data.txt' })
  assert.equal(unboundTool.isError, true)

  const teamAgent = await ctx.agents.create({
    sessionId: randomUUID(),
    agentOptions: { provider: 'poc', model: 'none' },
    meta: { cwd: world.workspace, agentPreset: preset },
    async setup(scope, agent) {
      const result = await team.bind(agent, {
        generation: 1, allowedTools: ['team_status'], teamId: 'team-test', memberId: 'member-test', role: 'member', instanceId: 'instance-test',
      })
      assert.equal(result.ok, true, JSON.stringify(result))
    },
  })
  await root.attachSession(teamAgent.agent.session.id)
  assert.deepEqual(toolsOf(ctx, teamAgent.agent), ['team_status'])
  await ensureTrust(teamAgent.agent.session.id)
  const teamLease = await ctx.sessionGuard.establish({
    sessionId: teamAgent.agent.session.id, consumer: 'team-unload-resource', tools: ['read'],
  })
  assert.equal(teamLease.ok, true, JSON.stringify(teamLease))
  assert.deepEqual(toolsOf(ctx, teamAgent.agent), ['read', 'team_status'])

  await teamFiber.dispose()
  assert.deepEqual(toolsOf(ctx, teamAgent.agent), [], 'Team unload must close its collaboration set, bindings and resource lease')
  assert.equal((await callTool(ctx, teamAgent.agent, 'read', allowed)).isError, true)
  teamFiber = await ctx.plugin(teamPlugin, {})
  team = ctx.p5TestTeam
  assert.ok(team, 'reloaded test Team service provided')
  await team.ready

  const reloadAgent = await ctx.agents.create({
    sessionId: randomUUID(),
    agentOptions: { provider: 'poc', model: 'none' },
    meta: { cwd: world.workspace, agentPreset: preset },
    async setup(scope, agent) {
      const result = await team.bind(agent, {
        generation: 1, allowedTools: ['team_status'], teamId: 'team-test', memberId: 'member-test', role: 'member', instanceId: 'instance-test',
      })
      assert.equal(result.ok, true, JSON.stringify(result))
    },
  })
  await root.attachSession(reloadAgent.agent.session.id)
  assert.deepEqual(toolsOf(ctx, reloadAgent.agent), ['team_status'])

  const ordinaryPreset = 'dsh-guard-v040'
  const ordinarySession = randomUUID()
  const ordinary = await ctx.agents.create({
    sessionId: ordinarySession,
    agentOptions: { provider: 'poc', model: 'none' },
    meta: { cwd: world.workspace, agentPreset: ordinaryPreset },
    async setup(scope) { await ctx.agentPresets.mount(scope, ordinaryPreset) },
  })
  await root.attachSession(ordinarySession)
  assert.equal(toolsOf(ctx, ordinary.agent).includes('team_status'), false)
  await ensureTrust(ordinarySession)
  const ordinaryLease = await ctx.sessionGuard.establish({ sessionId: ordinarySession, consumer: 'ordinary-resource', tools: ['read'] })
  assert.equal(ordinaryLease.ok, true, JSON.stringify(ordinaryLease))
  assert.equal(toolsOf(ctx, ordinary.agent).includes('team_status'), false)
  assert.equal((await callTool(ctx, ordinary.agent, 'read', allowed)).isError, false)
  assert.equal((await ctx.sessionGuard.close({ leaseId: ordinaryLease.value.leaseId })).ok, true)
  console.log('PASS ordinary and managed Guard presets coexist without cross-visibility')

  let ttlBinding
  const ttlAgent = await ctx.agents.create({
    sessionId: randomUUID(),
    agentOptions: { provider: 'poc', model: 'none' },
    meta: { cwd: world.workspace, agentPreset: preset },
    async setup(scope, agent) {
      const result = await team.bind(agent, {
        generation: 1, allowedTools: ['team_status'], teamId: 'team-test', memberId: 'member-test', role: 'member',
        instanceId: 'instance-test', ttlMs: 1_000,
      })
      assert.equal(result.ok, true, JSON.stringify(result))
      ttlBinding = result.value
    },
  })
  await root.attachSession(ttlAgent.agent.session.id)
  assert.deepEqual(toolsOf(ctx, ttlAgent.agent), ['team_status'])
  let ttlStatus
  const ttlDeadline = Date.now() + 5_000
  while (Date.now() < ttlDeadline) {
    ttlStatus = await team.status(ttlBinding.bindingId)
    if (ttlStatus.ok && ttlStatus.value.state === 'expired') break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.equal(ttlStatus?.ok, true, JSON.stringify(ttlStatus))
  assert.equal(ttlStatus.value.state, 'expired')
  assert.deepEqual(toolsOf(ctx, ttlAgent.agent), [], 'expired managed binding hides all tools')
  assert.equal((await callTool(ctx, ttlAgent.agent, 'team_status', {})).isError, true)
  console.log('PASS managed binding TTL expires in the real host')

  await plugin.dispose()
  assert.equal(ctx.sessionGuard, undefined)
  let afterGuardDispose
  let afterGuardDisposeError
  try { afterGuardDispose = toolsOf(ctx, reloadAgent.agent) } catch (error) { afterGuardDisposeError = error }
  assert.ok(afterGuardDisposeError?.name === 'ToolRegistryUnavailableError' || (Array.isArray(afterGuardDispose) && afterGuardDispose.length === 0),
    'Guard unload must not expose ordinary or native tools for a managed Agent')
  console.log('PASS default-closed unbound Agent, Team unload/reload and Guard unload')

} finally {
  await ctx.fiber.dispose()
}
