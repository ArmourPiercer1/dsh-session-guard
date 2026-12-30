// Real-host MCP reconnect/re-pin acceptance: the active activation keeps its
// pinned MCP definitions and denies the same-named tools after reconnect while
// native tools continue; a fresh activation must review and pin the new tools.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { callTool, createAgent, mountHost, newHome, peer, routeRequest, toolsOf } from '../p5/scoped-root/host.mjs'

assert.equal(process.version, 'v24.22.3', 'run P6 reconnect tests on Node 24.22.3')
const world = newHome('p6-reconnect')
world.guardRoot = JSON.parse(readFileSync('.artifacts/probe/bundle.json', 'utf8')).root
const policyFile = join(world.workspace, '.dsh-guard', 'policy.yaml')
writeFileSync(policyFile, `${readFileSync(policyFile, 'utf8')}externalTools:\n  mcp__poc0__echo: allow\n  mcp__poc0__label: allow\n`)
const mcpLog = join(world.root, 'mcp-reconnect.jsonl')
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const events = () => existsSync(mcpLog) ? readFileSync(mcpLog, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
async function waitFor(predicate, timeoutMs = 20_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true
    await wait(100)
  }
  return false
}

const { ctx, routes, origin } = await mountHost(world, 'dsh-guard-v040')
const fibers = []
try {
  const mcp = await import(pathToFileURL(join(process.env.DSH_PACKAGE_ROOT, 'node_modules', '@deepseek-ai', 'dsh-mcp-client', 'lib', 'index.js')).href)
  const serverPath = join(process.cwd(), 'tests', 'p6', 'plugins', 'mcp-server.mjs')
  const config = mcp.Config({
    transport: 'stdio', serverName: 'poc0', command: process.execPath, args: [serverPath, 'poc0'],
    env: { P6_MCP_LOG: mcpLog, P6_MCP_TOOL_COUNT: '2' }, cwd: world.workspace,
    toolCallTimeoutMs: 5000, startupTimeoutMs: 5000, closeTimeoutMs: 2000,
    failOnStartupError: false, reconnect: { enabled: true, initialDelayMs: 100, maxDelayMs: 1000, maxAttempts: 10 },
  })
  fibers.push(await ctx.plugin({ name: mcp.name, inject: mcp.inject, apply: mcp.apply }, config))
  assert.equal(ctx.tools.getAll().filter(tool => /^mcp__poc0__/.test(tool.name)).length, 2)

  const { agent } = await createAgent(ctx, world, 'dsh-guard-v040')
  const human = peer()
  const preview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: agent.session.id }, { peer: human })
  assert.equal(preview.body.outcome, 'preview', JSON.stringify(preview.body))
  const committed = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
    id: agent.session.id, challenge: preview.body.challenge, action: preview.body.action, scope: 'workspace',
  }, { navigation: true, peer: human })
  assert.equal(committed.body.outcome, 'enabled', JSON.stringify(committed.body))
  const beforeTool = ctx.tools.get('mcp__poc0__echo', agent)
  const before = await callTool(ctx, agent, 'mcp__poc0__echo', { text: 'before' })
  assert.equal(before.isError, false, JSON.stringify(before.content))
  assert.match(before.content.filter(block => block.type === 'text').map(block => block.text).join('\n'), /P6_MCP_ECHO:poc0:before/)

  const initial = events().filter(entry => entry.event === 'initialize')
  assert.equal(initial.length, 1, JSON.stringify(initial))
  const firstPid = initial[0].pid
  assert.ok(Number.isInteger(firstPid))
  process.kill(firstPid, 'SIGTERM')
  assert.equal(await waitFor(() => events().filter(entry => entry.event === 'initialize').length >= 2), true, 'MCP server did not reconnect')
  const initialized = events().filter(entry => entry.event === 'initialize')
  const secondPid = initialized[1].pid
  assert.notEqual(secondPid, firstPid, 'reconnect must start a new server process')
  assert.equal(await waitFor(() => ctx.tools.get('mcp__poc0__echo', agent) !== beforeTool, 5000), true, 'reconnected tool definition did not become visible')
  assert.notEqual(ctx.tools.get('mcp__poc0__echo', agent), beforeTool, 'reconnected tool must be a new definition object')

  // Active activation keeps its old pinned definitions: same-named tools refuse,
  // native read and the trusted state continue.
  assert.equal(toolsOf(ctx, agent).includes('mcp__poc0__echo'), true, 'old activation must still see the same-named reconnected tool')
  const after = await callTool(ctx, agent, 'mcp__poc0__echo', { text: 'after' })
  assert.equal(after.isError, true, 'a reconnected definition must not be used by the old activation')
  const afterText = after.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
  assert.match(afterText, /managed tool not enabled/, 'denial must come from Guard definition identity, not an unknown-tool/transport failure')
  assert.equal(events().some(entry => entry.event === 'call' && entry.label === 'poc0' && entry.name === 'echo' && entry.args?.text === 'after'), false, 'denied old activation call must not reach the reconnected server')
  assert.equal((await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })).isError, false, 'native read must continue after reconnect')
  const status = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: agent.session.id }, { peer: peer() })
  assert.equal(status.body.state, 'trusted', JSON.stringify(status.body))

  // A new activation must review and pin the new MCP definition.
  const second = (await createAgent(ctx, world, 'dsh-guard-v040')).agent
  const secondStatus = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: second.session.id }, { peer: peer() })
  assert.equal(secondStatus.body.state, 'needs-review', JSON.stringify(secondStatus.body))
  const secondHuman = peer()
  const secondPreview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: second.session.id }, { peer: secondHuman })
  assert.equal(secondPreview.body.outcome, 'preview', JSON.stringify(secondPreview.body))
  assert.match(secondPreview.body.preview, /mcp__poc0__echo：允许/)
  assert.equal(secondPreview.body.preview.includes('mcp__poc0__echo：允许（当前不可用）'), false, 'reconnected tool must be shown as currently available in the new activation preview')
  const secondCommit = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
    id: second.session.id, challenge: secondPreview.body.challenge, action: secondPreview.body.action, scope: 'workspace',
  }, { navigation: true, peer: secondHuman })
  assert.equal(secondCommit.body.outcome, 'enabled', JSON.stringify(secondCommit.body))
  const next = await callTool(ctx, second, 'mcp__poc0__echo', { text: 'next' })
  assert.equal(next.isError, false, JSON.stringify(next.content))
  assert.match(next.content.filter(block => block.type === 'text').map(block => block.text).join('\n'), /P6_MCP_ECHO:poc0:next/)
  assert.equal(events().some(entry => entry.event === 'call' && entry.label === 'poc0' && entry.name === 'echo' && entry.args?.text === 'next'), true, 'new activation call must reach the reconnected server')
  assert.equal(toolsOf(ctx, second).filter(name => /^mcp__poc0__/.test(name)).length, 2)
  console.log('PASS MCP reconnect: new definition refused by old activation, native continues, new activation re-pins')
} finally {
  for (const fiber of fibers.reverse()) { try { await fiber.dispose() } catch {} }
  await ctx.fiber.dispose()
}
