// Real-host negative cases for non-local execution-host targets. Guard-managed
// calls are local-only: a bound external tool, an ask-mode skill, and native
// read must fail closed without reaching the tool body or raising an ask card.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { callTool, createAgent, mountHost, newHome, peer, routeRequest, toolsOf } from '../p5/scoped-root/host.mjs'

assert.equal(process.version, 'v24.22.3', 'run P6 exec-host tests on Node 24.22.3')
const world = newHome('p6-exec-host')
world.guardRoot = JSON.parse(readFileSync('.artifacts/probe/bundle.json', 'utf8')).root
for (const name of ['remote-skill-allow', 'remote-skill-ask']) {
  mkdirSync(join(world.workspace, '.dsh', 'skills', name), { recursive: true })
  writeFileSync(join(world.workspace, '.dsh', 'skills', name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: P6 remote host skill ${name}.\n---\n\nP6_REMOTE_SKILL_BODY\n`)
}
const policyFile = join(world.workspace, '.dsh-guard', 'policy.yaml')
writeFileSync(policyFile, `${readFileSync(policyFile, 'utf8')}externalTools:
  host_probe: allow
  host_probe_ask: ask
skills:
  remote-skill-allow: allow
  remote-skill-ask: ask
`)
const probeLog = join(world.root, 'host-probe.jsonl')
const { ctx, routes, origin } = await mountHost(world, 'dsh-guard-v040', { skills: true })
try {
  const probe = await import(pathToFileURL(join(process.cwd(), 'tests/p6/plugins/host-probe.mjs')).href)
  await ctx.plugin({ name: probe.name, inject: probe.inject, apply: probe.apply }, { log: probeLog })
  const { agent } = await createAgent(ctx, world, 'dsh-guard-v040')
  const human = peer()
  const preview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: agent.session.id }, { peer: human })
  assert.equal(preview.body.outcome, 'preview', JSON.stringify(preview.body))
  const committed = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
    id: agent.session.id, challenge: preview.body.challenge, action: preview.body.action, scope: 'workspace',
  }, { navigation: true, peer: human })
  assert.equal(committed.body.outcome, 'enabled', JSON.stringify(committed.body))
  const probeEntries = () => existsSync(probeLog) ? readFileSync(probeLog, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  const text = result => result.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
  const approvalCalls = []
  ctx.approval.request = async request => { approvalCalls.push(request.toolName); return 'allowed-once' }

  // Local controls.
  const local = await callTool(ctx, agent, 'host_probe', { marker: 'local' })
  assert.equal(local.isError, false, JSON.stringify(local.content))
  assert.equal(probeEntries().at(-1)?.host, null)
  const localSkill = await callTool(ctx, agent, 'skill', { name: 'remote-skill-allow' })
  assert.equal(localSkill.isError, false, JSON.stringify(localSkill.content))
  assert.match(text(localSkill), /P6_REMOTE_SKILL_BODY/)
  assert.ok(toolsOf(ctx, agent).includes('skill'))
  approvalCalls.length = 0
  ctx.approval.request = async request => { approvalCalls.push(request.toolName); return 'allowed-once' }
  const localAsk = await callTool(ctx, agent, 'host_probe_ask', { marker: 'local-ask' })
  assert.equal(localAsk.isError, false, JSON.stringify(localAsk.content))
  assert.deepEqual(approvalCalls, ['host_probe_ask'])

  agent.session.append('workspace-root/change', { cwd: world.workspace, host: { id: 'remote-poc', cwd: '/remote/workspace' } })
  assert.equal(ctx.get('workingDirectory').host(agent.session)?.id, 'remote-poc')

  const hostTarget = await callTool(ctx, agent, 'host_probe', { marker: 'remote' })
  assert.equal(hostTarget.isError, true, 'host-target external allow must be refused by Guard')
  assert.match(text(hostTarget), /^Error: guard requires a local execution host$/, text(hostTarget))
  assert.equal(probeEntries().some(entry => entry.marker === 'remote'), false, 'host-target tool body must not execute')

  const askCalls = approvalCalls.length
  const hostAsk = await callTool(ctx, agent, 'host_probe_ask', { marker: 'remote-ask' })
  assert.equal(hostAsk.isError, true, 'host-target external ask must be refused by Guard')
  assert.match(text(hostAsk), /^Error: guard requires a local execution host$/, text(hostAsk))
  assert.equal(approvalCalls.length, askCalls, 'a host-target ask must fail before the approval card')
  assert.equal(probeEntries().some(entry => entry.marker === 'remote-ask'), false)

  const skill = await callTool(ctx, agent, 'skill', { name: 'remote-skill-ask' })
  assert.equal(skill.isError, true, 'skill call on non-local host must be refused')
  assert.match(text(skill), /^Error: guard skills require a local execution host$/, text(skill))
  assert.equal(approvalCalls.length, askCalls, 'a non-local skill must not raise an approval card')
  assert.equal(text(skill).includes('P6_REMOTE_SKILL_BODY'), false)

  // A fresh activation that starts on a non-local host must not create the
  // Guard skill tool or become trusted, even if workspace trust already exists.
  const remoteAgent = (await createAgent(ctx, world, 'dsh-guard-v040')).agent
  remoteAgent.session.append('workspace-root/change', { cwd: world.workspace, host: { id: 'remote-poc', cwd: '/remote/workspace' } })
  const remoteHuman = peer()
  const remotePreview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: remoteAgent.session.id }, { peer: remoteHuman })
  assert.notEqual(remotePreview.body.outcome, 'trusted', JSON.stringify(remotePreview.body))
  let remoteEnabled = false
  if (remotePreview.body.outcome === 'preview') {
    const remoteCommit = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
      id: remoteAgent.session.id, challenge: remotePreview.body.challenge, action: remotePreview.body.action, scope: 'workspace',
    }, { navigation: true, peer: remoteHuman })
    remoteEnabled = remoteCommit.body.outcome === 'enabled'
    assert.notEqual(remoteCommit.body.outcome, 'enabled', JSON.stringify(remoteCommit.body))
  }
  assert.equal(remoteEnabled, false)
  assert.equal(toolsOf(ctx, remoteAgent).includes('skill'), false, 'non-local activation must not register the Guard skill tool')
  const remoteStatus = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: remoteAgent.session.id }, { peer: peer() })
  assert.notEqual(remoteStatus.body.state, 'trusted', JSON.stringify(remoteStatus.body))
  console.log('PASS non-local host: external allow/ask, ask-mode skill and fresh activation fail closed without execution, cards or Guard skill tool')
} finally {
  await ctx.fiber.dispose()
}
