// Test-only P6 external-tool/MCP/skill PoC against the pinned DSH host.
// It changes no Guard runtime code: it records what the current public APIs
// expose and what the current Guard preset restriction does with global,
// late-registered and Agent-own tools.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { callTool, createAgent, mountHost, newHome, toolsOf, trust } from '../p5/scoped-root/host.mjs'

assert.equal(process.version, 'v24.22.3', 'run P6 PoC on Node 24.22.3')
const here = dirname(fileURLToPath(import.meta.url))
const world = newHome('p6-poc')
world.guardRoot = JSON.parse(readFileSync('.artifacts/probe/bundle.json', 'utf8')).root

// 10 workspace skills under the public project-dsh root.
mkdirSync(join(world.workspace, '.git'), { recursive: true })
for (let index = 0; index < 10; index += 1) {
  const name = `poc-skill-${index}`
  mkdirSync(join(world.workspace, '.dsh', 'skills', name), { recursive: true })
  writeFileSync(join(world.workspace, '.dsh', 'skills', name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: P6 PoC workspace skill ${index}.\n---\n\nP6_SKILL_BODY_${index}\n`)
}

const hostRequire = createRequire(join(process.env.DSH_PACKAGE_ROOT, 'package.json'))
const { ctx, routes, origin } = await mountHost(world, 'dsh-guard-v040')
const fibers = []
try {
  // Skill registry + provider + loader are global host plugins here. In the
  // standard preset they are preset-owned; this PoC deliberately keeps them
  // host-global so the restriction API can be observed.
  const SkillRegistry = hostRequire('@deepseek-ai/dsh-skill').default ?? hostRequire('@deepseek-ai/dsh-skill')
  fibers.push(await ctx.plugin(SkillRegistry))
  const skillFs = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/dsh-skill-filesystem')).href)
  fibers.push(await ctx.plugin(skillFs, {}))
  const toolSkill = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/dsh-tool-skill')).href)
  fibers.push(await ctx.plugin(toolSkill, {}))
  const skills = await ctx.skills.list({ cwd: world.workspace, signal: AbortSignal.timeout(5000) })
  assert.equal(skills.length, 10, `expected 10 workspace skills, saw ${skills.length}`)
  assert.equal(ctx.tools.getAll().some(tool => tool.name === 'skill'), true, 'global skill loader is registered')
  console.log('PASS 10 workspace skills discovered and a host-global skill loader is registered')

  const extra = await import(pathToFileURL(join(here, 'plugins', 'extra-tools.mjs')).href)
  fibers.push(await ctx.plugin(extra, { count: 100 }))
  assert.equal(ctx.tools.getAll().filter(tool => /^p6_extra_/.test(tool.name)).length, 100)

  const mcp = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/dsh-mcp-client')).href)
  const serverPath = join(here, 'plugins', 'mcp-server.mjs')
  const mountMcp = async (serverName, fail = false) => {
    const input = {
      transport: 'stdio', serverName, command: process.execPath,
      args: fail ? ['-e', 'process.exit(7)'] : [serverPath, serverName],
      env: fail ? {} : { P6_MCP_LOG: join(world.root, `mcp-${serverName}.log`), P6_MCP_TOOL_COUNT: '2' },
      cwd: world.workspace, toolCallTimeoutMs: 5000, startupTimeoutMs: 3000,
      closeTimeoutMs: 2000, failOnStartupError: false, reconnect: { enabled: false },
    }
    const config = mcp.Config(input)
    return ctx.plugin({ name: mcp.name, inject: mcp.inject, apply: mcp.apply }, config)
  }
  for (let index = 0; index < 9; index += 1) fibers.push(await mountMcp(`poc${index}`))
  let failedMount
  try {
    fibers.push(await mountMcp('failed', true))
  } catch (error) {
    failedMount = error
  }
  const served = ctx.tools.getAll().filter(tool => /^mcp__poc\d__/.test(tool.name)).map(tool => tool.name).sort()
  assert.equal(served.length, 18, JSON.stringify(served))
  assert.equal(ctx.tools.getAll().some(tool => /^mcp__failed__/.test(tool.name)), false)
  console.log(JSON.stringify({ mcpStarted: 9, mcpTools: served.length, failedServerThrew: failedMount !== undefined, mcpFailedTools: 0 }))

  const { agent } = await createAgent(ctx, world, 'dsh-guard-v040')
  const before = toolsOf(ctx, agent)
  const categories = {
    native: before.filter(name => ['read', 'write', 'edit', 'grep', 'glob', 'bash'].includes(name)),
    extra: before.filter(name => /^p6_extra_/.test(name)).length,
    mcp: before.filter(name => /^mcp__poc\d__/.test(name)).length,
    skill: before.includes('skill'),
  }
  assert.equal(categories.extra, 100)
  assert.equal(categories.mcp, 18)
  assert.equal(categories.skill, true)
  console.log(JSON.stringify({ beforeTrustTools: before.length, categories }))

  // Before trust, an external tool call must not execute through Guard.
  const preCall = await callTool(ctx, agent, 'p6_extra_000', { marker: 'before' })
  assert.equal(preCall.isError, true, 'Guard must deny an untrusted external call')
  console.log('PASS an untrusted external tool call is denied')

  await trust(ctx, routes, origin, agent.session.id)
  const after = toolsOf(ctx, agent)
  console.log(JSON.stringify({ afterTrustTools: after }))
  assert.equal(after.includes('skill'), false, 'host-global skill loader is hidden by the Guard restriction')
  assert.equal(after.some(name => /^p6_extra_/.test(name)), false, 'all 100 extra tools are hidden after trust')
  assert.equal(after.some(name => /^mcp__poc\d__/.test(name)), false, 'all MCP tools are hidden after trust')
  assert.equal(after.length, 2, `expected only selected native read/bash, saw ${after.length}`)
  assert.equal((await callTool(ctx, agent, 'mcp__poc0__echo', { text: 'after' })).isError, true)
  assert.equal((await ctx.skills.list({ cwd: world.workspace, signal: AbortSignal.timeout(5000) })).length, 10)
  console.log('PASS Guard trust currently hides all opaque tools and keeps the 10-skill catalog intact')

  // Late registration after trust: the newly mounted server's tools must not
  // automatically pass the existing visibility allow-list.
  const late = await mountMcp('late')
  const afterLate = toolsOf(ctx, agent)
  assert.equal(afterLate.some(name => /^mcp__late__/.test(name)), false, 'late MCP tools must not auto-publish')
  console.log('PASS late MCP registration does not auto-publish past the active Guard allow-list')
  await late.dispose()

  // Agent-own tool. The review's M4: restrict() cannot hide a tool registered
  // directly on the Agent context. Record the visibility and call outcome.
  const own = agent.ctx.tools.register({
    name: 'own_probe', description: 'P6 own-tool visibility probe.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }, render: (_a, v) => [{ type: 'text', text: String(v.ok) }] },
    async execute() { return { ok: true } },
  })
  const afterOwn = toolsOf(ctx, agent)
  const ownVisible = afterOwn.includes('own_probe')
  const ownCall = await callTool(ctx, agent, 'own_probe', {})
  console.log(JSON.stringify({ ownToolVisibleAfterRestriction: ownVisible, ownToolCallIsError: ownCall.isError, ownToolCallText: ownCall.content?.[0]?.text }))
  assert.equal(ownVisible, true, 'own tools cannot be hidden by the inherited allow-list; product must handle this explicitly')
  assert.equal(ownCall.isError, true, 'Guard must still deny the own tool call')
  own()
} finally {
  for (const fiber of fibers.reverse()) {
    try { await fiber.dispose() } catch {}
  }
  await ctx.fiber.dispose()
}
console.log('PASS P6 external-tool/MCP/skill PoC completed without Guard runtime changes')
