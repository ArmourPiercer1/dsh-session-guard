#!/usr/bin/env node
// POC-ONLY / DO NOT MERGE. Session binding/release behavior with a second
// tools-only provider present.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildProduct } from '../../../scripts/build.mjs'
import { callTool, createAgent, mountHost, newHome, toolText, toolsOf, trust } from './host.mjs'

const checks = []
const check = (id, ok, detail = '') => {
  const item = { id, ok: ok === true, detail: String(detail).slice(0, 900) }
  checks.push(item); console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${id}${item.detail ? ` — ${item.detail}` : ''}`)
}
mkdirSync('.artifacts/poc/build', { recursive: true })
const build = await buildProduct('guard', '.artifacts/poc/build')
const world = newHome('lifecycle')
world.guardRoot = build.root
const result = { checks }
try {
  const guardConfig = { pocDual: { id: 'poc-dual', name: 'PoC lifecycle', plugins: [{ id: 'poc-team', name: pathToFileURL(join(process.cwd(), 'tests', 'p5', 'poc', 'team-tools.mjs')).href }], tools: ['team_status'] } }
  const { ctx, routes, origin } = await mountHost(world, { guardConfig, preset: 'poc-dual' })
  const agent = await createAgent(ctx, world, 'poc-dual')
  await trust(ctx, routes, origin, agent.session.id)
  const service = ctx.sessionGuard
  const lease = await service.establish({ sessionId: agent.session.id, consumer: 'poc-team', tools: ['read'] })
  check('lease-active', lease.ok === true, JSON.stringify(lease))
  const closed = await service.close({ leaseId: lease.value.leaseId })
  result.close = closed
  check('close-succeeds', closed.ok === true && closed.value.state === 'closed', JSON.stringify(closed))
  result.toolsAfterClose = toolsOf(ctx, agent)
  const readAfter = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
  const teamAfter = await callTool(ctx, agent, 'team_status', {})
  result.readAfter = { isError: readAfter.isError === true, text: toolText(readAfter) }
  result.teamAfter = { isError: teamAfter.isError === true, text: toolText(teamAfter) }
  check('closed-read-denied', readAfter.isError === true, toolText(readAfter))
  check('closed-team-tool-denied', teamAfter.isError === true, toolText(teamAfter))
  const status = await (await import('./host.mjs')).routeRequest(routes, origin, '/dsh-session-guard/status', { id: agent.session.id }, { peer: (await import('./host.mjs')).peer() })
  result.statusAfterClose = status.body
  check('status-rearms-after-close', status.status === 200 && status.body.state === 'trusted', JSON.stringify(status.body))
  const fresh = await service.establish({ sessionId: agent.session.id, consumer: 'poc-team', tools: ['read'] })
  result.reestablish = fresh
  check('reestablish-after-close', fresh.ok === true, JSON.stringify(fresh))
} catch (error) {
  result.error = error?.stack ?? String(error)
  check('lifecycle-no-uncaught', false, error?.message)
} finally {
  world.cleanup()
}
writeFileSync(join('.artifacts', 'poc', 'lifecycle-result.json'), JSON.stringify(result, null, 2) + '\n')
console.log(JSON.stringify({ outcome: checks.every(item => item.ok) ? 'observed' : 'unexpected', checks }, null, 2))
if (checks.some(item => !item.ok)) process.exitCode = 1
