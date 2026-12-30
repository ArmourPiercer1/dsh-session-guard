// Real-host H-2 regression: repeatedly validate/read with a large policy after
// the config compile and preview caches exist. It also proves the cheap policy
// probe still invalidates the caches when the policy file changes.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { callTool, createAgent, mountHost, newHome, peer, routeRequest, trust } from '../p5/scoped-root/host.mjs'

assert.equal(process.version, 'v24.22.3', 'run P6 real-host benchmarks on Node 24.22.3')
const world = newHome('p6-perf')
world.guardRoot = JSON.parse(readFileSync('.artifacts/probe/bundle.json', 'utf8')).root
const paths = 4000
const allow = Array.from({ length: paths }, (_, index) => `        - bulk/${String(index).padStart(6, '0')}-${'x'.repeat(36)}`)
const largePolicy = `version: 1\nsandboxBackend: landlock\ntools:\n  read:\n    read:\n      allow:\n        - allowed\n${allow.join('\n')}\n`
assert.ok(Buffer.byteLength(largePolicy) > 200_000, 'benchmark policy should be large')
const policyPath = join(world.workspace, '.dsh-guard', 'policy.yaml')
writeFileSync(policyPath, largePolicy)
const { ctx, routes, origin } = await mountHost(world, 'dsh-guard-v040')
try {
  const { agent } = await createAgent(ctx, world, 'dsh-guard-v040')
  const started = performance.now()
  const confirmed = await trust(ctx, routes, origin, agent.session.id)
  assert.equal(confirmed.commit.body.outcome, 'enabled')
  console.log('PASS large policy confirmation completed', Math.round(performance.now() - started), 'ms')

  const warm = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
  assert.equal(warm.isError, false, JSON.stringify(warm.content))
  const samples = []
  for (let index = 0; index < 7; index += 1) {
    const start = performance.now()
    const result = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
    samples.push(performance.now() - start)
    assert.equal(result.isError, false, JSON.stringify(result.content))
  }
  samples.sort((a, b) => a - b)
  const p95 = samples[Math.ceil(samples.length * 0.95) - 1]
  console.log('PASS large policy cached read p50/p95 ms', samples[Math.floor(samples.length / 2)].toFixed(2), p95.toFixed(2))
  assert.ok(p95 < 50, `cached read p95 ${p95.toFixed(2)} ms should stay below 50 ms`)

  writeFileSync(policyPath, largePolicy + '# H-2 cache invalidation\n')
  const changed = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: agent.session.id }, { peer: peer() })
  assert.equal(changed.status, 200, JSON.stringify(changed.body))
  assert.equal(changed.body.state, 'changed', `large policy change must invalidate the compiled cache: ${JSON.stringify(changed.body)}`)
  console.log('PASS large policy change invalidates the cache')
} finally {
  await ctx.fiber.dispose()
}
