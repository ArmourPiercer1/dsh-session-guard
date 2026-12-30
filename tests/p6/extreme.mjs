// Combined real-host P6 acceptance: 10-level workspace tree, 100 read path
// rules, 100 host plugin tools, 10 real MCP servers and 10 workspace skills in
// one ordinary Guard session with explicit allow/ask/deny policy.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { callTool, createAgent, mountHost, newHome, peer, routeRequest, toolsOf } from '../p5/scoped-root/host.mjs'

assert.equal(process.version, 'v24.22.3', 'run P6 combined acceptance on Node 24.22.3')
const here = dirname(fileURLToPath(import.meta.url))
const world = newHome('p6-extreme')
world.guardRoot = JSON.parse(readFileSync('.artifacts/probe/bundle.json', 'utf8')).root

// 10 nested layers below `deep`; represented by 100 explicit file rules.
const levels = Array.from({ length: 10 }, (_, index) => `l${index + 1}`)
const deepDir = join(world.workspace, 'deep', ...levels)
mkdirSync(deepDir, { recursive: true })
const deepFiles = Array.from({ length: 100 }, (_, index) => `deep/${levels.join('/')}/file-${String(index).padStart(3, '0')}.txt`)
for (const [index, file] of deepFiles.entries()) {
  writeFileSync(join(world.workspace, file), `EXTREME_READ_${index}\n`)
}

// 10 workspace skills: 7 allow, 2 ask, 1 deny.
const skillModes = {}
for (let index = 0; index < 10; index += 1) {
  const name = `p6-skill-${index}`
  const mode = index === 8 ? 'deny' : index === 6 || index === 7 ? 'ask' : 'allow'
  skillModes[name] = mode
  mkdirSync(join(world.workspace, '.dsh', 'skills', name), { recursive: true })
  writeFileSync(join(world.workspace, '.dsh', 'skills', name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Extreme workspace skill ${index}.\n---\n\nEXTREME_SKILL_BODY_${index}\n`)
}

// 100 host plugin tools: allow/ask/deny mixed.
const extraModes = {}
for (let index = 0; index < 100; index += 1) {
  extraModes[`p6_extra_${String(index).padStart(3, '0')}`] = index % 3 === 0 ? 'allow' : index % 3 === 1 ? 'ask' : 'deny'
}

// 10 real MCP servers, 20 tools; two echo tools have ask/deny modes.
const mcpNames = []
const mcpModes = {}
for (let index = 0; index < 10; index += 1) {
  for (const tool of ['echo', 'label']) {
    const name = `mcp__poc${index}__${tool}`
    mcpNames.push(name)
    mcpModes[name] = 'allow'
  }
}
mcpModes['mcp__poc1__echo'] = 'ask'
mcpModes['mcp__poc2__echo'] = 'deny'

// 100 path read rules exactly; bash still has the baseline build/allow paths.
const readRules = deepFiles.map(file => `        - ${file}`).join('\n')
const external = { ...extraModes, ...mcpModes }
const policy = `version: 1
sandboxBackend: landlock
tools:
  read:
    read:
      allow:
${readRules}
  bash:
    read:
      allow: [allowed]
    write:
      allow: [build]
    execute: allow
externalTools:
${Object.entries(external).map(([name, mode]) => `  ${name}: ${mode}`).join('\n')}
skills:
${Object.entries(skillModes).map(([name, mode]) => `  ${name}: ${mode}`).join('\n')}
`
writeFileSync(join(world.workspace, '.dsh-guard', 'policy.yaml'), policy)

const { ctx, routes, origin } = await mountHost(world, 'dsh-guard-v040', { skills: true })
const fibers = []
try {
  const extra = await import(pathToFileURL(join(here, 'plugins', 'extra-tools.mjs')).href)
  fibers.push(await ctx.plugin(extra, { count: 100 }))
  const mcp = await import(pathToFileURL(join(process.env.DSH_PACKAGE_ROOT, 'node_modules', '@deepseek-ai', 'dsh-mcp-client', 'lib', 'index.js')).href)
  const serverPath = join(here, 'plugins', 'mcp-server.mjs')
  async function mountMcp(serverName) {
    const config = mcp.Config({
      transport: 'stdio', serverName, command: process.execPath, args: [serverPath, serverName],
      env: { P6_MCP_TOOL_COUNT: '2' }, cwd: world.workspace,
      toolCallTimeoutMs: 5000, startupTimeoutMs: 5000, closeTimeoutMs: 2000,
      failOnStartupError: false, reconnect: { enabled: false },
    })
    return ctx.plugin({ name: mcp.name, inject: mcp.inject, apply: mcp.apply }, config)
  }
  for (let index = 0; index < 10; index += 1) fibers.push(await mountMcp(`poc${index}`))
  assert.equal(ctx.tools.getAll().filter(tool => /^p6_extra_/.test(tool.name)).length, 100)
  assert.equal(ctx.tools.getAll().filter(tool => /^mcp__poc\d__/.test(tool.name)).length, 20)

  let approval = 'unavailable'
  const approvalCalls = []
  ctx.approval.request = async request => { approvalCalls.push(request.toolName); return approval }
  const { agent } = await createAgent(ctx, world, 'dsh-guard-v040')
  const human = peer()
  const preview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: agent.session.id }, { peer: human })
  assert.equal(preview.status, 200, JSON.stringify(preview.body))
  assert.equal(preview.body.outcome, 'preview', JSON.stringify(preview.body))
  assert.match(preview.body.preview, /p6_extra_000/)
  assert.match(preview.body.preview, /mcp__poc0__echo/)
  assert.match(preview.body.preview, /p6-skill-0/)
  const committed = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
    id: agent.session.id, challenge: preview.body.challenge, action: preview.body.action, scope: 'workspace',
  }, { navigation: true, peer: human })
  assert.equal(committed.status, 200, JSON.stringify(committed.body))
  assert.equal(committed.body.outcome, 'enabled', JSON.stringify(committed.body))

  const visible = toolsOf(ctx, agent)
  assert.equal(visible.filter(name => /^p6_extra_/.test(name)).length, 67, JSON.stringify(visible.filter(name => /^p6_extra_/.test(name))))
  assert.equal(visible.filter(name => /^mcp__poc\d__/.test(name)).length, 19)
  for (const name of ['read', 'bash', 'skill']) assert.ok(visible.includes(name), `${name} should be visible`)
  assert.equal(visible.includes('p6_extra_002'), false, 'deny host plugin tool must not be visible')
  assert.equal(visible.includes('mcp__poc2__echo'), false, 'deny MCP tool must not be visible')
  const skillDescription = String(ctx.tools.get('skill', agent)?.description ?? '')
  assert.match(skillDescription, /p6-skill-0/)
  assert.match(skillDescription, /p6-skill-6 \(requires human approval\)/)
  assert.equal(skillDescription.includes('p6-skill-8'), false, 'deny skill must not be listed')

  // All 100 path rules and the 10-level tree are real, and unlisted paths stay denied.
  for (const [index, file] of deepFiles.entries()) {
    const result = await callTool(ctx, agent, 'read', { file_path: file })
    assert.equal(result.isError, false, JSON.stringify(result.content))
    const text = result.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
    assert.match(text, new RegExp(`EXTREME_READ_${index}`))
  }
  assert.equal((await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })).isError, true, 'unlisted read path must stay denied')
  assert.equal((await callTool(ctx, agent, 'read', { file_path: '.dsh-guard/policy.yaml' })).isError, true, 'protected policy path must stay denied')
  assert.equal((await callTool(ctx, agent, 'bash', { command: 'true' })).isError, false, 'native bash must remain available')

  // Host plugin, MCP and skill allow/ask/deny paths in the same activation.
  assert.equal((await callTool(ctx, agent, 'p6_extra_000', { marker: 'extreme' })).isError, false)
  assert.equal((await callTool(ctx, agent, 'mcp__poc0__echo', { text: 'extreme' })).isError, false)
  assert.equal((await callTool(ctx, agent, 'skill', { name: 'p6-skill-0' })).isError, false)
  approval = 'allowed-once'
  const askExtra = await callTool(ctx, agent, 'p6_extra_001', { marker: 'ask' })
  assert.equal(askExtra.isError, false, JSON.stringify(askExtra.content))
  const askMcp = await callTool(ctx, agent, 'mcp__poc1__echo', { text: 'ask' })
  assert.equal(askMcp.isError, false, JSON.stringify(askMcp.content))
  const askSkill = await callTool(ctx, agent, 'skill', { name: 'p6-skill-6' })
  assert.equal(askSkill.isError, false, JSON.stringify(askSkill.content))
  assert.deepEqual(approvalCalls.slice(-3), ['p6_extra_001', 'mcp__poc1__echo', 'skill'])
  const beforeDeny = approvalCalls.length
  assert.equal((await callTool(ctx, agent, 'p6_extra_002', { marker: 'deny' })).isError, true)
  assert.equal((await callTool(ctx, agent, 'mcp__poc2__echo', { text: 'deny' })).isError, true)
  assert.equal((await callTool(ctx, agent, 'skill', { name: 'p6-skill-8' })).isError, true)
  assert.equal(approvalCalls.length, beforeDeny, 'deny paths must not reach human approval')
  approval = 'rejected'
  assert.equal((await callTool(ctx, agent, 'p6_extra_001', { marker: 'again' })).isError, true, 're-approval must be required')
  assert.ok(approvalCalls.length > beforeDeny)
  console.log('PASS combined P6 acceptance: 10 levels/100 read rules, 100 plugin tools, 10 MCP servers/20 tools, 10 skills, allow/ask/deny and native continuity')
} finally {
  await ctx.fiber.dispose()
}
