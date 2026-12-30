#!/usr/bin/env node
// POC-ONLY / DO NOT MERGE. Dual-provider experiment: one real Guard preset
// carries Guard's reader plus a tools-only provider that stands in for Team.
// It uses the real 0.3.0-rc.1 host, real Guard reader/execution, real preset
// composition, real service ceiling, and a scripted collaboration tool.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildProduct } from '../../../scripts/build.mjs'
import { callTool, createAgent, mountHost, newHome, toolText, toolsOf, trust } from './host.mjs'

const KEEP = process.argv.includes('--keep')
const checks = []
const check = (id, ok, detail = '') => {
  const item = { id, ok: ok === true, detail: String(detail).slice(0, 900) }
  checks.push(item)
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${id}${item.detail ? ` — ${item.detail}` : ''}`)
  return item.ok
}
const world = newHome('dual')
const result = { host: '0.3.0-rc.1', guardBuild: null, checks, outcome: null }
try {
  mkdirSync('.artifacts/poc/build', { recursive: true })
  const build = await buildProduct('guard', '.artifacts/poc/build')
  world.guardRoot = build.root
  result.guardBuild = { root: build.root, hash: build.hash }
  const teamLog = join(world.root, 'team.jsonl')
  const teamUrl = pathToFileURL(join(process.cwd(), 'tests', 'p5', 'poc', 'team-tools.mjs')).href
  const guardConfig = {
    pocDual: {
      id: 'poc-dual',
      name: 'PoC dual provider',
      plugins: [{ id: 'poc-team', name: teamUrl, config: { log: teamLog } }],
      tools: ['team_status'],
    },
  }
  const { ctx, routes, origin } = await mountHost(world, { guardConfig, preset: 'poc-dual' })
  const agent = await createAgent(ctx, world, 'poc-dual')
  result.sessionId = agent.session.id
  const before = toolsOf(ctx, agent)
  check('dual-preset-composed', before.includes('team_status'), before.join(','))
  check('guard-reader-tools-visible-before-trust', before.includes('read') && before.includes('bash'), before.join(','))

  const trusted = await trust(ctx, routes, origin, agent.session.id)
  result.trust = trusted.commit.body
  const after = toolsOf(ctx, agent)
  check('dual-tools-after-trust-exact', after.join(',') === ['bash', 'read', 'team_status'].sort().join(','), after.join(','))
  check('team-tool-not-hidden-by-guard-visibility', after.includes('team_status'), after.join(','))

  const team = await callTool(ctx, agent, 'team_status', {})
  check('team-tool-executes-through-pass-through', team.isError !== true && toolText(team).includes('member=alice'), toolText(team))
  const allowed = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
  check('guard-read-still-owned', allowed.isError !== true && toolText(allowed).includes('POC_ALLOWED_LINE'), toolText(allowed))
  const denied = await callTool(ctx, agent, 'read', { file_path: '.dsh-guard/policy.yaml' })
  check('guard-read-denied-still-owned', denied.isError === true && /managed read refused/.test(toolText(denied)), toolText(denied))

  const service = ctx.sessionGuard
  assert.ok(service, 'sessionGuard must be provided')
  const established = await service.establish({ sessionId: agent.session.id, consumer: 'poc-team', tools: ['read'] })
  check('consumer-lease-established', established.ok === true, JSON.stringify(established))
  const leasedRead = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
  check('leased-read-allowed', leasedRead.isError !== true, toolText(leasedRead))
  const leasedTeam = await callTool(ctx, agent, 'team_status', {})
  check('lease-ceiling-denies-passthrough-tool', leasedTeam.isError === true && /does not include tool team_status/.test(toolText(leasedTeam)), toolText(leasedTeam))
  const revoked = await service.revoke({ leaseId: established.value.leaseId })
  check('consumer-lease-revoked', revoked.ok === true && revoked.value.state === 'revoked', JSON.stringify(revoked))
  const revokedRead = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
  check('revoked-read-denied', revokedRead.isError === true && /lease revoked/.test(toolText(revokedRead)), toolText(revokedRead))
  const revokedTeam = await callTool(ctx, agent, 'team_status', {})
  check('revoked-ceiling-denies-team-tool', revokedTeam.isError === true && /lease revoked/.test(toolText(revokedTeam)), toolText(revokedTeam))

  result.teamLog = readFileSync(teamLog, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  result.outcome = checks.every(item => item.ok) ? 'pass' : 'fail'
  writeFileSync(join(world.root, 'result.json'), JSON.stringify(result, null, 2) + '\n')
  console.log(JSON.stringify({ outcome: result.outcome, sessionId: result.sessionId, before, after }, null, 2))
  if (result.outcome !== 'pass') process.exitCode = 1
} catch (error) {
  result.outcome = 'error'
  result.error = error?.stack ?? String(error)
  console.error(result.error)
  try { writeFileSync(join(world.root, 'result.json'), JSON.stringify(result, null, 2) + '\n') } catch {}
  process.exitCode = 1
} finally {
  if (!KEEP && result.outcome === 'pass') world.cleanup()
}
