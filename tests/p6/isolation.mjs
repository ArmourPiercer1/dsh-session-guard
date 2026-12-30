// Cross-workspace isolation in one real host: two Guard Agents, two workspace
// roots, distinct external-tool and skill policies, shared skill names with
// different bodies, and no cross-root read or trust leakage.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { callTool, mountHost, newHome, peer, routeRequest, toolsOf } from '../p5/scoped-root/host.mjs'

assert.equal(process.version, 'v24.22.3', 'run P6 isolation tests on Node 24.22.3')
const world = newHome('p6-isolation')
world.guardRoot = JSON.parse(readFileSync('.artifacts/probe/bundle.json', 'utf8')).root
const workspaceA = world.workspace
const workspaceB = join(world.root, 'workspace-b')
for (const workspace of [workspaceA, workspaceB]) {
  mkdirSync(join(workspace, '.git'), { recursive: true })
  mkdirSync(join(workspace, 'allowed'), { recursive: true })
  writeFileSync(join(workspace, 'allowed', 'data.txt'), `DATA_${workspace === workspaceA ? 'A' : 'B'}\n`)
  mkdirSync(join(workspace, '.dsh', 'skills', 'shared-skill'), { recursive: true })
  writeFileSync(join(workspace, '.dsh', 'skills', 'shared-skill', 'SKILL.md'),
    `---\nname: shared-skill\ndescription: Shared name, workspace-local body.\n---\n\nSHARED_BODY_${workspace === workspaceA ? 'A' : 'B'}\n`)
}
const policyA = `version: 1
sandboxBackend: landlock
tools:
  read:
    read:
      allow: [allowed]
externalTools:
  p6_extra_000: allow
  p6_extra_001: deny
  p6_extra_002: ask
skills:
  shared-skill: allow
  a-only: allow
`
const policyB = `version: 1
sandboxBackend: landlock
tools:
  read:
    read:
      allow: [allowed]
externalTools:
  p6_extra_000: deny
  p6_extra_001: allow
  p6_extra_002: ask
skills:
  shared-skill: allow
  b-only: allow
`
writeFileSync(join(workspaceA, '.dsh-guard', 'policy.yaml'), policyA)
mkdirSync(join(workspaceB, '.dsh-guard'), { recursive: true })
writeFileSync(join(workspaceB, '.dsh-guard', 'policy.yaml'), policyB)
for (const [workspace, name, body] of [[workspaceA, 'a-only', 'A_ONLY_BODY'], [workspaceB, 'b-only', 'B_ONLY_BODY']]) {
  mkdirSync(join(workspace, '.dsh', 'skills', name), { recursive: true })
  writeFileSync(join(workspace, '.dsh', 'skills', name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Only in one workspace.\n---\n\n${body}\n`)
}

const { ctx, routes, origin } = await mountHost(world, 'dsh-guard-v040', { skills: true })
const fibers = []
try {
  await ctx.workspaceRegistry.create(workspaceB)
  const extra = await import(pathToFileURL(join(process.cwd(), 'tests/p6/plugins/extra-tools.mjs')).href)
  fibers.push(await ctx.plugin(extra, { count: 3 }))
  async function createAt(workspace) {
    const sessionId = randomUUID()
    const created = await ctx.agents.create({
      sessionId, agentOptions: { provider: 'poc', model: 'none' },
      meta: { cwd: workspace, agentPreset: 'dsh-guard-v040' },
      async setup(scope) { await ctx.agentPresets.mount(scope, 'dsh-guard-v040') },
    })
    const root = ctx.workspaceRegistry.list().find(item => item.path === workspace)
    assert.ok(root, `workspace root missing: ${workspace}`)
    await root.attachSession(sessionId)
    return created.agent
  }
  const agentA = await createAt(workspaceA)
  const agentB = await createAt(workspaceB)
  const humanA = peer()
  const previewA = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: agentA.session.id }, { peer: humanA })
  assert.equal(previewA.body.outcome, 'preview', JSON.stringify(previewA.body))
  const commitA = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
    id: agentA.session.id, challenge: previewA.body.challenge, action: previewA.body.action, scope: 'workspace',
  }, { navigation: true, peer: humanA })
  assert.equal(commitA.body.outcome, 'enabled', JSON.stringify(commitA.body))

  // A's workspace trust must not auto-authorize B; B needs its own review.
  const statusB = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: agentB.session.id }, { peer: peer() })
  assert.equal(statusB.body.state, 'needs-review', JSON.stringify(statusB.body))
  const humanB = peer()
  const previewB = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: agentB.session.id }, { peer: humanB })
  assert.equal(previewB.body.outcome, 'preview', JSON.stringify(previewB.body))
  const commitB = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
    id: agentB.session.id, challenge: previewB.body.challenge, action: previewB.body.action, scope: 'workspace',
  }, { navigation: true, peer: humanB })
  assert.equal(commitB.body.outcome, 'enabled', JSON.stringify(commitB.body))

  const visibleA = toolsOf(ctx, agentA), visibleB = toolsOf(ctx, agentB)
  assert.ok(visibleA.includes('p6_extra_000') && visibleA.includes('p6_extra_002'))
  assert.equal(visibleA.includes('p6_extra_001'), false)
  assert.ok(visibleB.includes('p6_extra_001') && visibleB.includes('p6_extra_002'))
  assert.equal(visibleB.includes('p6_extra_000'), false)
  const descriptionA = String(ctx.tools.get('skill', agentA)?.description ?? '')
  const descriptionB = String(ctx.tools.get('skill', agentB)?.description ?? '')
  assert.match(descriptionA, /shared-skill/)
  assert.match(descriptionA, /a-only/)
  assert.equal(descriptionA.includes('b-only'), false)
  assert.match(descriptionB, /shared-skill/)
  assert.match(descriptionB, /b-only/)
  assert.equal(descriptionB.includes('a-only'), false)

  // Shared skill name resolves to each workspace's own body.
  const sharedA = await callTool(ctx, agentA, 'skill', { name: 'shared-skill' })
  const sharedB = await callTool(ctx, agentB, 'skill', { name: 'shared-skill' })
  assert.equal(sharedA.isError, false, JSON.stringify(sharedA.content))
  assert.equal(sharedB.isError, false, JSON.stringify(sharedB.content))
  const textA = sharedA.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
  const textB = sharedB.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
  assert.match(textA, /SHARED_BODY_A/)
  assert.match(textB, /SHARED_BODY_B/)
  assert.equal(textA.includes('SHARED_BODY_B'), false)
  assert.equal(textB.includes('SHARED_BODY_A'), false)
  assert.equal((await callTool(ctx, agentA, 'skill', { name: 'b-only' })).isError, true)
  assert.equal((await callTool(ctx, agentB, 'skill', { name: 'a-only' })).isError, true)
  assert.equal((await callTool(ctx, agentA, 'skill', { name: 'a-only' })).isError, false)
  assert.equal((await callTool(ctx, agentB, 'skill', { name: 'b-only' })).isError, false)

  // External host tools are global, but each workspace's policy controls use.
  assert.equal((await callTool(ctx, agentA, 'p6_extra_000', { marker: 'A' })).isError, false)
  assert.equal((await callTool(ctx, agentA, 'p6_extra_001', { marker: 'A-deny' })).isError, true)
  assert.equal((await callTool(ctx, agentB, 'p6_extra_001', { marker: 'B' })).isError, false)
  assert.equal((await callTool(ctx, agentB, 'p6_extra_000', { marker: 'B-deny' })).isError, true)

  // Native filesystem reads stay inside each confirmed workspace.
  assert.equal((await callTool(ctx, agentA, 'read', { file_path: 'allowed/data.txt' })).isError, false)
  assert.equal((await callTool(ctx, agentB, 'read', { file_path: 'allowed/data.txt' })).isError, false)
  assert.equal((await callTool(ctx, agentA, 'read', { file_path: join(workspaceB, 'allowed', 'data.txt') })).isError, true)
  assert.equal((await callTool(ctx, agentB, 'read', { file_path: join(workspaceA, 'allowed', 'data.txt') })).isError, true)
  console.log('PASS cross-workspace isolation: separate trust, external policies, shared skill names and no cross-root reads')
} finally {
  for (const fiber of fibers.reverse()) { try { await fiber.dispose() } catch {} }
  await ctx.fiber.dispose()
}
