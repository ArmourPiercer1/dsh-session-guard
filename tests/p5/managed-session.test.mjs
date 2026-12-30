import test from 'node:test'
import assert from 'node:assert/strict'
import { createGuardSessionService } from '../../packages/session-guard/src/service.ts'
import { createManagedResolverHost, createManagedRoot, MANAGED_PRESET_ID, COLLABORATION_PROTOCOL, COLLABORATION_VERSION } from '../../packages/dsh-adapter/src/managed.ts'

const SESSION = 'session-p5-managed'

function tool(name) {
  return Object.freeze({
    name,
    description: `test ${name}`,
    parameters: { type: 'object', properties: {}, required: [] },
    output: { schema: { type: 'string' }, render: (_input, value) => [{ type: 'text', text: String(value) }] },
    execute: async () => name,
  })
}

function environment(options = {}) {
  const agent = {
    id: SESSION,
    session: { id: SESSION, header: { agentPreset: MANAGED_PRESET_ID, cwd: '/managed' } },
    ctx: null,
  }
  const nativeDefinitions = new Map([['read', tool('read')]])
  const teamRegistrations = new Map()
  const source = {
    get: name => teamRegistrations.get(name) ?? nativeDefinitions.get(name),
    getAll: () => [...teamRegistrations.values(), ...nativeDefinitions.values()],
  }
  const state = { now: 0, wall: 1_000, roots: [], mounted: [], prepared: 0, retired: 0, ceiling: undefined, timers: [] }
  const tools = {
    register(value) {
      const name = value.name
      if (teamRegistrations.has(name) || nativeDefinitions.has(name)) throw new Error(`duplicate tool ${name}`)
      teamRegistrations.set(name, value)
      return () => { if (teamRegistrations.get(name) === value) teamRegistrations.delete(name) }
    },
    get: (name, viewer) => source.get(name, viewer),
    getAll: viewer => source.getAll(viewer),
    setRoot(root) {
      state.roots.push(root)
      const release = root.include(source)
      return () => { if (typeof release === 'function') release() }
    },
  }
  agent.ctx = { tools }
  const host = {
    agents: new Map([[SESSION, agent]]),
    agentPresets: {
      composedPreset: () => options.composed ?? undefined,
      presetForSession: () => options.selected ?? undefined,
      mount: options.mount ?? (async (_scope, id) => { state.mounted.push(id) }),
    },
    tools: { guard(callback) { state.ceiling = callback; return () => {} } },
  }
  const activation = {
    inspect: () => ({ trusted: true, revision: 1 }),
    retire: async () => { state.retired += 1 },
    tools: () => ['read'],
    prepareManaged(scope, target) {
      state.prepared += 1
      if (!state.root) throw new Error('no managed root prepared')
      if (state.roots.length === 0) scope.tools.setRoot(state.root)
    },
  }
  const resolver = createManagedResolverHost()
  const clock = options.fakeClock ? { now: () => state.now, wall: () => state.wall } : undefined
  const created = createGuardSessionService(host, activation, {
    ...(clock === undefined ? {} : { clock }),
    ...(options.fakeClock ? {
      schedule: (callback, delay) => {
        const timer = { callback, due: state.now + delay, canceled: false }
        state.timers.push(timer)
        return { cancel: () => { timer.canceled = true } }
      },
    } : {}),
  })
  resolver.attach(created.managed)
  state.root = createManagedRoot(resolver, () => nativeDefinitions, SESSION)
  return { agent, host, activation, service: created.service, dispose: created.dispose, resolver, source, teamRegistrations, nativeDefinitions, state }
}

function register(service) {
  return service.registerCollaborationSet({
    version: COLLABORATION_VERSION,
    protocol: COLLABORATION_PROTOCOL,
    tools: [
      { name: 'team_status', definition: tool('team_status'), effect: 'collaboration' },
      { name: 'team_report', definition: tool('team_report'), effect: 'collaboration' },
      { name: 'team_alpha', definition: tool('team_alpha'), effect: 'collaboration' },
      { name: 'team_zulu', definition: tool('team_zulu'), effect: 'collaboration' },
    ],
  })
}

test('managed session default-closed root exposes only allowed collaboration and leased resources', async () => {
  const h = environment()
  try {
    const reg = await register(h.service)
    assert.equal(reg.ok, true)
    const root = h.state.root
    assert.deepEqual(root.getAll(h.agent), [])
    const bind = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a', role: 'leader',
      allowedTools: ['team_status'],
    })
    assert.equal(bind.ok, true)
    assert.equal(h.state.prepared, 1)
    assert.deepEqual(h.state.mounted, [MANAGED_PRESET_ID])
    assert.deepEqual(root.getAll(h.agent).map(item => item.name).sort(), ['team_status'])
    assert.equal(root.get('team_status', h.agent), h.teamRegistrations.get('team_status'))
    assert.equal(root.get('read', h.agent), undefined)
    assert.equal(root.get('team_report', h.agent), undefined)
    assert.equal(h.state.ceiling({ agent: h.agent, name: 'team_status', definition: h.teamRegistrations.get('team_status') }), undefined)
    const lease = await h.service.establish({ sessionId: SESSION, consumer: 'resource', tools: ['read'] })
    assert.equal(lease.ok, true)
    assert.deepEqual(root.getAll(h.agent).map(item => item.name).sort(), ['read', 'team_status'])
    const revoke = await h.service.revoke({ leaseId: lease.value.leaseId })
    assert.equal(revoke.ok, true)
    assert.equal(h.state.ceiling({ agent: h.agent, name: 'read', definition: h.nativeDefinitions.get('read') }), 'managed tool is not currently published')
    assert.equal(h.state.ceiling({ agent: h.agent, name: 'team_status', definition: h.teamRegistrations.get('team_status') }), undefined)
    assert.deepEqual(root.getAll(h.agent).map(item => item.name).sort(), ['team_status'])
    const release = await h.service.releaseManagedSession({ bindingId: bind.value.bindingId })
    assert.equal(release.ok, true)
    assert.deepEqual(root.getAll(h.agent), [])
    assert.equal(h.teamRegistrations.size, 0)
  } finally { h.dispose() }
})

test('managed update/generation/duplicate and TTL transitions stay closed', async () => {
  const h = environment({ fakeClock: true })
  try {
    const reg = await register(h.service)
    assert.equal(reg.ok, true)
    const first = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a', role: 'member',
      allowedTools: ['team_status'], ttlMs: 1_000,
    })
    assert.equal(first.ok, true)
    const duplicate = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 2, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a', role: 'member', allowedTools: [],
    })
    assert.equal(duplicate.ok, false)
    assert.equal(duplicate.error.code, 'CONFLICT')
    const updated = await h.service.updateManagedSession({
      bindingId: first.value.bindingId, expectedRevision: 1, allowedTools: ['team_status', 'team_report'], role: 'leader',
    })
    assert.equal(updated.ok, true)
    assert.equal(updated.value.revision, 2)
    assert.deepEqual([...h.teamRegistrations.keys()].sort(), ['team_report', 'team_status'])
    const narrowed = await h.service.updateManagedSession({
      bindingId: first.value.bindingId, expectedRevision: 2, allowedTools: ['team_report'],
    })
    assert.equal(narrowed.ok, true)
    assert.deepEqual([...h.teamRegistrations.keys()], ['team_report'])
    const badGeneration = await h.service.updateManagedSession({ bindingId: first.value.bindingId, expectedRevision: 3, generation: 0 })
    assert.equal(badGeneration.ok, false)
    assert.equal(badGeneration.error.code, 'GENERATION_CONFLICT')
    h.state.now = 1_100
    const expired = await h.service.statusManagedSession({ bindingId: first.value.bindingId })
    assert.equal(expired.ok, true)
    assert.equal(expired.value.state, 'expired')
    assert.equal(h.teamRegistrations.size, 0)
    assert.equal(h.state.retired, 1)
    const renew = await h.service.renewManagedSession({ bindingId: first.value.bindingId })
    assert.equal(renew.ok, false)
    assert.equal(renew.error.code, 'EXPIRED')
    const sameGeneration = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a', role: 'member', allowedTools: [],
    })
    assert.equal(sameGeneration.ok, false)
    assert.equal(sameGeneration.error.code, 'GENERATION_CONFLICT')
    const rebound = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 2, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a', role: 'member', allowedTools: [],
    })
    assert.equal(rebound.ok, true)
  } finally { h.dispose() }
})

test('managed inputs reject wrong preset, wrong session, non-set tools, unknown collaboration', async () => {
  const h = environment()
  try {
    assert.equal((await h.service.bindManagedSession({
      version: 1, setId: 'missing', agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 't', memberId: 'm', role: 'r', allowedTools: [],
    })).ok, false)
    const reg = await register(h.service)
    assert.equal(reg.ok, true)
    const wrongPreset = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: 'dsh-guard-v040',
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 't', memberId: 'm', role: 'r', allowedTools: [],
    })
    assert.equal(wrongPreset.ok, false)
    const wrongTool = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 't', memberId: 'm', role: 'r', allowedTools: ['read'],
    })
    assert.equal(wrongTool.ok, false)
    const wrongSession = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: 'other', generation: 1, instanceId: 'instance-a', teamId: 't', memberId: 'm', role: 'r', allowedTools: [],
    })
    assert.equal(wrongSession.ok, false)
  } finally { h.dispose() }
})


test('managed resource leases require an active Team binding and collaboration set release is reload-safe', async () => {
  const h = environment()
  try {
    const before = await h.service.establish({ sessionId: SESSION, consumer: 'resource', tools: ['read'] })
    assert.equal(before.ok, false)
    assert.equal(before.error.code, 'BINDING_NOT_FOUND')
    const reg = await register(h.service)
    assert.equal(reg.ok, true)
    const bound = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
      role: 'member', allowedTools: ['team_status'],
    })
    assert.equal(bound.ok, true)
    const released = await h.service.releaseCollaborationSet({ setId: reg.value.setId })
    assert.equal(released.ok, true)
    assert.deepEqual(released.value.releasedBindings, [bound.value.bindingId])
    assert.deepEqual(h.state.root.getAll(h.agent), [])
    const status = await h.service.statusManagedSession({ bindingId: bound.value.bindingId })
    assert.equal(status.ok, true)
    assert.equal(status.value.state, 'released')
    const reregistered = await register(h.service)
    assert.equal(reregistered.ok, true)
    assert.notEqual(reregistered.value.setId, reg.value.setId)
  } finally { h.dispose() }
})

test('managed binding TTL uses monotonic time and preserves the real wall deadline', async () => {
  const h = environment({ fakeClock: true })
  try {
    const reg = await register(h.service)
    assert.equal(reg.ok, true)
    const bound = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
      role: 'member', allowedTools: ['team_status'], ttlMs: 1_000,
    })
    assert.equal(bound.ok, true)
    assert.equal(bound.value.expiresAt, 2_000)
    // A wall-clock jump does not extend the monotonic deadline or rewrite the
    // displayed wall expiry, and an early timer callback does not expire it.
    h.state.wall = 100_000
    h.state.now = 500
    for (const timer of h.state.timers.slice()) if (!timer.canceled) timer.callback()
    const early = await h.service.statusManagedSession({ bindingId: bound.value.bindingId })
    assert.equal(early.ok, true)
    assert.equal(early.value.state, 'active')
    assert.equal(early.value.expiresAt, 2_000)
    // A wall-clock rollback cannot revive the binding once monotonic time passed.
    h.state.wall = -100_000
    h.state.now = 1_100
    const expired = await h.service.statusManagedSession({ bindingId: bound.value.bindingId })
    assert.equal(expired.ok, true)
    assert.equal(expired.value.state, 'expired')
  } finally { h.dispose() }
})


test('concurrent managed binds after the mount await cannot leave two active bindings', async () => {
  let releaseMount
  const mountGate = new Promise(resolve => { releaseMount = resolve })
  const h = environment({ mount: async () => { await mountGate } })
  try {
    const reg = await register(h.service)
    assert.equal(reg.ok, true)
    const base = {
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a', role: 'member',
    }
    const first = h.service.bindManagedSession({ ...base, allowedTools: ['team_status'] })
    const second = h.service.bindManagedSession({ ...base, allowedTools: ['team_report'] })
    releaseMount()
    const results = await Promise.all([first, second])
    assert.equal(results.filter(result => result.ok).length, 1)
    assert.equal(results.filter(result => !result.ok && result.error.code === 'CONFLICT').length, 1)
    assert.deepEqual([...h.teamRegistrations.keys()], results[0].ok ? ['team_status'] : ['team_report'])
  } finally { h.dispose() }
})


test('collaboration set release while bind mount is in flight cannot strand an active binding', async () => {
  let releaseMount
  const mountGate = new Promise(resolve => { releaseMount = resolve })
  const h = environment({ mount: async () => { await mountGate } })
  try {
    const reg = await register(h.service)
    assert.equal(reg.ok, true)
    const pending = h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
      role: 'member', allowedTools: ['team_status'],
    })
    const released = await h.service.releaseCollaborationSet({ setId: reg.value.setId })
    assert.equal(released.ok, true)
    releaseMount()
    const result = await pending
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'UNAVAILABLE')
    assert.equal(h.teamRegistrations.size, 0)
    const reregistered = await register(h.service)
    assert.equal(reregistered.ok, true)
    const retry = await h.service.bindManagedSession({
      version: 1, setId: reregistered.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
      role: 'member', allowedTools: ['team_status'],
    })
    assert.equal(retry.ok, true)
  } finally {
    releaseMount?.()
    h.dispose()
  }
})


test('managed generation cannot change through update and released generations cannot be reused', async () => {
  const h = environment()
  try {
    const reg = await register(h.service)
    assert.equal(reg.ok, true)
    const first = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
      role: 'member', allowedTools: ['team_status'],
    })
    assert.equal(first.ok, true)
    const promote = await h.service.updateManagedSession({
      bindingId: first.value.bindingId, expectedRevision: 1, generation: 3,
    })
    assert.equal(promote.ok, false)
    assert.equal(promote.error.code, 'GENERATION_CONFLICT')
    const same = await h.service.updateManagedSession({
      bindingId: first.value.bindingId, expectedRevision: 1, generation: 1, role: 'lead',
    })
    assert.equal(same.ok, true)
    assert.equal(same.value.generation, 1)
    const releasedFirst = await h.service.releaseManagedSession({ bindingId: first.value.bindingId })
    assert.equal(releasedFirst.ok, true)
    const second = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 2, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
      role: 'member', allowedTools: [],
    })
    assert.equal(second.ok, true)
    assert.equal((await h.service.releaseManagedSession({ bindingId: second.value.bindingId })).ok, true)
    for (const generation of [1, 2]) {
      const stale = await h.service.bindManagedSession({
        version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
        sessionId: SESSION, generation, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
        role: 'member', allowedTools: [],
      })
      assert.equal(stale.ok, false)
      assert.equal(stale.error.code, 'GENERATION_CONFLICT')
    }
    const fourth = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 4, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
      role: 'member', allowedTools: [],
    })
    assert.equal(fourth.ok, true)
    const released = await h.service.releaseCollaborationSet({ setId: reg.value.setId })
    assert.equal(released.ok, true)
    const reregistered = await register(h.service)
    assert.equal(reregistered.ok, true)
    const staleAfterReload = await h.service.bindManagedSession({
      version: 1, setId: reregistered.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 3, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
      role: 'member', allowedTools: [],
    })
    assert.equal(staleAfterReload.ok, false)
    assert.equal(staleAfterReload.error.code, 'GENERATION_CONFLICT')
    const fifth = await h.service.bindManagedSession({
      version: 1, setId: reregistered.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 5, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
      role: 'member', allowedTools: [],
    })
    assert.equal(fifth.ok, true)
  } finally { h.dispose() }
})

test('expired managed binding still blocks its generation and requires a higher one', async () => {
  const h = environment({ fakeClock: true })
  try {
    const reg = await register(h.service)
    assert.equal(reg.ok, true)
    const first = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
      role: 'member', allowedTools: [], ttlMs: 1_000,
    })
    assert.equal(first.ok, true)
    h.state.now = 1_100
    assert.equal((await h.service.statusManagedSession({ bindingId: first.value.bindingId })).value.state, 'expired')
    const replay = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
      role: 'member', allowedTools: [],
    })
    assert.equal(replay.ok, false)
    assert.equal(replay.error.code, 'GENERATION_CONFLICT')
    const second = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 2, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
      role: 'member', allowedTools: [],
    })
    assert.equal(second.ok, true)
  } finally { h.dispose() }
})

test('released managed binding never exposes a successor lease and old callbacks cannot affect the successor', async () => {
  const h = environment()
  try {
    const reg = await register(h.service)
    assert.equal(reg.ok, true)
    const first = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
      role: 'member', allowedTools: ['team_status'],
    })
    assert.equal(first.ok, true)
    const firstLease = await h.service.establish({ sessionId: SESSION, consumer: 'resource', tools: ['read'] })
    assert.equal(firstLease.ok, true)
    const releasedFirst = await h.service.releaseManagedSession({ bindingId: first.value.bindingId })
    assert.equal(releasedFirst.ok, true)
    assert.equal(releasedFirst.value.leaseId, undefined)
    const second = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 2, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
      role: 'member', allowedTools: ['team_status'],
    })
    assert.equal(second.ok, true)
    const secondLease = await h.service.establish({ sessionId: SESSION, consumer: 'resource', tools: ['read'] })
    assert.equal(secondLease.ok, true)
    const staleStatus = await h.service.statusManagedSession({ bindingId: first.value.bindingId })
    assert.equal(staleStatus.ok, true)
    assert.equal(staleStatus.value.state, 'released')
    assert.equal(staleStatus.value.leaseId, undefined)
    const currentStatus = await h.service.statusManagedSession({ bindingId: second.value.bindingId })
    assert.equal(currentStatus.ok, true)
    assert.equal(currentStatus.value.leaseId, secondLease.value.leaseId)
    const staleRelease = await h.service.releaseManagedSession({ bindingId: first.value.bindingId })
    assert.equal(staleRelease.ok, true)
    const afterStaleRelease = await h.service.statusManagedSession({ bindingId: second.value.bindingId })
    assert.equal(afterStaleRelease.ok, true)
    assert.equal(afterStaleRelease.value.state, 'active')
    assert.equal((await h.service.updateManagedSession({
      bindingId: second.value.bindingId, expectedRevision: 1, leaseId: firstLease.value.leaseId,
    })).error?.code, 'CONFLICT')
    assert.equal((await h.service.updateManagedSession({
      bindingId: second.value.bindingId, expectedRevision: 1, leaseId: secondLease.value.leaseId,
    })).ok, true)
  } finally { h.dispose() }
})

test('collaboration tools can be removed and re-added without affecting unrelated resource reads', async () => {
  const h = environment()
  try {
    const reg = await register(h.service)
    assert.equal(reg.ok, true)
    const bound = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
      role: 'member', allowedTools: ['team_status'],
    })
    assert.equal(bound.ok, true)
    const lease = await h.service.establish({ sessionId: SESSION, consumer: 'resource', tools: ['read'] })
    assert.equal(lease.ok, true)
    const names = () => h.state.root.getAll(h.agent).map(entry => entry.name).sort()
    assert.deepEqual(names(), ['read', 'team_status'])
    const added = await h.service.updateManagedSession({
      bindingId: bound.value.bindingId, expectedRevision: 1, allowedTools: ['team_status', 'team_report'],
    })
    assert.equal(added.ok, true)
    assert.deepEqual(added.value.allowedTools, ['team_report', 'team_status'])
    assert.deepEqual(names(), ['read', 'team_report', 'team_status'])
    assert.equal(h.state.root.get('read', h.agent), h.nativeDefinitions.get('read'))
    const removed = await h.service.updateManagedSession({
      bindingId: bound.value.bindingId, expectedRevision: 2, allowedTools: ['team_status'],
    })
    assert.equal(removed.ok, true)
    assert.deepEqual(names(), ['read', 'team_status'])
    assert.equal(h.teamRegistrations.has('team_report'), false)
    assert.equal(h.state.root.get('read', h.agent), h.nativeDefinitions.get('read'))
    const readded = await h.service.updateManagedSession({
      bindingId: bound.value.bindingId, expectedRevision: 3, allowedTools: ['team_status', 'team_report'],
    })
    assert.equal(readded.ok, true)
    assert.deepEqual(readded.value.allowedTools, ['team_report', 'team_status'])
    assert.equal(h.teamRegistrations.has('team_report'), true)
    assert.deepEqual(names(), ['read', 'team_report', 'team_status'])
    assert.equal(h.state.root.get('team_report', h.agent), h.teamRegistrations.get('team_report'))
    assert.equal(h.state.root.get('read', h.agent), h.nativeDefinitions.get('read'))
  } finally { h.dispose() }
})


test('failed collaboration update rolls back new registrations and leaves the old snapshot intact', async () => {
  const h = environment()
  try {
    const reg = await register(h.service)
    assert.equal(reg.ok, true)
    const bound = await h.service.bindManagedSession({
      version: 1, setId: reg.value.setId, agent: h.agent, presetId: MANAGED_PRESET_ID,
      sessionId: SESSION, generation: 1, instanceId: 'instance-a', teamId: 'team-a', memberId: 'member-a',
      role: 'member', allowedTools: ['team_status'],
    })
    assert.equal(bound.ok, true)
    const lease = await h.service.establish({ sessionId: SESSION, consumer: 'resource', tools: ['read'] })
    assert.equal(lease.ok, true)
    const removeCollision = h.agent.ctx.tools.register(tool('team_zulu'))
    const failed = await h.service.updateManagedSession({
      bindingId: bound.value.bindingId, expectedRevision: 1,
      allowedTools: ['team_status', 'team_alpha', 'team_zulu'],
    })
    assert.equal(failed.ok, false)
    assert.equal(failed.error.code, 'CONFLICT')
    // team_alpha registered before team_zulu collided; it must be rolled back.
    assert.equal(h.teamRegistrations.has('team_alpha'), false)
    const intact = await h.service.statusManagedSession({ bindingId: bound.value.bindingId })
    assert.equal(intact.ok, true)
    assert.equal(intact.value.revision, 1)
    assert.deepEqual(intact.value.allowedTools, ['team_status'])
    assert.deepEqual(h.state.root.getAll(h.agent).map(entry => entry.name).sort(), ['read', 'team_status'])
    removeCollision()
    const retried = await h.service.updateManagedSession({
      bindingId: bound.value.bindingId, expectedRevision: 1,
      allowedTools: ['team_status', 'team_alpha', 'team_zulu'],
    })
    assert.equal(retried.ok, true)
    assert.deepEqual(h.state.root.getAll(h.agent).map(entry => entry.name).sort(),
      ['read', 'team_alpha', 'team_status', 'team_zulu'])
  } finally { h.dispose() }
})
