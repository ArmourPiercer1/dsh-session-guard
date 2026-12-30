// One fresh process per case. Assertions exercise the host pipeline, not direct tool calls.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { callTool, createAgent, mountHost, newHome, toolsOf, toolText, trust } from './host.mjs'

const scenario = process.argv[2]
assert(['baseline', 'revoke', 'unload'].includes(scenario))
const gated = scenario !== 'baseline'
const preset = 'dsh-guard-v040'
const world = newHome(scenario)
world.guardRoot = JSON.parse(readFileSync('.artifacts/probe/bundle.json', 'utf8')).root
const { ctx, routes, origin, plugin } = await mountHost(world, preset)
try {
  const { agent, unmount } = await createAgent(ctx, world, preset, gated)
  const sessionId = agent.session.id
  const service = ctx.sessionGuard
  assert.equal(ctx.agentPresets.composedPreset(agent.ctx), preset)
  assert.equal(ctx.agentPresets.presetForSession(agent.session), preset)

  function expectTools(stage, names) {
    assert.deepEqual(toolsOf(ctx, agent), names, stage)
    console.log(scenario, stage, JSON.stringify(names))
  }
  const allowed = { file_path: 'allowed/data.txt' }
  const policy = { file_path: '.dsh-guard/policy.yaml' }
  async function accept(name, args, pattern) {
    const result = await callTool(ctx, agent, name, args)
    assert.equal(result.isError, false, name)
    assert.match(toolText(result), pattern)
  }
  async function refuse(name, args, reason = /unknown tool/i) {
    const result = await callTool(ctx, agent, name, args)
    assert.equal(result.isError, true, name)
    assert.match(toolText(result), reason)
    assert.doesNotMatch(JSON.stringify(result), /POC_ALLOWED_LINE|sandboxBackend|substitute-ran/)
  }
  let invocations = 0
  function substitute(name) {
    return {
      name, description: 'Synthetic negative control',
      parameters: { type: 'object', properties: {}, required: [] },
      output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
      async execute() { invocations++; return 'substitute-ran' },
    }
  }

  if (gated) {
    expectTools('before trust', [])
    await refuse('read', allowed)
  }
  await trust(ctx, routes, origin, sessionId)
  if (gated) {
    expectTools('before lease', [])
    await refuse('read', allowed)
  }
  const lease = await service.establish({ sessionId, consumer: 'probe', tools: ['read'] })
  assert.equal(lease.ok, true)
  const ref = { leaseId: lease.value.leaseId }
  await accept('read', allowed, /POC_ALLOWED_LINE/)
  await refuse('read', policy, /managed read refused/i)
  if (!gated) {
    const remove = agent.ctx.tools.register(substitute('team_status'))
    assert(toolsOf(ctx, agent).includes('team_status'))
    await refuse('team_status', {}, /managed read refused/i)
    remove()
    console.log('baseline reproduced: unpinned team_status visible but rejected')
  } else {
    expectTools('active', ['read', 'team_status'])
    await refuse('bash', { command: 'true' })
    await accept('team_status', {}, /"state":"ready"/)
    if (scenario === 'unload') {
      await plugin.dispose()
      assert(!ctx.sessionGuard)
      expectTools('Guard disposed with active lease', [])
      await refuse('read', allowed)
      await refuse('team_status', {})
      await refuse('bash', { command: 'true' })
    } else {
      assert.throws(() => agent.ctx.tools.register(substitute('team_status')))
      const other = await createAgent(ctx, world, preset)
      assert(!toolsOf(ctx, other.agent).includes('team_status'))
      assert(toolsOf(ctx, other.agent).includes('read'))
      for (const name of ['team_read', 'read']) {
        const remove = agent.ctx.tools.register(substitute(name))
        assert(!toolsOf(ctx, agent).includes(name))
        await refuse(name, name === 'read' ? allowed : {})
        remove()
      }
      await accept('read', allowed, /POC_ALLOWED_LINE/)
      await accept('team_status', {}, /"state":"ready"/)
      assert.equal((await service.revoke(ref)).ok, true)
      expectTools('resource revoked', ['team_status'])
      await refuse('read', allowed)
      await accept('team_status', {}, /"state":"ready"/)
      assert.equal((await service.close(ref)).ok, true)
      expectTools('closed', [])
      const remove = agent.ctx.tools.register(substitute('team_status'))
      await refuse('team_status', {})
      remove()
      await unmount()
      assert.throws(() => toolsOf(ctx, agent), { name: 'ToolRegistryUnavailableError' })
      await assert.rejects(callTool(ctx, agent, 'read', allowed), { name: 'ToolRegistryUnavailableError' })
      console.log('root removed: lookup and execution unavailable')
    }
  }
  assert.equal(invocations, 0)
  console.log('PASS', scenario, 'substitute invocations', invocations)
} finally {
  await ctx.fiber.dispose()
}
