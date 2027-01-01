/* v040-scenarios
[{"group":"guard","product":"guard","host":"none","backend":"none","owner":"P4-H5","variant":"officer-ask-policy","evidence":["test:pass"],"tests":[["officer-policy-scope","Officer auto-ask config is policy-scoped and trust-visible","A workspace policy's per-tool officerAsk is validated against its read permissions, shown in the preview, and a change invalidates the confirmed trust"],["officer-legacy-fail-closed","Profile officerAsk is ignored fail-closed","Only policy-scoped delegates are accepted and the profile-level legacy setting is reported as ignored"]]}]
*/
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { decide, type Capability, type Context } from '@dsh-session-guard/policy'
import { readConfig, readConfigCandidate } from '../../../packages/session-guard/src/config.ts'
import { previewConfig } from '../../../packages/session-guard/src/preview.ts'
import { createGuardTrust, type Challenge } from '../../../packages/session-guard/src/trust.ts'
import { createOfficerHub } from '../../../packages/session-guard/src/officer-hub.ts'
import { newHome } from '../support/home.mjs'

const key = (name: string) => ({ source: 'native', owner: 'fixture', name })
const caps: Capability[] = [
  { key: key('read'), executor: 'fs', effects: ['read'], service: 'files' },
  { key: key('write'), executor: 'fs', effects: ['write'], service: 'files' },
  { key: key('glob'), executor: 'process', effects: ['read', 'execute'], service: 'search', runtime: { read: ['/runtime/bin/helper'], write: [] } },
]
const policy = (extra = ''): string => `version: 1
sandboxBackend: landlock
tools:
  read:
    read:
      allow: [allowed, docs]
  glob:
    read:
      allow: [allowed]
    execute: ask
  write:
    write:
      allow: [build]
      ask: [notes]
officerAsk:
  glob:
    allowedPaths: [allowed]
    checkItems: [Check the glob request]
    skills: [review]
    timeoutMs: 500
  write:
    allowedPaths: [allowed]
    checkItems: [Check the write request]
${extra}`

test('officerAsk is policy-scoped, previewed, trust-bound and rejects over-broad delegates', async () => {
  const workspace = await newHome('officer-policy-workspace'), trustHome = await newHome('officer-policy-trust')
  for (const directory of ['allowed', 'docs', 'build', 'notes', '.dsh-guard']) mkdirSync(join(workspace, directory))
  const file = join(workspace, '.dsh-guard', 'policy.yaml')
  const ctx = (): Context => ({
    subject: { product: 'guard', host: 'host-a', session: 's1', generation: 1 }, workspace, revision: 1,
  })
  writeFileSync(file, policy())
  const config = readConfig(ctx(), caps)
  assert.deepEqual(config.officerAsk.map(entry => entry.tool), ['glob', 'write'])
  const glob = config.officerAsk.find(entry => entry.tool === 'glob')
  assert.deepEqual(glob?.allowedPaths, [join(workspace, 'allowed')])
  assert.deepEqual(glob?.checkItems, ['Check the glob request'])
  assert.deepEqual(glob?.skills, ['review'])
  assert.equal(glob?.timeoutMs, 500)
  // A write-only delegated tool may use paths readable through another
  // selected tool in the same session policy, never outside that read scope.
  assert.deepEqual(config.officerAsk.find(entry => entry.tool === 'write')?.allowedPaths, [join(workspace, 'allowed')])
  assert.equal(decide(config.snapshot, { context: config.context, key: key('glob'), effects: [{ effect: 'read', target: join(workspace, 'docs') }] }).verdict, 'deny')

  const preview = previewConfig(config)
  assert.match(preview.text, /自动 Officer 委托（仅建议）/)
  for (const part of [join(workspace, 'allowed'), 'Check the glob request', 'Check the write request', 'review', '审查超时上限：500 毫秒', '仅提供建议', '没有通配符']) {
    assert.ok(preview.text.includes(part), `preview should include ${part}`)
  }
  assert.match(preview.digest, /^[0-9a-f]{64}$/)
  const extended = policy().replace('officerAsk:', 'externalTools:\n  mcp__demo__echo: ask\nskills:\n  review: ask\nofficerAsk:') +
    '  skill:\n    allowedPaths: [allowed]\n    checkItems: [Check the skill]\n  mcp__demo__echo:\n    allowedPaths: [allowed]\n    checkItems: [Check the external]\n'
  assert.deepEqual(readConfigCandidate(ctx(), caps, extended).officerAsk.map(entry => entry.tool),
    ['glob', 'mcp__demo__echo', 'skill', 'write'])
  const unconfigured = readConfigCandidate(ctx(), caps, `version: 1
tools:
  glob:
    read:
      allow: [allowed]
    execute: ask
`)
  assert.deepEqual(unconfigured.officerAsk, [])
  assert.match(previewConfig(unconfigured).text, /未配置自动 ask→Officer/)

  const invalid = (content: string, pattern: RegExp) => {
    writeFileSync(file, content)
    assert.throws(() => readConfig(ctx(), caps), pattern)
    assert.throws(() => readConfigCandidate(ctx(), caps, content), pattern)
  }
  invalid(policy().replace('officerAsk:\n  glob:', "officerAsk:\n  '*':"), /field policy\.officerAsk/)
  invalid(policy().replace('officerAsk:\n  glob:', 'officerAsk:\n  missing:'), /field policy\.officerAsk\.missing:/)
  invalid(policy('  read:\n    allowedPaths: [allowed]\n    checkItems: [Check read]\n'), /field policy\.officerAsk\.read:/)
  invalid(policy().replace('allowedPaths: [allowed]\n    checkItems: [Check the glob request]', 'allowedPaths: [docs]\n    checkItems: [Check the glob request]'), /field policy\.officerAsk\.glob\.allowedPaths\[0\]/)
  invalid(policy().replace('allowedPaths: [allowed]\n    checkItems: [Check the glob request]', 'allowedPaths: [secret]\n    checkItems: [Check the glob request]'), /field policy\.officerAsk\.glob\.allowedPaths\[0\]/)
  invalid(policy().replace('allowedPaths: [allowed]\n    checkItems: [Check the glob request]', "allowedPaths: ['allowed/*']\n    checkItems: [Check the glob request]"), /field policy\.officerAsk\.glob\.allowedPaths\[0\]/)
  invalid(policy().replace('allowedPaths: [allowed]\n    checkItems: [Check the glob request]', 'allowedPaths: [.dsh-guard]\n    checkItems: [Check the glob request]'), /field policy\.officerAsk\.glob\.allowedPaths\[0\]/)
  invalid(policy().replace('allowedPaths: [allowed]\n    checkItems: [Check the glob request]', 'allowedPaths: []\n    checkItems: [Check the glob request]'), /field policy\.officerAsk\.glob\.allowedPaths:/)
  invalid(policy().replace('checkItems: [Check the glob request]', 'checkItems: []'), /field policy\.officerAsk\.glob\.checkItems:/)
  invalid(policy().replace('checkItems: [Check the glob request]', 'checkItems: ["bad\\u0007"]'), /field policy\.officerAsk\.glob\.checkItems\[0\]/)
  invalid(policy().replace('timeoutMs: 500', 'timeoutMs: 0'), /field policy\.officerAsk\.glob\.timeoutMs:/)
  invalid(policy().replace('    timeoutMs: 500', '    timeoutMs: 500\n    unknown: true'), /field policy\.officerAsk\.glob:/)
  invalid(policy().replace('  glob:\n    read:\n      allow: [allowed]', '  glob:\n    read:\n      allow: [allowed/public]\n      deny: [allowed/private]')
    .replace('allowedPaths: [allowed]\n    checkItems: [Check the glob request]', 'allowedPaths: [allowed/private]\n    checkItems: [Check the glob request]'), /field policy\.officerAsk\.glob\.allowedPaths\[0\]/)
  invalid(policy().replace('    allowedPaths: [allowed]\n    checkItems: [Check the write request]', '    allowedPaths: [secret]\n    checkItems: [Check the write request]'), /field policy\.officerAsk\.write\.allowedPaths\[0\]/)

  // A policy-scoped change changes the trust preview and requires a new human
  // confirmation; no stale delegation survives the edit.
  writeFileSync(file, policy())
  const trust = createGuardTrust(trustHome, () => readConfig(ctx(), caps), () => {}, 'alice')
  try {
    const first = trust.begin()
    assert.ok(first)
    trust.confirm(first, 'workspace')
    const before = trust.details()
    assert.deepEqual(before.officerAsk.map(entry => entry.tool), ['glob', 'write'])
    assert.ok(before.preview.includes('审查超时上限：500 毫秒'))
    assert.equal(before.digest, previewConfig(readConfig(ctx(), caps)).digest)
    writeFileSync(file, policy().replace('timeoutMs: 500', 'timeoutMs: 700'))
    assert.throws(() => trust.current(), /configuration|identity|changed/)
    const changed = trust.begin()
    assert.ok(changed)
    assert.notEqual(changed.digest, first.digest)
    assert.ok(changed.preview.includes('审查超时上限：700 毫秒'))
    assert.notEqual(previewConfig(readConfig(ctx(), caps)).digest, before.digest)
  } finally { trust.close() }
})

test('profile-level officerAsk is fail-closed and ignored', async () => {
  const workspace = await newHome('officer-legacy-workspace')
  mkdirSync(join(workspace, 'allowed'))
  const requests: unknown[] = []
  const service = {
    protocol: { name: 'test-officer', major: 1, minor: 0 },
    presetId: 'test-officer',
    capabilities: () => ({ protocol: { name: 'test-officer', major: 1, minor: 0 }, presetId: 'test-officer', tools: [], features: [] }),
    review: async (_parent: unknown, request: unknown) => {
      requests.push(request)
      return { decision: 'approve', reason: 'unit approval', evidence: [], uncertainties: [], settledBy: 'officer' }
    },
    takeOver: () => false,
    cancel: () => false,
    pending: () => [],
  }
  const hub = createOfficerHub(service, { ignoredProfileOfficerAsk: true })
  const state = hub.state('session-a', ['glob'])
  assert.deepEqual(state.delegatedTools, ['glob'])
  assert.match(state.configError ?? '', /profile officerAsk is ignored/)
  const agent = { id: 'agent-a', ctx: { effect: () => () => {}, on: () => () => {} }, session: { id: 'session-a', header: { cwd: workspace } } }
  const input = {
    agent, askId: 'ask-a', sessionId: 'session-a', generation: 1, workspace, policyRevision: 1,
    tool: 'glob', summary: 'glob *.txt', reason: 'policy ask', details: '{}', effects: ['execute'],
  }
  const delegate = { allowedPaths: [join(workspace, 'allowed')], checkItems: ['Check the glob request'], skills: [], timeoutMs: 1 }
  const result = await hub.startAsk(input as never, delegate)
  assert.equal(result?.decision, 'approve')
  assert.equal(requests.length, 1)
  const request = requests[0] as { allowedPaths?: readonly string[]; checkItems?: readonly string[]; title?: string }
  assert.deepEqual(request.allowedPaths, delegate.allowedPaths)
  assert.deepEqual(request.checkItems, delegate.checkItems)
  assert.equal(request.title, 'Guard approval for glob')
  assert.equal((await hub.startAsk(input as never, { ...delegate, allowedPaths: [] })), undefined)
  hub.dispose()
})

test('automatic ask keeps user takeover, cancellation and timeouts advisory', async () => {
  const workspace = await newHome('officer-hub-race')
  mkdirSync(join(workspace, 'allowed'))
  let current: string | undefined
  let settle: { resolve: (value: unknown) => void; reject: (error: Error) => void } | undefined
  const calls: { options: { timeoutMs?: number } }[] = []
  const service = {
    protocol: { name: 'test-officer', major: 1, minor: 0 },
    presetId: 'test-officer',
    capabilities: () => ({ protocol: { name: 'test-officer', major: 1, minor: 0 }, presetId: 'test-officer', tools: [], features: [] }),
    review: async (_parent: unknown, request: { id: string }, options: { timeoutMs?: number }) => {
      calls.push({ options })
      current = request.id
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (current !== request.id) return
          current = undefined
          resolve({ decision: 'escalate', reason: 'timeout', evidence: [], uncertainties: [], settledBy: 'timeout' })
        }, options.timeoutMs ?? 60_000)
        settle = {
          resolve: value => { clearTimeout(timer); resolve(value) },
          reject: error => { clearTimeout(timer); reject(error) },
        }
      })
    },
    takeOver: (id: string, decision: string) => {
      if (current !== id || settle === undefined) return false
      current = undefined
      settle.resolve({ decision, reason: 'user takeover', evidence: [], uncertainties: [], settledBy: 'user' })
      return true
    },
    cancel: (id: string) => {
      if (current !== id || settle === undefined) return false
      current = undefined
      settle.reject(new Error('officer review cancelled'))
      return true
    },
    pending: () => current === undefined ? [] : [{ id: current, parentSessionId: 'session-a', startedAt: 0 }],
  }
  const hub = createOfficerHub(service)
  const agent = { id: 'agent-a', ctx: { effect: () => () => {}, on: () => () => {} }, session: { id: 'session-a', header: { cwd: workspace } } }
  const input = {
    agent, askId: 'ask-a', sessionId: 'session-a', generation: 1, workspace, policyRevision: 1,
    tool: 'glob', summary: 'glob *.txt', reason: 'policy ask', details: '{}', effects: ['execute'],
  }
  const delegate = { allowedPaths: [join(workspace, 'allowed')], checkItems: ['Check the glob request'], skills: [], timeoutMs: 30_000 }
  try {
    const first = hub.startAsk(input as never, delegate)
    const running = hub.state('session-a').entries.find(entry => entry.state === 'running')
    assert.ok(running)
    assert.equal(calls[0]?.options.timeoutMs, 30_000)
    assert.equal(hub.takeOver('session-a', running.id, 'reject'), true)
    assert.equal((await first)?.decision, 'reject')
    assert.equal(hub.state('session-a').entries.find(entry => entry.id === running.id)?.settledBy, 'user')

    const second = hub.startAsk(input as never, delegate)
    assert.ok(hub.state('session-a').entries.some(entry => entry.state === 'running'))
    hub.cancelSession('session-a')
    assert.equal(await second, undefined)
    assert.ok(hub.state('session-a').entries.some(entry => entry.state === 'cancelled'))

    const timedOut = await hub.startAsk(input as never, { ...delegate, timeoutMs: 10 })
    assert.equal(timedOut?.decision, 'escalate')
    assert.ok(hub.state('session-a').entries.some(entry => entry.state === 'done' && entry.decision?.settledBy === 'timeout'))
  } finally { hub.dispose() }
})
