// P4 real-host regression: a workspace policy change revokes a second Guard
// session in the same workspace and terminates a long-running bash PTY.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { callTool, createAgent, mountHost, newHome, peer, routeRequest } from '../p5/scoped-root/host.mjs'

assert.equal(process.version, 'v24.22.3', 'run P4 real-host tests on Node 24.22.3')
const world = newHome('p4-workspace')
world.guardRoot = JSON.parse(readFileSync('.artifacts/probe/bundle.json', 'utf8')).root
const preset = 'dsh-guard-v040'
const { ctx, routes, origin } = await mountHost(world, preset)
try {
  const a = (await createAgent(ctx, world, preset)).agent
  const b = (await createAgent(ctx, world, preset)).agent
  async function ensureTrust(agent, scope = 'workspace') {
    const human = peer()
    const preview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: agent.session.id }, { peer: human })
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    if (preview.body.outcome === 'trusted') return
    assert.equal(preview.body.outcome, 'preview', JSON.stringify(preview.body))
    const commit = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
      id: agent.session.id, challenge: preview.body.challenge, action: preview.body.action, scope,
    }, { navigation: true, peer: human })
    assert.equal(commit.status, 200, JSON.stringify(commit.body))
    assert.ok(commit.body.outcome === 'enabled' || commit.body.outcome === 'reloaded', JSON.stringify(commit.body))
    assert.equal(commit.body.scope, scope)
  }
  await ensureTrust(a, 'session')
  const sessionDetails = await routeRequest(routes, origin, '/dsh-session-guard/details', { id: a.session.id }, { peer: peer() })
  assert.equal(sessionDetails.status, 200, JSON.stringify(sessionDetails.body))
  assert.equal(sessionDetails.body.outcome, 'details')
  assert.equal(sessionDetails.body.scope, 'session', 'a session-only confirmation is visible as such')
  const bProbe = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: b.session.id }, { peer: peer() })
  assert.equal(bProbe.status, 200, JSON.stringify(bProbe.body))
  assert.equal(bProbe.body.outcome, 'preview', 'a session-only confirmation must not trust the other workspace session')
  await ensureTrust(a, 'workspace')
  const bAfterWorkspace = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: b.session.id }, { peer: peer() })
  assert.equal(bAfterWorkspace.status, 200, JSON.stringify(bAfterWorkspace.body))
  assert.equal(bAfterWorkspace.body.outcome, 'trusted', 'an explicit workspace confirmation is what applies to the other session')
  console.log('PASS session-only trust is isolated; explicit workspace trust is shared')
  for (const agent of [a, b]) {
    const lease = await ctx.sessionGuard.establish({
      sessionId: agent.session.id, consumer: 'p4-scope-test', tools: ['read', 'bash'],
    })
    assert.equal(lease.ok, true, JSON.stringify(lease))
    const read = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
    assert.equal(read.isError, false, 'both sessions start trusted and readable')
  }

  const cwd = world.workspace
  const marker = join(cwd, 'build', 'p4-long-started.txt')
  const long = ctx.tools.execute({
    agent: a,
    signal: AbortSignal.timeout(20_000),
    calls: [{
      type: 'tool-call', id: 'p4-long-bash', name: 'bash',
      arguments: JSON.stringify({ command: 'printf P4_LONG_STARTED > build/p4-long-started.txt; sleep 20' }),
    }],
  })
  for (let i = 0; i < 100 && !existsSync(marker); i += 1) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(existsSync(marker), true, 'long-running bash reached the PTY')

  const policyPath = join(cwd, '.dsh-guard', 'policy.yaml')
  const currentDigest = createHash('sha256').update(readFileSync(policyPath)).digest('hex')
  const human = peer()
  const candidate = await routeRequest(routes, origin, '/dsh-session-guard/policy-candidate', {
    id: a.session.id, content: 'version: 1\ntools: {}\n', expectedDigest: currentDigest,
  }, { peer: human })
  assert.equal(candidate.status, 200, JSON.stringify(candidate.body))
  assert.equal(candidate.body.outcome, 'candidate', JSON.stringify(candidate.body))
  const saved = await routeRequest(routes, origin, '/dsh-session-guard/policy-save', {
    id: a.session.id, challenge: candidate.body.challenge,
  }, { navigation: true, peer: human })
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  assert.equal(saved.body.outcome, 'saved', JSON.stringify(saved.body))

  const settled = await Promise.race([
    long.then(batch => ({ batch }), error => ({ error })),
    new Promise(resolve => setTimeout(() => resolve('still-running'), 3_000)),
  ])
  assert.notEqual(settled, 'still-running', 'long-running bash must settle after workspace invalidation')
  if ('batch' in settled) {
    const result = settled.batch.results.at(0)?.result
    assert.equal(result?.isError, true, JSON.stringify(result))
  }

  for (const agent of [a, b]) {
    const denied = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
    assert.equal(denied.isError, true, 'both same-workspace sessions lose execution after policy change')
  }
  console.log('PASS workspace policy change revokes both same-root sessions and their long-running bash PTY')
} finally {
  await ctx.fiber.dispose()
}
