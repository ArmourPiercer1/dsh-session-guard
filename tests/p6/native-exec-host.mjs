// Real-host native host-target case: with DSH's exec-host registry and switch
// style loaded before Guard, a selected non-local host gives native read an
// exec.host. Guard must refuse it without reading local data.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { callTool, createAgent, mountHost, newHome, peer, routeRequest } from '../p5/scoped-root/host.mjs'

assert.equal(process.version, 'v24.22.3', 'run P6 native exec-host tests on Node 24.22.3')
const world = newHome('p6-native-exec-host')
world.guardRoot = JSON.parse(readFileSync('.artifacts/probe/bundle.json', 'utf8')).root
writeFileSync(join(world.workspace, '.dsh-guard', 'policy.yaml'), `${readFileSync(join(world.workspace, '.dsh-guard', 'policy.yaml'), 'utf8')}externalTools:\n  host_probe: allow\n`)
const { ctx, routes, origin } = await mountHost(world, 'dsh-guard-v040', { toolExecHost: true })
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
  const text = result => result.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
  const local = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
  assert.equal(local.isError, false, JSON.stringify(local.content))
  agent.session.append('workspace-root/change', { cwd: world.workspace, host: { id: 'remote-poc', cwd: '/remote/workspace' } })
  assert.equal(ctx.get('workingDirectory').host(agent.session)?.id, 'remote-poc')
  const remote = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
  assert.equal(remote.isError, true, 'native read on a non-local host must be refused')
  assert.match(text(remote), /^Error: guard requires a local execution host$/, text(remote))
  assert.equal(text(remote).includes('POC_ALLOWED_LINE'), false, 'remote host read must not return local data')
  const remoteExternal = await callTool(ctx, agent, 'host_probe', { marker: 'remote-external' })
  assert.equal(remoteExternal.isError, true, 'bound external allow on a non-local host must be refused')
  assert.match(text(remoteExternal), /^Error: guard requires a local execution host$/, text(remoteExternal))
  console.log('PASS native/external host-target: local control succeeds, selected non-local host is refused before any local read or external execution')
} finally {
  await ctx.fiber.dispose()
}
