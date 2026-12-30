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
mcpModes['mcp__late__echo'] = 'allow'
mcpModes['mcp__late__label'] = 'allow'
mcpModes['mcp__failed__echo'] = 'allow'
mcpModes['mcp__failed__label'] = 'allow'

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
  const mcpLog = join(world.root, 'mcp-combined.log')
  async function mountMcp(serverName, fail = false) {
    const config = mcp.Config({
      transport: 'stdio', serverName, command: process.execPath,
      args: fail ? ['-e', 'process.exit(7)'] : [serverPath, serverName],
      env: fail ? {} : { P6_MCP_LOG: mcpLog, P6_MCP_TOOL_COUNT: '2' }, cwd: world.workspace,
      toolCallTimeoutMs: 5000, startupTimeoutMs: 5000, closeTimeoutMs: 2000,
      failOnStartupError: false, reconnect: { enabled: false },
    })
    return ctx.plugin({ name: mcp.name, inject: mcp.inject, apply: mcp.apply }, config)
  }
  for (let index = 0; index < 10; index += 1) fibers.push(await mountMcp(`poc${index}`))
  fibers.push(await mountMcp('failed', true))
  assert.equal(ctx.tools.getAll().filter(tool => /^p6_extra_/.test(tool.name)).length, 100)
  assert.equal(ctx.tools.getAll().filter(tool => /^mcp__poc\d__/.test(tool.name)).length, 20)
  assert.equal(ctx.tools.getAll().some(tool => /^mcp__failed__/.test(tool.name)), false)

  let approval = 'unavailable'
  const approvalCalls = []
  ctx.approval.request = async request => { approvalCalls.push(request.toolName); return approval }
  const { agent } = await createAgent(ctx, world, 'dsh-guard-v040')
  const human = peer()
  const preview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: agent.session.id }, { peer: human })
  assert.equal(preview.status, 200, JSON.stringify(preview.body))
  assert.equal(preview.body.outcome, 'preview', JSON.stringify(preview.body))
  for (const file of deepFiles) assert.ok(preview.body.preview.includes(file), `preview missing read rule ${file}`)
  for (const name of Object.keys(external)) assert.ok(preview.body.preview.includes(name), `preview missing external entry ${name}`)
  assert.match(preview.body.preview, /mcp__failed__echo：允许（当前不可用）/)
  assert.match(preview.body.preview, /mcp__late__echo：允许（当前不可用）/)
  for (const name of Object.keys(skillModes)) assert.ok(preview.body.preview.includes(name), `preview missing skill entry ${name}`)
  const committed = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
    id: agent.session.id, challenge: preview.body.challenge, action: preview.body.action, scope: 'workspace',
  }, { navigation: true, peer: human })
  assert.equal(committed.status, 200, JSON.stringify(committed.body))
  assert.equal(committed.body.outcome, 'enabled', JSON.stringify(committed.body))

  const visible = toolsOf(ctx, agent)
  const expectedVisible = [
    'read', 'bash', 'skill',
    ...Object.entries(extraModes).filter(([, mode]) => mode !== 'deny').map(([name]) => name),
    ...Object.entries(mcpModes).filter(([name, mode]) => mode !== 'deny' && !name.startsWith('mcp__late__') && !name.startsWith('mcp__failed__')).map(([name]) => name),
  ].sort()
  assert.deepEqual([...visible].sort(), expectedVisible, 'visible set must match exactly the allow/ask external tools plus native/skill tools')
  assert.equal(visible.includes('p6_extra_002'), false, 'deny host plugin tool must not be visible')
  assert.equal(visible.includes('mcp__poc2__echo'), false, 'deny MCP tool must not be visible')
  assert.equal(visible.includes('mcp__failed__echo'), false, 'failed MCP tool must not be visible')
  assert.equal(visible.includes('mcp__late__echo'), false, 'late MCP tool must not be visible to the first activation')
  const skillDescription = String(ctx.tools.get('skill', agent)?.description ?? '')
  assert.match(skillDescription, /p6-skill-0/)
  assert.match(skillDescription, /p6-skill-6 \(requires human approval\)/)
  assert.equal(skillDescription.includes('p6-skill-8'), false, 'deny skill must not be listed')
  assert.equal(skillDescription.includes('Extreme workspace skill 6.'), false, 'ask skill description must not leak before approval')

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
  const bashAllowed = await callTool(ctx, agent, 'bash', { command: 'read -r line < allowed/data.txt; printf \'%s\' "$line"' })
  assert.equal(bashAllowed.isError, false, JSON.stringify(bashAllowed.content))
  assert.match(bashAllowed.content.filter(block => block.type === 'text').map(block => block.text).join('\n'), /POC_ALLOWED_LINE/)
  const bashDeep = await callTool(ctx, agent, 'bash', { command: `read -r line < ${deepFiles[0]}; printf '%s' "$line"` })
  const bashDeepText = bashDeep.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
  assert.equal(bashDeepText.includes('EXTREME_READ_0'), false, 'bash read rules must not inherit the 100 read-tool file rules')

  // Host plugin, MCP and skill allow/ask/deny paths in the same activation.
  assert.equal((await callTool(ctx, agent, 'mcp__failed__echo', { text: 'down' })).isError, true, 'failed MCP tool must remain unavailable')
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
  assert.equal((await callTool(ctx, agent, 'read', { file_path: deepFiles[0] })).isError, false, 'native read must continue after ask/deny')
  const afterBash = await callTool(ctx, agent, 'bash', { command: 'read -r line < allowed/data.txt; printf \'%s\' "$line"' })
  assert.equal(afterBash.isError, false, 'native bash must continue after ask/deny')
  assert.match(afterBash.content.filter(block => block.type === 'text').map(block => block.text).join('\n'), /POC_ALLOWED_LINE/)

  const guardLog = readFileSync(mcpLog, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(guardLog.some(entry => entry.label === 'poc2' && entry.name === 'echo' && entry.event === 'call'), false, 'denied MCP tool must not execute')

  // A late MCP server is not visible to the active activation; a new Agent must
  // review the same external+skills policy, then can call the late tool.
  fibers.push(await mountMcp('late'))
  assert.equal(toolsOf(ctx, agent).some(name => /^mcp__late__/.test(name)), false, 'late MCP tools must not auto-publish')
  const second = (await createAgent(ctx, world, 'dsh-guard-v040')).agent
  const secondStatus = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: second.session.id }, { peer: peer() })
  assert.equal(secondStatus.body.state, 'needs-review', JSON.stringify(secondStatus.body))
  const secondHuman = peer()
  const secondPreview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: second.session.id }, { peer: secondHuman })
  assert.equal(secondPreview.body.outcome, 'preview', JSON.stringify(secondPreview.body))
  assert.match(secondPreview.body.preview, /mcp__late__echo/)
  const secondCommit = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
    id: second.session.id, challenge: secondPreview.body.challenge, action: secondPreview.body.action, scope: 'workspace',
  }, { navigation: true, peer: secondHuman })
  assert.equal(secondCommit.body.outcome, 'enabled', JSON.stringify(secondCommit.body))
  assert.equal(toolsOf(ctx, second).filter(name => /^mcp__late__/.test(name)).length, 2)
  assert.equal(toolsOf(ctx, second).includes('skill'), true)
  assert.equal((await callTool(ctx, second, 'mcp__late__echo', { text: 'late' })).isError, false)
  assert.equal((await callTool(ctx, second, 'skill', { name: 'p6-skill-0' })).isError, false)
  console.log('PASS combined P6 acceptance: 10 levels/100 read rules, 100 plugin tools, 10 MCP servers/20 tools, 10 skills, allow/ask/deny and native continuity')
} finally {
  for (const fiber of fibers.reverse()) { try { await fiber.dispose() } catch {} }
  await ctx.fiber.dispose()
}
