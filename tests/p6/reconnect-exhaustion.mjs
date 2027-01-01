// Real-host MCP reconnect exhaustion: after bounded failed restarts the host
// unregisters the server tools, does not publish a new definition, and Guard
// keeps the old activation limited to its native tools without any expansion.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { callTool, createAgent, mountHost, newHome, peer, routeRequest, toolsOf } from '../p5/scoped-root/host.mjs'

assert.equal(process.version, 'v24.22.3', 'run P6 reconnect exhaustion tests on Node 24.22.3')
const world = newHome('p6-reconnect-exhaustion')
world.guardRoot = JSON.parse(readFileSync('.artifacts/probe/bundle.json', 'utf8')).root
const policyFile = join(world.workspace, '.dsh-guard', 'policy.yaml')
writeFileSync(policyFile, `${readFileSync(policyFile, 'utf8')}externalTools:\n  mcp__poc0__echo: allow\n  mcp__poc0__label: allow\n`)
const mcpLog = join(world.root, 'mcp-exhaustion.jsonl')
const controlFile = join(world.root, 'mcp-control.json')
writeFileSync(controlFile, JSON.stringify({ variant: 'default' }))
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const events = () => existsSync(mcpLog) ? readFileSync(mcpLog, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
const starts = () => events().filter(entry => entry.event === 'start')
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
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
const observedPids = new Set()
try {
  const mcp = await import(pathToFileURL(join(process.env.DSH_PACKAGE_ROOT, 'node_modules', '@deepseek-ai', 'dsh-mcp-client', 'lib', 'index.js')).href)
  const serverPath = join(process.cwd(), 'tests', 'p6', 'plugins', 'mcp-server.mjs')
  const maxAttempts = 2
  const config = mcp.Config({
    transport: 'stdio', serverName: 'poc0', command: process.execPath, args: [serverPath, 'poc0'],
    env: { P6_MCP_LOG: mcpLog, P6_MCP_CONTROL: controlFile, P6_MCP_TOOL_COUNT: '2' }, cwd: world.workspace,
    toolCallTimeoutMs: 5000, startupTimeoutMs: 5000, closeTimeoutMs: 2000,
    failOnStartupError: false, reconnect: { enabled: true, initialDelayMs: 100, maxDelayMs: 200, maxAttempts },
  })
  fibers.push(await ctx.plugin({ name: mcp.name, inject: mcp.inject, apply: mcp.apply }, config))
  assert.equal(ctx.tools.getAll().filter(tool => /^mcp__poc0__/.test(tool.name)).length, 2)

  const { agent } = await createAgent(ctx, world, 'dsh-guard-v040')
  const human = peer()
  const preview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: agent.session.id }, { peer: human })
  assert.equal(preview.body.outcome, 'preview', JSON.stringify(preview.body))
  assert.match(preview.body.preview, /mcp__poc0__echo：允许/)
  assert.match(preview.body.preview, /mcp__poc0__label：允许/)
  const committed = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
    id: agent.session.id, challenge: preview.body.challenge, action: preview.body.action, scope: 'workspace',
  }, { navigation: true, peer: human })
  assert.equal(committed.body.outcome, 'enabled', JSON.stringify(committed.body))
  const beforeTool = ctx.tools.get('mcp__poc0__echo', agent)
  assert.ok(beforeTool, 'initial MCP tool definition must be pinned')
  const first = await callTool(ctx, agent, 'mcp__poc0__echo', { text: 'before' })
  assert.equal(first.isError, false, JSON.stringify(first.content))
  assert.match(first.content.filter(block => block.type === 'text').map(block => block.text).join('\n'), /P6_MCP_ECHO:poc0:before/)

  const initial = events().filter(entry => entry.event === 'initialize')
  assert.equal(initial.length, 1, JSON.stringify(initial))
  const firstPid = initial[0].pid
  const startsBeforeKill = starts()
  assert.equal(startsBeforeKill.every(entry => entry.fail === false), true, JSON.stringify(startsBeforeKill))
  for (const entry of startsBeforeKill) observedPids.add(entry.pid)

  // Every later server start fails before initialize; the outage is permanent.
  writeFileSync(controlFile, JSON.stringify({ fail: true }))
  process.kill(firstPid, 'SIGTERM')
  assert.equal(await waitFor(() => ctx.tools.getAll().filter(tool => /^mcp__poc0__/.test(tool.name)).length === 0, 15_000), true,
    'MCP tools were not unregistered after reconnect exhaustion')
  assert.equal(await waitFor(() => starts().filter(entry => entry.fail === true).length >= maxAttempts, 10_000), true,
    `expected bounded reconnect attempts, saw ${JSON.stringify(starts())}`)
  await wait(1000)
  const exhaustedStarts = starts()
  for (const entry of exhaustedStarts) observedPids.add(entry.pid)

  // Under the pinned host each failed connection attempt launches two probe
  // processes (modern version probe then legacy connection), so maxAttempts=2
  // gives four failed starts and no further launches. No retry storm, no
  // successful generation, and no leftover server process.
  assert.equal(exhaustedStarts.filter(entry => entry.fail === true).length, 2 * maxAttempts,
    `reconnect attempts must stop after maxAttempts=${maxAttempts}: ${JSON.stringify(exhaustedStarts)}`)
  assert.equal(exhaustedStarts.length, startsBeforeKill.length + 2 * maxAttempts,
    `unexpected extra server launches: ${JSON.stringify(exhaustedStarts)}`)
  await wait(1000)
  assert.equal(starts().length, exhaustedStarts.length, 'no further reconnect attempt may start after exhaustion')
  assert.equal(events().filter(entry => entry.event === 'initialize').length, 1, 'exhaustion must not publish a new initialized generation')
  assert.equal(events().filter(entry => entry.event === 'list').length, 1, 'exhaustion must not resync a new tool list')
  assert.equal(await waitFor(() => [...observedPids].every(pid => !alive(pid)), 5000), true,
    `MCP server processes remained alive: ${[...observedPids].filter(alive).join(',')}`)

  // Old activation: tools are gone, the pinned definition is not replaced, and
  // a direct call is refused by Guard without reaching a server process.
  assert.equal(ctx.tools.get('mcp__poc0__echo', agent), undefined, 'exhausted server tools must be unregistered')
  assert.equal(ctx.tools.get('mcp__poc0__label', agent), undefined)
  assert.equal(toolsOf(ctx, agent).some(name => /^mcp__poc0__/.test(name)), false, 'old activation must not see exhausted MCP tools')
  const gone = await callTool(ctx, agent, 'mcp__poc0__echo', { text: 'after-exhaustion' })
  assert.equal(gone.isError, true, 'old activation call must fail after tools are unregistered')
  const goneText = gone.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
  assert.match(goneText, /managed tool not enabled/, `expected Guard's unavailable-tool denial, got: ${goneText}`)
  assert.equal(events().some(entry => entry.event === 'call' && entry.name === 'echo' && entry.args?.text === 'after-exhaustion'), false,
    'denied old activation call must not reach any server process')

  // Native tools and the trusted status continue; Guard does not silently
  // widen the old activation or pretend the failed server is still available.
  const native = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
  assert.equal(native.isError, false, JSON.stringify(native.content))
  const status = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: agent.session.id }, { peer: peer() })
  assert.equal(status.body.state, 'trusted', JSON.stringify(status.body))

  // A fresh activation still requires a human review and its preview marks
  // both configured tools as currently unavailable.
  const second = (await createAgent(ctx, world, 'dsh-guard-v040')).agent
  const secondStatus = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: second.session.id }, { peer: peer() })
  assert.equal(secondStatus.body.state, 'needs-review', JSON.stringify(secondStatus.body))
  const secondPreview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: second.session.id }, { peer: peer() })
  assert.equal(secondPreview.body.outcome, 'preview', JSON.stringify(secondPreview.body))
  assert.match(secondPreview.body.preview, /mcp__poc0__echo：允许（当前不可用）/)
  assert.match(secondPreview.body.preview, /mcp__poc0__label：允许（当前不可用）/)
  assert.equal(toolsOf(ctx, second).some(name => /^mcp__poc0__/.test(name)), false, 'exhausted tools must not be published to a new activation')
  console.log('PASS MCP reconnect exhaustion: bounded failed restarts, tools unregistered, no residual process or new definition, native/status continue, fresh activation still needs review')
} finally {
  for (const fiber of fibers.reverse()) { try { await fiber.dispose() } catch {} }
  await ctx.fiber.dispose()
  for (const pid of observedPids) { try { if (alive(pid)) process.kill(pid, 'SIGKILL') } catch {} }
}
