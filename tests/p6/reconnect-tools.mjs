// Real-host MCP reconnect with a changed tool catalog: one definition changes,
// one tool is removed, and one new tool appears. The old activation keeps its
// pinned definitions and cannot use any new definition/name; a fresh
// activation must review the current catalog before the new tools publish.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { callTool, createAgent, mountHost, newHome, peer, routeRequest, toolsOf } from '../p5/scoped-root/host.mjs'

assert.equal(process.version, 'v24.22.3', 'run P6 reconnect tool-catalog tests on Node 24.22.3')
const world = newHome('p6-reconnect-tools')
world.guardRoot = JSON.parse(readFileSync('.artifacts/probe/bundle.json', 'utf8')).root
const policyFile = join(world.workspace, '.dsh-guard', 'policy.yaml')
writeFileSync(policyFile, `${readFileSync(policyFile, 'utf8')}externalTools:\n  mcp__poc0__echo: allow\n  mcp__poc0__label: allow\n  mcp__poc0__fresh: allow\n`)
const mcpLog = join(world.root, 'mcp-tools.jsonl')
const controlFile = join(world.root, 'mcp-control.json')
writeFileSync(controlFile, JSON.stringify({ variant: 'default' }))
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const events = () => existsSync(mcpLog) ? readFileSync(mcpLog, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
const textOf = result => result.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
const digestOf = (preview, name) => preview.match(new RegExp(`- ${name}：允许；定义摘要：([0-9a-f]{16})`))?.[1]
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
    env: { P6_MCP_LOG: mcpLog, P6_MCP_CONTROL: controlFile }, cwd: world.workspace,
    toolCallTimeoutMs: 5000, startupTimeoutMs: 5000, closeTimeoutMs: 2000,
    failOnStartupError: false, reconnect: { enabled: true, initialDelayMs: 100, maxDelayMs: 1000, maxAttempts: 10 },
  })
  fibers.push(await ctx.plugin({ name: mcp.name, inject: mcp.inject, apply: mcp.apply }, config))
  assert.equal(ctx.tools.getAll().filter(tool => /^mcp__poc0__/.test(tool.name)).length, 2)

  const { agent } = await createAgent(ctx, world, 'dsh-guard-v040')
  const human = peer()
  const preview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: agent.session.id }, { peer: human })
  assert.equal(preview.body.outcome, 'preview', JSON.stringify(preview.body))
  assert.match(preview.body.preview, /mcp__poc0__echo：允许；定义摘要：[0-9a-f]{16}/)
  assert.match(preview.body.preview, /mcp__poc0__label：允许；定义摘要：[0-9a-f]{16}/)
  assert.match(preview.body.preview, /mcp__poc0__fresh：允许（当前不可用）/)
  const initialEchoDigest = digestOf(preview.body.preview, 'mcp__poc0__echo')
  assert.ok(initialEchoDigest)
  const committed = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
    id: agent.session.id, challenge: preview.body.challenge, action: preview.body.action, scope: 'workspace',
  }, { navigation: true, peer: human })
  assert.equal(committed.body.outcome, 'enabled', JSON.stringify(committed.body))

  const beforeEcho = ctx.tools.get('mcp__poc0__echo', agent)
  assert.ok(beforeEcho)
  assert.ok(ctx.tools.get('mcp__poc0__label', agent))
  assert.equal(ctx.tools.get('mcp__poc0__fresh', agent), undefined, 'initially unavailable tool must not be pinned')
  assert.equal(toolsOf(ctx, agent).includes('mcp__poc0__fresh'), false)
  const before = await callTool(ctx, agent, 'mcp__poc0__echo', { text: 'before' })
  assert.equal(before.isError, false, JSON.stringify(before.content))
  assert.match(textOf(before), /P6_MCP_ECHO:poc0:before/)
  const beforeLabel = await callTool(ctx, agent, 'mcp__poc0__label', {})
  assert.equal(beforeLabel.isError, false, JSON.stringify(beforeLabel.content))
  assert.match(textOf(beforeLabel), /P6_MCP_LABEL:poc0/)

  const initial = events().filter(entry => entry.event === 'initialize')
  assert.equal(initial.length, 1, JSON.stringify(initial))
  const firstPid = initial[0].pid
  const initialList = events().filter(entry => entry.event === 'list')
  assert.equal(initialList.length, 1)
  assert.deepEqual(initialList[0].names, ['echo', 'label'])

  // The next server process exposes a changed echo definition, removes label,
  // and adds fresh. The old process is killed to force a real reconnect.
  writeFileSync(controlFile, JSON.stringify({ variant: 'tools-b' }))
  process.kill(firstPid, 'SIGTERM')
  assert.equal(await waitFor(() => events().filter(entry => entry.event === 'initialize').length >= 2), true, 'MCP server did not reconnect')
  const secondPid = events().filter(entry => entry.event === 'initialize')[1].pid
  assert.notEqual(secondPid, firstPid, 'reconnect must start a new server process')
  assert.equal(await waitFor(() => {
    const current = ctx.tools.get('mcp__poc0__echo', agent)
    return current !== undefined && current !== beforeEcho &&
      ctx.tools.getAll().some(tool => tool.name === 'mcp__poc0__fresh') &&
      !ctx.tools.getAll().some(tool => tool.name === 'mcp__poc0__label')
  }, 5000), true, 'reconnected catalog did not replace the registered tool generation')
  const afterEcho = ctx.tools.get('mcp__poc0__echo', agent)
  assert.notEqual(afterEcho, beforeEcho, 'changed echo must be a new definition object')
  assert.match(afterEcho.description, /after reconnect/)
  assert.equal(ctx.tools.getAll().some(tool => tool.name === 'mcp__poc0__fresh'), true, 'new tool must be registered globally after reconnect')
  assert.equal(ctx.tools.get('mcp__poc0__fresh', agent), undefined, 'new tool must not become visible to the old activation')
  assert.equal(ctx.tools.getAll().some(tool => tool.name === 'mcp__poc0__label'), false, 'removed tool must be unregistered after reconnect')
  const lists = events().filter(entry => entry.event === 'list')
  assert.ok(lists.some(entry => JSON.stringify(entry.names) === JSON.stringify(['echo', 'fresh'])), JSON.stringify(lists))

  // Old activation: same-named changed definition is refused by Guard's
  // definition identity; the new name stays outside its visible/pinned set.
  assert.equal(toolsOf(ctx, agent).includes('mcp__poc0__fresh'), false, 'new tool name must not become visible to the old activation')
  const oldEcho = await callTool(ctx, agent, 'mcp__poc0__echo', { text: 'old-echo' })
  assert.equal(oldEcho.isError, true, 'old activation must not use the changed echo definition')
  assert.match(textOf(oldEcho), /managed tool not enabled/, `expected Guard definition-identity denial, got: ${textOf(oldEcho)}`)
  const oldFresh = await callTool(ctx, agent, 'mcp__poc0__fresh', { text: 'old-fresh' })
  assert.equal(oldFresh.isError, true, 'old activation must not use the new tool name')
  assert.match(textOf(oldFresh), /unknown tool "mcp__poc0__fresh"/, `expected unavailable-tool denial, got: ${textOf(oldFresh)}`)
  assert.equal(toolsOf(ctx, agent).includes('mcp__poc0__label'), false, 'removed tool name must not remain visible to the old activation')
  const oldLabel = await callTool(ctx, agent, 'mcp__poc0__label', {})
  assert.equal(oldLabel.isError, true, 'old activation must not use the removed tool name')
  assert.match(textOf(oldLabel), /managed tool not enabled/, `expected Guard unavailable-tool denial, got: ${textOf(oldLabel)}`)
  for (const marker of ['old-echo', 'old-fresh']) {
    assert.equal(events().some(entry => entry.event === 'call' && entry.args?.text === marker), false,
      `denied old activation call ${marker} must not reach the reconnected server`)
  }
  assert.equal(events().filter(entry => entry.event === 'call' && entry.name === 'label').length, 1, 'removed label must only have the initial verification call')
  const native = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
  assert.equal(native.isError, false, JSON.stringify(native.content))
  const status = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: agent.session.id }, { peer: peer() })
  assert.equal(status.body.state, 'trusted', JSON.stringify(status.body))

  // A fresh activation sees the current catalog only in a review challenge.
  const second = (await createAgent(ctx, world, 'dsh-guard-v040')).agent
  const secondStatus = await routeRequest(routes, origin, '/dsh-session-guard/status', { id: second.session.id }, { peer: peer() })
  assert.equal(secondStatus.body.state, 'needs-review', JSON.stringify(secondStatus.body))
  const secondHuman = peer()
  const secondPreview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: second.session.id }, { peer: secondHuman })
  assert.equal(secondPreview.body.outcome, 'preview', JSON.stringify(secondPreview.body))
  assert.match(secondPreview.body.preview, /mcp__poc0__echo：允许；定义摘要：[0-9a-f]{16}/)
  assert.match(secondPreview.body.preview, /mcp__poc0__label：允许（当前不可用）/)
  assert.match(secondPreview.body.preview, /mcp__poc0__fresh：允许；定义摘要：[0-9a-f]{16}/)
  assert.equal(secondPreview.body.preview.includes('mcp__poc0__fresh：允许（当前不可用）'), false, 'new tool must be shown as currently available')
  const secondEchoDigest = digestOf(secondPreview.body.preview, 'mcp__poc0__echo')
  assert.ok(secondEchoDigest)
  assert.notEqual(secondEchoDigest, initialEchoDigest, 'new activation preview must show the changed definition digest')
  const preReviewEcho = await callTool(ctx, second, 'mcp__poc0__echo', { text: 'before-review-echo' })
  assert.equal(preReviewEcho.isError, true, 'new activation must not call on the new definition before human review')
  assert.match(textOf(preReviewEcho), /managed read requires a live binding/, `expected Guard untrusted denial, got: ${textOf(preReviewEcho)}`)
  const preReviewFresh = await callTool(ctx, second, 'mcp__poc0__fresh', { text: 'before-review-fresh' })
  assert.equal(preReviewFresh.isError, true, 'new activation must not call the new name before human review')
  assert.match(textOf(preReviewFresh), /managed read requires a live binding/, `expected Guard untrusted denial, got: ${textOf(preReviewFresh)}`)
  for (const marker of ['before-review-echo', 'before-review-fresh']) {
    assert.equal(events().some(entry => entry.event === 'call' && entry.args?.text === marker), false,
      `pre-review call ${marker} must not reach the server`)
  }
  const secondCommit = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
    id: second.session.id, challenge: secondPreview.body.challenge, action: secondPreview.body.action, scope: 'workspace',
  }, { navigation: true, peer: secondHuman })
  assert.equal(secondCommit.body.outcome, 'enabled', JSON.stringify(secondCommit.body))

  const nextEcho = await callTool(ctx, second, 'mcp__poc0__echo', { text: 'next-echo' })
  assert.equal(nextEcho.isError, false, JSON.stringify(nextEcho.content))
  assert.match(textOf(nextEcho), /P6_MCP_ECHO:poc0:next-echo/)
  const nextFresh = await callTool(ctx, second, 'mcp__poc0__fresh', { text: 'next-fresh' })
  assert.equal(nextFresh.isError, false, JSON.stringify(nextFresh.content))
  assert.match(textOf(nextFresh), /P6_MCP_FRESH:poc0:next-fresh/)
  const nextLabel = await callTool(ctx, second, 'mcp__poc0__label', {})
  assert.equal(nextLabel.isError, true, 'removed label must stay unavailable after review')
  assert.equal(events().some(entry => entry.event === 'call' && entry.name === 'echo' && entry.args?.text === 'next-echo'), true,
    'new activation echo call must reach the reconnected server')
  assert.equal(events().some(entry => entry.event === 'call' && entry.name === 'fresh' && entry.args?.text === 'next-fresh'), true,
    'new activation fresh call must reach the reconnected server')
  assert.equal(events().filter(entry => entry.event === 'call' && entry.name === 'label').length, 1, 'removed label must only have the initial verification call')
  const visible = toolsOf(ctx, second).filter(name => /^mcp__poc0__/.test(name))
  assert.deepEqual(visible, ['mcp__poc0__echo', 'mcp__poc0__fresh'])
  console.log('PASS MCP reconnect tool-list change: old activation denied changed/new/removed tools, native/status continue, new activation reviews and pins the changed catalog')
} finally {
  for (const fiber of fibers.reverse()) { try { await fiber.dispose() } catch {} }
  await ctx.fiber.dispose()
}
