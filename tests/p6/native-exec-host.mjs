// Real-host host-target case: with DSH's exec-host registry and switch style
// loaded before Guard, a selected non-local host gives native read and bound
// external tools an exec.host. Guard must refuse them without local data or
// execution; a Guard-owned skill stays host-independent for local use.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { callTool, createAgent, mountHost, newHome, peer, routeRequest, toolsOf } from '../p5/scoped-root/host.mjs'

assert.equal(process.version, 'v24.22.3', 'run P6 native exec-host tests on Node 24.22.3')
const world = newHome('p6-native-exec-host')
world.guardRoot = JSON.parse(readFileSync('.artifacts/probe/bundle.json', 'utf8')).root
mkdirSync(join(world.workspace, '.dsh', 'skills', 'remote-skill-allow'), { recursive: true })
writeFileSync(join(world.workspace, '.dsh', 'skills', 'remote-skill-allow', 'SKILL.md'),
  '---\nname: remote-skill-allow\ndescription: P6 native stack skill.\n---\n\nP6_NATIVE_SKILL_BODY\n')
writeFileSync(join(world.workspace, '.dsh-guard', 'policy.yaml'), `${readFileSync(join(world.workspace, '.dsh-guard', 'policy.yaml'), 'utf8')}externalTools:\n  host_probe: allow\nskills:\n  remote-skill-allow: allow\n`)
const { ctx, routes, origin } = await mountHost(world, 'dsh-guard-v040', { toolExecHost: true, skills: true })
try {
  const probe = await import(new URL('./plugins/host-probe.mjs', import.meta.url).href)
  await ctx.plugin({ name: probe.name, inject: probe.inject, apply: probe.apply }, { log: undefined })
  const { agent } = await createAgent(ctx, world, 'dsh-guard-v040')
  const human = peer()
  const preview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: agent.session.id }, { peer: human })
  assert.equal(preview.body.outcome, 'preview', JSON.stringify(preview.body))
  const committed = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
    id: agent.session.id, challenge: preview.body.challenge, action: preview.body.action, scope: 'workspace',
  }, { navigation: true, peer: human })
  assert.equal(committed.body.outcome, 'enabled', JSON.stringify(committed.body))
  assert.ok(toolsOf(ctx, agent).includes('skill'), 'real tool-exec-host must not hide the Guard skill tool')
  assert.equal(ctx.tools.get('skill', agent)?.host, 'independent')
  const text = result => result.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
  const approvalCalls = []
  ctx.approval.request = async request => { approvalCalls.push(request.toolName); return 'allowed-once' }
  const local = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
  assert.equal(local.isError, false, JSON.stringify(local.content))
  const localSkill = await callTool(ctx, agent, 'skill', { name: 'remote-skill-allow' })
  assert.equal(localSkill.isError, false, 'Skill tool must activate and load locally under real tool-exec-host')
  assert.match(text(localSkill), /P6_NATIVE_SKILL_BODY/)
  assert.deepEqual(approvalCalls, [], 'allow skill must not ask locally')
  agent.session.append('workspace-root/change', { cwd: world.workspace, host: { id: 'remote-poc', cwd: '/remote/workspace' } })
  assert.equal(ctx.get('workingDirectory').host(agent.session)?.id, 'remote-poc')
  const remote = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
  assert.equal(remote.isError, true, 'native read on a non-local host must be refused')
  assert.match(text(remote), /^Error: guard requires a local execution host$/, text(remote))
  assert.equal(text(remote).includes('POC_ALLOWED_LINE'), false, 'remote host read must not return local data')
  const remoteExternal = await callTool(ctx, agent, 'host_probe', { marker: 'remote-external' })
  assert.equal(remoteExternal.isError, true, 'bound external allow on a non-local host must be refused')
  assert.match(text(remoteExternal), /^Error: guard requires a local execution host$/, text(remoteExternal))
  const remoteSkill = await callTool(ctx, agent, 'skill', { name: 'remote-skill-allow' })
  assert.equal(remoteSkill.isError, true, 'skill on a non-local host must be refused')
  assert.match(text(remoteSkill), /^Error: guard skills require a local execution host$/, text(remoteSkill))
  assert.equal(approvalCalls.length, 0, 'remote skill must not raise an approval card under real tool-exec-host')
  assert.equal(text(remoteSkill).includes('P6_NATIVE_SKILL_BODY'), false)
  console.log('PASS native/external/skill host-target: local controls succeed, selected non-local host is refused before any local read, external execution or skill load')
} finally {
  await ctx.fiber.dispose()
}
