// P4 real-host regression: a workspace policy change revokes a second Guard
// session in the same workspace and terminates a long-running bash PTY.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  async function preview(agent) {
    const human = peer()
    const result = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: agent.session.id }, { peer: human })
    assert.equal(result.status, 200, JSON.stringify(result.body))
    return { human, body: result.body }
  }
  async function commit(agent, human, prepared, scope) {
    const result = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
      id: agent.session.id, challenge: prepared.challenge, action: prepared.action, scope,
    }, { navigation: true, peer: human })
    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.equal(result.body.scope, scope)
    return result.body
  }
  const aStart = await preview(a)
  assert.equal(aStart.body.outcome, 'preview')
  const aSession = await commit(a, aStart.human, aStart.body, 'session')
  assert.equal(aSession.outcome, 'enabled')
  const sessionDetails = await routeRequest(routes, origin, '/dsh-session-guard/details', { id: a.session.id }, { peer: peer() })
  assert.equal(sessionDetails.status, 200, JSON.stringify(sessionDetails.body))
  assert.equal(sessionDetails.body.outcome, 'details')
  assert.equal(sessionDetails.body.scope, 'session', 'a session-only confirmation is visible as such')

  // B confirms workspace trust. A is still session-scoped and must be asked
  // again rather than silently adopting the new workspace row.
  const bStart = await preview(b)
  assert.equal(bStart.body.outcome, 'preview', 'a session-only confirmation must not trust the other workspace session')
  const bWorkspace = await commit(b, bStart.human, bStart.body, 'workspace')
  assert.equal(bWorkspace.outcome, 'enabled')
  const aStillSession = await routeRequest(routes, origin, '/dsh-session-guard/details', { id: a.session.id }, { peer: peer() })
  assert.equal(aStillSession.body.scope, 'session')
  const aReview = await preview(a)
  assert.equal(aReview.body.outcome, 'preview', 'existing workspace trust must not silently promote a live session scope')
  assert.equal(aReview.body.action, 'reload')
  const aWorkspace = await commit(a, aReview.human, aReview.body, 'workspace')
  assert.equal(aWorkspace.outcome, 'reloaded')
  assert.equal(aWorkspace.scope, 'workspace')
  console.log('PASS session-only trust is isolated and is not silently promoted by workspace trust')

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

  // H-1: a reload/new activation must not auto-fallback and widen read after a
  // workspace policy was confirmed. First make the current policy the verified
  // workspace state, then make selection ambiguous and finally missing.
  const refreshed = await preview(b)
  if (refreshed.body.outcome === 'preview') {
    const confirmed = await commit(b, refreshed.human, refreshed.body, 'workspace')
    assert.equal(confirmed.scope, 'workspace', 'workspace trust row remains current after refresh')
  } else {
    assert.equal(refreshed.body.outcome, 'trusted', JSON.stringify(refreshed.body))
  }
  writeFileSync(join(cwd, '.dsh-guard', 'strict.yaml'), 'version: 1\ntools: {}\n')
  const ambiguous = (await createAgent(ctx, world, preset)).agent
  const ambiguousStatus = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: ambiguous.session.id }, { peer: peer() })
  assert.equal(ambiguousStatus.status, 200, JSON.stringify(ambiguousStatus.body))
  assert.equal(ambiguousStatus.body.state, 'paused', JSON.stringify(ambiguousStatus.body))
  assert.match(ambiguousStatus.body.reason ?? '', /configuration changed after a confirmed policy/i)
  rmSync(join(cwd, '.dsh-guard'), { recursive: true, force: true })
  const missing = (await createAgent(ctx, world, preset)).agent
  const missingStatus = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: missing.session.id }, { peer: peer() })
  assert.equal(missingStatus.status, 200, JSON.stringify(missingStatus.body))
  assert.equal(missingStatus.body.state, 'paused', JSON.stringify(missingStatus.body))
  assert.match(missingStatus.body.reason ?? '', /configuration changed after a confirmed policy/i)
  console.log('PASS a reload after workspace trust pauses on ambiguous or missing policy instead of auto-fallback')
} finally {
  await ctx.fiber.dispose()
}
