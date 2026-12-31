// Fixture adapted from tests/p5/poc/host.mjs at 334dfcd. No provider injection.
// Resolve package exports against a read-only DSH source build.
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const packageRoot = process.env.DSH_PACKAGE_ROOT
const cli = createRequire(packageRoot === undefined
  ? join(process.env.DSH_SOURCE, 'apps/cli/package.json')
  : join(packageRoot, 'package.json'))
const base = packageRoot === undefined
  ? createRequire(join(process.env.DSH_SOURCE, 'packages/bundle/base/package.json'))
  : cli
function owner(name) {
  try { cli.resolve(name); return cli } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
    return base
  }
}
const load = Object.assign(name => owner(name)(name), { resolve: name => owner(name).resolve(name) })

export function newHome(label) {
  const root = mkdtempSync(join(process.env.DSH_HOME, label + '-'))
  const home = join(root, 'home')
  const workspace = join(root, 'workspace')
  const fakeHome = join(root, 'fake-home')
  const sessions = join(root, 'sessions')
  const storage = join(root, 'storage')
  for (const dir of [home, workspace, fakeHome, sessions, storage, join(root, 'tmp')]) mkdirSync(dir, { recursive: true })
  chmodSync(home, 0o700)
  mkdirSync(join(workspace, 'allowed'), { recursive: true })
  mkdirSync(join(workspace, 'build'), { recursive: true })
  writeFileSync(join(workspace, 'allowed', 'data.txt'), 'POC_ALLOWED_LINE\n')
  mkdirSync(join(workspace, '.dsh-guard'), { recursive: true })
  writeFileSync(join(workspace, '.dsh-guard', 'policy.yaml'), `version: 1
sandboxBackend: landlock
tools:
  read:
    read:
      allow: [allowed]
  bash:
    read:
      allow: [allowed]
    write:
      allow: [build]
    execute: allow
`)
  return { root, home, workspace, fakeHome, sessions, storage }
}

function isolatedEnv(world) {
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: world.fakeHome,
    DSH_HOME: world.home,
    DSH_AGENTS_HOME: join(world.root, 'agents'),
    TMPDIR: join(world.root, 'tmp'),
    DSH_TELEMETRY_DISABLED: '1',
    LANG: 'C.UTF-8',
    TZ: 'UTC',
  }
}

export async function mountHost(world, preset, options = {}) {
  const old = { ...process.env }
  Object.assign(process.env, isolatedEnv(world))
  const ctx = new (load('@deepseek-ai/cordis').Context)()
  ctx.baseUrl = new URL('./', import.meta.url).href
  const routes = new Map()
  try {
    await ctx.plugin(load('@deepseek-ai/cordis-plugin-loader').default)
    const presetRequire = createRequire(load.resolve('@deepseek-ai/dsh-agent-preset'))
    const registryRequire = createRequire(presetRequire.resolve('@deepseek-ai/dsh-agent-preset-registry'))
    ctx.loader.builtins.group = registryRequire('@deepseek-ai/cordis-plugin-group').default
    ctx.loader.builtins.askUser = load('@deepseek-ai/dsh-tool-ask-user')
    ctx.loader.builtins.read = load('@deepseek-ai/dsh-tool-fs')
    ctx.loader.builtins.fsSearch = load('@deepseek-ai/dsh-tool-fs-search')
    ctx.loader.builtins.bashPersistent = load('@deepseek-ai/dsh-tool-bash-persistent')
    ctx.loader.builtins.webTools = load('@deepseek-ai/dsh-tool-web')
    const terminal = load('@deepseek-ai/dsh-terminal')
    ctx.loader.builtins.terminal = terminal.default
    await ctx.plugin(terminal.default)
    await ctx.plugin(load('@deepseek-ai/dsh-session-persistence-jsonl'), { root: world.sessions })
    const kit = load('@deepseek-ai/dsh-agent-loop-testkit')
    await kit.mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
    // Guard's Web profile needs these services. The stubs persist no sessions,
    // approve nothing, and execute no Web requests.
    const origin = 'http://poc.local'
    ctx.provide('webServer', {
      getOrigin: () => origin,
      register(route) { routes.set(route.path, route); return () => routes.delete(route.path) },
    })
    ctx.provide('deviceHub', { lookup: peer => peer, hasPresence: () => true })
    ctx.provide('web', {
      search: async () => { throw new Error('POC web search unavailable') },
      fetch: async () => { throw new Error('POC web fetch unavailable') },
      searchReady: async () => true,
      fetchReady: async () => true,
    })
    ctx.provide('approval', { request: async () => 'unavailable', overrideOf: () => undefined })
    ctx.provide('subagents', { startActivation: async () => { throw new Error('POC subagents unavailable') } })
    await kit.mountAgentLoopTestHarness(ctx)
    if (options.toolExecHost) {
      const execHost = load('@deepseek-ai/dsh-exec-host')
      await ctx.plugin(execHost.default ?? execHost)
      await ctx.plugin(load('@deepseek-ai/dsh-tool-exec-host'), { style: 'switch', allowHostSwitch: false })
    }
    if (options.skills) { await ctx.plugin(load('@deepseek-ai/dsh-skill').default ?? load('@deepseek-ai/dsh-skill')); if (ctx.get('skills') === undefined) throw new Error('skill registry missing after mount') }
    await ctx.plugin(presetRequire('@deepseek-ai/dsh-agent-preset-registry').default, { default: preset })
    const workspace = createRequire(load.resolve('@deepseek-ai/dsh-agent'))('@deepseek-ai/dsh-workspace')
    await ctx.plugin(load('@deepseek-ai/dsh-storage').default)
    await ctx.plugin(load('@deepseek-ai/dsh-storage-json'), { root: join(world.storage, 'json') })
    await ctx.plugin(load('@deepseek-ai/dsh-storage-domain').default ?? load('@deepseek-ai/dsh-storage-domain'), { backend: 'json' })
    await ctx.plugin(workspace.default ?? workspace)
    const guard = await import(pathToFileURL(join(world.guardRoot, 'dist', 'index.mjs')).href)
    const plugin = await ctx.plugin(guard, {})
    await ctx.workspaceRegistry.create(world.workspace)
    return { ctx, routes, origin, plugin }
  } catch (error) {
    try { await ctx.fiber.dispose() } catch {}
    for (const key of Object.keys(process.env)) if (!(key in old)) delete process.env[key]
    Object.assign(process.env, old)
    throw error
  }
}

export async function createAgent(ctx, world, preset, gated = false) {
  let unmount
  const { randomUUID } = await import('node:crypto')
  const created = await ctx.agents.create({
    sessionId: randomUUID(),
    agentOptions: { provider: 'poc', model: 'none' },
    meta: { cwd: world.workspace, agentPreset: preset },
    async setup(scope, agent) {
      if (gated) unmount = ctx.sessionGuard.stageProbe(scope, agent)
      await ctx.agentPresets.mount(scope, preset)
    },
  })
  const root = ctx.workspaceRegistry.list().find(item => item.path === world.workspace)
  assert.ok(root, 'workspace root must be registered')
  await root.attachSession(created.agent.session.id)
  return { agent: created.agent, unmount }
}

export async function routeRequest(routes, origin, path, form, { navigation = false, peer } = {}) {
  const route = routes.get(path)
  assert.ok(route, `missing route ${path}`)
  const body = new URLSearchParams(form).toString()
  const request = {
    method: 'POST',
    headers: {
      origin,
      'sec-fetch-site': 'same-origin',
      'content-type': navigation ? 'application/x-www-form-urlencoded' : 'application/json',
      ...(navigation ? { 'sec-fetch-user': '?1', 'sec-fetch-dest': 'iframe', 'sec-fetch-mode': 'navigate' } : {}),
    },
    async *[Symbol.asyncIterator]() { yield body },
  }
  let status, text
  const response = {
    destroyed: false,
    writeHead(value) { status = value },
    end(value) { text = value },
  }
  await route.handler(request, response, peer)
  return { status, body: text === undefined ? undefined : JSON.parse(text) }
}

export function peer() {
  return { principal: { kind: 'owner' }, interactions: 'answer', signal: new AbortController().signal }
}

export async function trust(ctx, routes, origin, sessionId) {
  const p = peer()
  const preview = await routeRequest(routes, origin, '/dsh-session-guard/preview', { id: sessionId }, { peer: p })
  assert.equal(preview.status, 200, JSON.stringify(preview.body))
  assert.equal(preview.body.outcome, 'preview', JSON.stringify(preview.body))
  const commit = await routeRequest(routes, origin, '/dsh-session-guard/commit', {
    id: sessionId, challenge: preview.body.challenge, action: preview.body.action, scope: 'workspace',
  }, { navigation: true, peer: p })
  assert.equal(commit.status, 200, JSON.stringify(commit.body))
  assert.equal(commit.body.outcome, 'enabled', JSON.stringify(commit.body))
  return { preview, commit }
}

export async function callTool(ctx, agent, name, args) {
  const batch = await ctx.tools.execute({
    agent, signal: AbortSignal.timeout(10_000),
    calls: [{ type: 'tool-call', id: `poc-${name}-${Math.random()}`, name, arguments: JSON.stringify(args) }],
  })
  assert.equal(batch.results.length, 1)
  return batch.results[0].result
}

export function toolText(result) {
  return (result.content ?? []).filter(block => block?.type === 'text').map(block => block.text).join('\n')
}

export function toolsOf(ctx, agent) {
  return ctx.tools.getAll(agent).map(tool => tool.name).sort()
}
