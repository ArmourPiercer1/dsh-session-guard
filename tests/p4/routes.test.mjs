import test from 'node:test'
import assert from 'node:assert/strict'
import { registerGuardRoutes } from '../../packages/session-guard/src/routes.ts'

const SESSION = 'session-route-test'
const WORKSPACE = '/workspace/route-test'
const PRESET = 'dsh-guard-v040'

function humanPeer(overrides = {}) {
  return { principal: { kind: 'owner' }, interactions: 'answer', signal: new AbortController().signal, ...overrides }
}

function harness(options = {}) {
  const context = {
    trusted: false, beginCalls: 0, acceptCalls: 0, cancelCalls: 0, detailsCalls: 0, invalidated: 0, acceptedScopes: [],
    detailsError: false, detailsPreview: 'effective permissions',
  }
  const challenge = Object.freeze({ token: 'route-test-token', preview: 'candidate preview', digest: 'digest-test', expires: Date.now() + 60_000 })
  const agent = { session: { id: SESSION, header: { cwd: WORKSPACE } }, ctx: {} }
  const agentPresets = {
    presetForSession: session => session.id === SESSION ? PRESET : undefined,
    composedPreset: ctx => ctx === agent.ctx ? PRESET : undefined,
  }
  const activation = {
    id: PRESET, owns: () => context.trusted, ready: async () => {},
    begin: () => { context.beginCalls += 1; return challenge },
    accept: (_id, candidate, scope) => {
      context.acceptCalls += 1
      context.acceptedScopes.push(scope)
      if (candidate !== challenge) throw new Error('stale challenge')
      context.trusted = true
    },
    cancel: () => { context.cancelCalls += 1; context.trusted = false },
    reload: () => context.trusted ? undefined : challenge,
    details: () => {
      context.detailsCalls += 1
      if (context.detailsError) throw new Error('details unavailable')
      return { trustRevision: 1, preview: context.detailsPreview, digest: 'effective-digest', scope: 'workspace' }
    },
    validatePolicy: () => { throw new Error('not needed by negative route tests') },
    invalidateWorkspace: () => { context.invalidated += 1 },
    presetIds: [PRESET],
  }
  const routes = new Map()
  const origin = 'https://dsh.test'
  const host = {
    webServer: {
      getOrigin: () => origin,
      register(route) { routes.set(route.path, route); return () => routes.delete(route.path) },
    },
    agents: new Map([[SESSION, agent]]),
    agentPresets,
    workspaceRegistry: { list: () => [{ path: WORKSPACE, sessionIds: [SESSION] }] },
    on: () => () => {},
    effect: callback => { callback() },
  }
  if (options.deviceHub !== false) {
    host.deviceHub = { lookup: peer => peer, hasPresence: () => true }
  }
  registerGuardRoutes(host, activation)
  async function request(path, form, requestOptions = {}) {
    const route = routes.get(path)
    assert.ok(route, `route ${path} is registered`)
    const peer = requestOptions.peer === undefined ? humanPeer() : requestOptions.peer
    const body = typeof form === 'string' ? form : new URLSearchParams(form ?? {}).toString()
    const navigation = requestOptions.navigation === true
    const headers = {
      origin: requestOptions.origin ?? origin,
      'sec-fetch-site': requestOptions.site ?? 'same-origin',
      'content-type': 'application/x-www-form-urlencoded',
      ...(navigation ? { 'sec-fetch-user': '?1', 'sec-fetch-dest': 'iframe', 'sec-fetch-mode': 'navigate' } : {}),
    }
    const req = { method: requestOptions.method ?? 'POST', headers, async *[Symbol.asyncIterator]() { yield body } }
    let status, text
    const res = { destroyed: false, writeHead(code) { status = code }, end(value) { text = value } }
    await route.handler(req, res, peer)
    return { status, body: text === undefined ? undefined : JSON.parse(text), peer }
  }
  return { request, context }
}

test('owner routes reject absent human proof, bad device, wrong origin, GET and extra fields', async () => {
  const h = harness()
  assert.equal((await h.request('/dsh-session-guard/details', { id: SESSION }, { peer: humanPeer({ interactions: 'none' }) })).status, 403)
  assert.equal((await h.request('/dsh-session-guard/details', { id: SESSION }, { origin: 'https://evil.test' })).status, 403)
  assert.equal((await h.request('/dsh-session-guard/details', { id: SESSION }, { site: 'cross-site' })).status, 403)
  assert.equal((await h.request('/dsh-session-guard/details', { id: SESSION }, { method: 'GET' })).status, 403)
  assert.equal((await h.request('/dsh-session-guard/details', { id: SESSION, extra: 'value' })).status, 400)
  assert.equal((await h.request('/dsh-session-guard/details', {})).status, 400)
  const noHub = harness({ deviceHub: false })
  assert.equal((await noHub.request('/dsh-session-guard/details', { id: SESSION })).status, 403)
})

test('details returns a trusted preview or 200 unavailable without leaking a preview', async () => {
  const h = harness()
  const visible = await h.request('/dsh-session-guard/details', { id: SESSION })
  assert.equal(visible.status, 200)
  assert.equal(visible.body.outcome, 'details')
  assert.equal(visible.body.preview, 'effective permissions')
  assert.equal(visible.body.trustRevision, 1)

  h.context.detailsError = true
  const unavailable = await h.request('/dsh-session-guard/details', { id: SESSION })
  assert.equal(unavailable.status, 200)
  assert.equal(unavailable.body.outcome, 'unavailable')
  assert.equal(Object.hasOwn(unavailable.body, 'preview'), false)
  assert.equal(Object.hasOwn(unavailable.body, 'digest'), false)
  assert.equal(unavailable.body.reason, 'details unavailable')
  h.context.detailsError = false
  // details is a read path: no start, accept, cancel or workspace mutation.
  assert.equal(h.context.beginCalls, 0)
  assert.equal(h.context.acceptCalls, 0)
  assert.equal(h.context.cancelCalls, 0)
  assert.equal(h.context.invalidated, 0)
})

test('details does not discard a pending preview and commit still uses its original peer/page', async () => {
  const h = harness()
  const peer = humanPeer()
  const preview = await h.request('/dsh-session-guard/preview', { id: SESSION }, { peer })
  assert.equal(preview.status, 200)
  assert.equal(preview.body.outcome, 'preview')
  assert.equal(h.context.beginCalls, 1)
  const details = await h.request('/dsh-session-guard/details', { id: SESSION }, { peer })
  assert.equal(details.status, 200)
  assert.equal(details.body.outcome, 'details')
  const commit = await h.request('/dsh-session-guard/commit', {
    id: SESSION, challenge: preview.body.challenge, action: preview.body.action, scope: 'workspace',
  }, { peer, navigation: true })
  assert.equal(commit.status, 200)
  assert.equal(commit.body.outcome, 'enabled')
  assert.equal(h.context.acceptCalls, 1)
  assert.equal(h.context.cancelCalls, 0)
  // Another page cannot reuse the same pending challenge.
  const otherPeer = humanPeer()
  const anotherPreview = await h.request('/dsh-session-guard/preview', { id: SESSION }, { peer: otherPeer })
  assert.equal(anotherPreview.status, 200)
  const noPage = await h.request('/dsh-session-guard/commit', {
    id: SESSION, challenge: preview.body.challenge, action: preview.body.action, scope: 'workspace',
  }, { peer: otherPeer, navigation: true })
  assert.equal(noPage.status, 200)
  assert.equal(noPage.body.outcome, 'invalid')
})

test('policy-save requires the hidden-iframe navigation and exact form keys', async () => {
  const h = harness()
  const noNavigation = await h.request('/dsh-session-guard/policy-save', { id: SESSION, challenge: 'token' })
  assert.equal(noNavigation.status, 403)
  const extra = await h.request('/dsh-session-guard/policy-save', { id: SESSION, challenge: 'token', extra: 'x' }, { navigation: true })
  assert.equal(extra.status, 400)
  const candidateExtra = await h.request('/dsh-session-guard/policy-candidate', {
    id: SESSION, content: 'version: 1\ntools: {}\n', expectedDigest: '', extra: 'x',
  })
  assert.equal(candidateExtra.status, 400)
})


test('commit requires an explicit trust scope and passes it to activation', async () => {
  const h = harness()
  const peer = humanPeer()
  const preview = await h.request('/dsh-session-guard/preview', { id: SESSION }, { peer })
  assert.equal(preview.status, 200)
  assert.equal(preview.body.outcome, 'preview')
  const missing = await h.request('/dsh-session-guard/commit', {
    id: SESSION, challenge: preview.body.challenge, action: preview.body.action,
  }, { peer, navigation: true })
  assert.equal(missing.status, 200)
  assert.equal(missing.body.outcome, 'invalid')
  assert.deepEqual(h.context.acceptedScopes, [])
  assert.equal(h.context.acceptCalls, 0)
  const second = await h.request('/dsh-session-guard/preview', { id: SESSION }, { peer })
  assert.equal(second.status, 200)
  assert.equal(second.body.outcome, 'preview')
  const scoped = await h.request('/dsh-session-guard/commit', {
    id: SESSION, challenge: second.body.challenge, action: second.body.action, scope: 'session',
  }, { peer, navigation: true })
  assert.equal(scoped.status, 200)
  assert.equal(scoped.body.outcome, 'enabled')
  assert.equal(scoped.body.scope, 'session')
  assert.deepEqual(h.context.acceptedScopes, ['session'])
  assert.equal(h.context.acceptCalls, 1)

  // Cancel needs no scope and never reaches accept.
  const cancelHarness = harness()
  const cancelPeer = humanPeer()
  const cancelPreview = await cancelHarness.request('/dsh-session-guard/preview', { id: SESSION }, { peer: cancelPeer })
  assert.equal(cancelPreview.body.outcome, 'preview')
  const cancelled = await cancelHarness.request('/dsh-session-guard/commit', {
    id: SESSION, challenge: cancelPreview.body.challenge, action: 'cancel',
  }, { peer: cancelPeer, navigation: true })
  assert.equal(cancelled.status, 200)
  assert.equal(cancelled.body.outcome, 'cancelled')
  assert.equal(cancelHarness.context.acceptCalls, 0)
  assert.deepEqual(cancelHarness.context.acceptedScopes, [])

  // An unknown scope is rejected before activation.accept.
  const badScopeHarness = harness()
  const badScopePeer = humanPeer()
  const badScopePreview = await badScopeHarness.request('/dsh-session-guard/preview', { id: SESSION }, { peer: badScopePeer })
  assert.equal(badScopePreview.body.outcome, 'preview')
  const badScope = await badScopeHarness.request('/dsh-session-guard/commit', {
    id: SESSION, challenge: badScopePreview.body.challenge, action: badScopePreview.body.action, scope: 'admin',
  }, { peer: badScopePeer, navigation: true })
  assert.equal(badScope.status, 200)
  assert.equal(badScope.body.outcome, 'invalid')
  assert.equal(badScopeHarness.context.acceptCalls, 0)
  assert.deepEqual(badScopeHarness.context.acceptedScopes, [])
})
