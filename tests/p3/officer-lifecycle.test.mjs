import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createGuardOfficer } from '../../packages/officer/src/index.ts'
import { newHome } from '../p1/support/home.mjs'

// Deterministic lifecycle races that the real host starts too quickly to hit.
// The fake subagent host only supplies activation promises; the Officer
// state machine, binding rules, cleanup, and service API are the real code.
async function fixture(mode, delay = 0) {
  const home = await newHome('officer-lifecycle')
  writeFileSync(join(home, 'allowed.txt'), 'unit allowed\n')
  const parent = {
    id: 'parent-agent',
    ctx: { effect: () => () => {}, on: () => () => {} },
    session: { id: 'parent-session', header: { cwd: home }, append() {} },
  }
  const disposed = []
  let resolved = false
  const host = {
    loader: { builtins: {} },
    agentPresets: { register: async () => () => {}, composedPreset: () => 'other' },
    agents: { get: id => id === parent.session.id ? parent : undefined },
    workspaceRegistry: { list: () => [{ path: home, sessionIds: [parent.session.id] }] },
    tools: { get: () => undefined, getAll: () => [], guard: () => () => {} },
    on: () => () => {},
    subagents: {
      startActivation(input) {
        const activation = {
          childId: 'officer-child',
          result: new Promise(() => {}),
          dispose: async () => { disposed.push(activation.childId) },
        }
        if (mode === 'late') {
          return new Promise(resolve => setTimeout(() => { resolved = true; resolve(activation) }, delay))
        }
        if (mode === 'error') return Promise.reject(new Error('spawn failed'))
        if (mode === 'abort') {
          return new Promise((resolve, reject) => {
            const abort = () => reject(new Error('activation aborted'))
            if (input.signal?.aborted) abort()
            else input.signal?.addEventListener('abort', abort, { once: true })
          })
        }
        if (mode === 'resolve') { resolved = true; return Promise.resolve(activation) }
        throw new Error('unknown fixture mode')
      },
    },
  }
  const created = await createGuardOfficer(host, undefined)
  assert.ok(created)
  const request = { id: 'unit-request', title: 'unit', checkItems: [], allowedPaths: [join(home, 'allowed.txt')], skills: [] }
  return { created, parent, request, disposed, host, get resolved() { return resolved } }
}

test('early user takeover wins over an activation rejected by the abort it caused', async () => {
  const app = await fixture('abort')
  try {
    const promise = app.created.service.review(app.parent, app.request)
    assert.equal(app.created.service.takeOver('unit-request', 'reject', 'early human'), true)
    const decision = await promise
    assert.equal(decision.decision, 'reject')
    assert.equal(decision.reason, 'early human')
  } finally { await app.created.dispose() }
})

test('early cancel still rejects after the activation is aborted', async () => {
  const app = await fixture('abort')
  try {
    const promise = app.created.service.review(app.parent, app.request)
    assert.equal(app.created.service.cancel('unit-request'), true)
    await assert.rejects(promise, /officer review cancelled/)
  } finally { await app.created.dispose() }
})

test('early timeout is not overwritten by an activation abort error', async () => {
  const app = await fixture('abort')
  try {
    const promise = app.created.service.review(app.parent, app.request, { timeoutMs: 20 })
    const decision = await promise
    assert.equal(decision.decision, 'escalate')
    assert.equal(decision.reason, 'timeout')
  } finally { await app.created.dispose() }
})

test('activation failure without a winner fails closed', async () => {
  const app = await fixture('error')
  try {
    const decision = await app.created.service.review(app.parent, app.request)
    assert.equal(decision.decision, 'escalate')
    assert.equal(decision.reason, 'officer-unavailable')
  } finally { await app.created.dispose() }
})

test('activation resolving after the 5 s wait is disposed instead of leaking', { timeout: 9_000 }, async () => {
  const app = await fixture('late', 5_300)
  try {
    const decision = await app.created.service.review(app.parent, app.request, { timeoutMs: 20 })
    assert.equal(decision.decision, 'escalate')
    assert.equal(decision.reason, 'timeout')
    // The review has already returned; the late activation must still be
    // disposed by the completion callback.
    await new Promise(resolve => setTimeout(resolve, 500))
    assert.deepEqual(app.disposed, ['officer-child'])
  } finally { await app.created.dispose() }
})
