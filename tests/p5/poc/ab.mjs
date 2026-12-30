#!/usr/bin/env node
// POC-ONLY / DO NOT MERGE. Runs the two packaging variants against the real
// host and real Guard reader. A = a Team-id preset (Guard adopts its id);
// B = Guard's own preset plus a tools-only provider. Both use one preset.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildProduct } from '../../../scripts/build.mjs'
import { callTool, createAgent, mountHost, newHome, toolText, toolsOf, trust } from './host.mjs'

const checks = []
const check = (id, ok, detail = '') => {
  const item = { id, ok: ok === true, detail: String(detail).slice(0, 700) }
  checks.push(item)
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${id}${item.detail ? ` — ${item.detail}` : ''}`)
}
const worldRoots = []
mkdirSync('.artifacts/poc/build', { recursive: true })
const build = await buildProduct('guard', '.artifacts/poc/build')
const teamUrl = pathToFileURL(join(process.cwd(), 'tests', 'p5', 'poc', 'team-tools.mjs')).href
const results = []

for (const variant of [
  { name: 'A', id: 'dsh-team-v040', label: 'Team preset id; Guard adopts it' },
  { name: 'B', id: 'dsh-guard-v040', label: "Guard preset; tools-only Team provider" },
]) {
  const world = newHome(`ab-${variant.name.toLowerCase()}`)
  world.guardRoot = build.root
  worldRoots.push(world)
  const log = join(world.root, 'team.jsonl')
  const guardConfig = {
    pocDual: {
      id: variant.id,
      name: `PoC ${variant.name} dual`,
      plugins: [{ id: 'poc-team', name: teamUrl, config: { log } }],
      tools: ['team_status'],
    },
  }
  try {
    const { ctx, routes, origin } = await mountHost(world, { guardConfig, preset: variant.id })
    const agent = await createAgent(ctx, world, variant.id)
    const composed = ctx.agentPresets.composedPreset(agent.ctx)
    const recorded = ctx.agentPresets.presetForSession(agent.session)
    check(`${variant.name}-composed`, composed === variant.id, `${composed} recorded=${recorded}`)
    check(`${variant.name}-recorded`, recorded === variant.id, String(recorded))
    check(`${variant.name}-two-providers-visible`, toolsOf(ctx, agent).includes('team_status'), toolsOf(ctx, agent).join(','))
    await trust(ctx, routes, origin, agent.session.id)
    const after = toolsOf(ctx, agent)
    check(`${variant.name}-guard-tools`, after.includes('read') && after.includes('bash'), after.join(','))
    check(`${variant.name}-team-tool`, after.includes('team_status'), after.join(','))
    const team = await callTool(ctx, agent, 'team_status', {})
    check(`${variant.name}-team-call`, team.isError !== true && toolText(team).includes('member=alice'), toolText(team))
    const read = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
    check(`${variant.name}-guard-read`, read.isError !== true && toolText(read).includes('POC_ALLOWED_LINE'), toolText(read))
    const denied = await callTool(ctx, agent, 'read', { file_path: '.dsh-guard/policy.yaml' })
    check(`${variant.name}-guard-deny`, denied.isError === true && /managed read refused/.test(toolText(denied)), toolText(denied))
    const service = ctx.sessionGuard
    const lease = await service.establish({ sessionId: agent.session.id, consumer: 'poc-team', tools: ['read'] })
    check(`${variant.name}-lease`, lease.ok === true, JSON.stringify(lease))
    const leasedTeam = await callTool(ctx, agent, 'team_status', {})
    check(`${variant.name}-lease-does-not-cover-team`, leasedTeam.isError === true && /does not include tool team_status/.test(toolText(leasedTeam)), toolText(leasedTeam))
    const revoked = await service.revoke({ leaseId: lease.value.leaseId })
    check(`${variant.name}-revoke`, revoked.ok === true && revoked.value.state === 'revoked', JSON.stringify(revoked))
    const afterRevoke = await callTool(ctx, agent, 'team_status', {})
    check(`${variant.name}-revoke-stops-team-tool`, afterRevoke.isError === true && /lease revoked/.test(toolText(afterRevoke)), toolText(afterRevoke))
    results.push({ variant, sessionId: agent.session.id, composed, recorded, after, afterRevoke: { isError: afterRevoke.isError === true, text: toolText(afterRevoke) } })
  } catch (error) {
    results.push({ variant, error: error?.stack ?? String(error) })
    check(`${variant.name}-no-uncaught`, false, error?.message)
  } finally {
    world.cleanup()
  }
}

const outcome = checks.every(item => item.ok) ? 'pass' : 'fail'
writeFileSync(join('.artifacts', 'poc', 'ab-result.json'), JSON.stringify({ outcome, checks, results }, null, 2) + '\n')
console.log(JSON.stringify({ outcome, checks: checks.map(item => ({ id: item.id, ok: item.ok })) }, null, 2))
if (outcome !== 'pass') process.exitCode = 1
