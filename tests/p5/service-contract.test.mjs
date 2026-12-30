import test from 'node:test'
import assert from 'node:assert/strict'
import { createGuardSessionService, SERVICE_PROTOCOL } from '../../packages/session-guard/src/service.ts'

function harness(options = {}) {
  const agents = new Map()
  const sessionId = 'session-p5-contract'
  agents.set(sessionId, { session: { id: sessionId } })
  let retireCalls = 0
  let ceiling
  const state = { now: 0, wall: 1_000, timers: [] }
  const serviceOptions = options.fakeClock ? {
    clock: { now: () => state.now, wall: () => state.wall },
    schedule: (callback, delay) => {
      const timer = { callback, due: state.now + delay, canceled: false }
      state.timers.push(timer)
      return { cancel: () => { timer.canceled = true } }
    },
  } : undefined
  const host = {
    agents,
    tools: {
      guard(callback) { ceiling = callback; return () => {} },
    },
  }
  const activation = {
    inspect(requested) {
      if (requested !== sessionId) throw new Error('session is not a Guard preset')
      return { trusted: true, revision: 1 }
    },
    async retire(agent) {
      retireCalls += 1
      assert.equal(agent.session.id, sessionId)
      if (options.retireDelayMs) await new Promise(resolve => setTimeout(resolve, options.retireDelayMs))
    },
  }
  return { sessionId, host, activation, state, serviceOptions, getRetire: () => retireCalls, getCeiling: () => ceiling }
}


test('P2 update changes the tool ceiling without renewing the monotonic-consumer TTL', async () => {
  const h = harness({ fakeClock: true })
  const { service, dispose } = createGuardSessionService(h.host, h.activation, h.serviceOptions)
  try {
    const established = await service.establish({
      sessionId: h.sessionId, consumer: 'update-ttl', tools: ['read'], leaseTtlMs: 1_000,
    })
    assert.equal(established.ok, true)
    assert.equal(established.value.expiresAt, 2_000)
    h.state.now = 300
    h.state.wall = 5_000
    const updated = await service.update({
      leaseId: established.value.leaseId, expectedRevision: established.value.revision, tools: ['read', 'write'],
    })
    assert.equal(updated.ok, true)
    assert.equal(updated.value.revision, 2)
    assert.equal(updated.value.expiresAt, 2_000)
    h.state.now = 1_100
    h.state.wall = 900
    const status = await service.status({ leaseId: established.value.leaseId })
    assert.equal(status.ok, true)
    assert.equal(status.value.state, 'expired')
  } finally { dispose() }
})

test('P5 protocol v1.2 preserves P2/v1.1 lease behavior and advertises managed features', async () => {
  const h = harness()
  const { service, dispose } = createGuardSessionService(h.host, h.activation)
  try {
    assert.equal(SERVICE_PROTOCOL.major, 1)
    assert.equal(SERVICE_PROTOCOL.minor, 2)
    assert.equal(typeof service.pending, 'undefined')
    const caps = service.capabilities()
    assert.equal(caps.protocol.minor, 2)
    assert.equal(caps.visibility, 'deny-only')
    assert.equal(caps.transport, 'in-process')
    assert.equal(caps.approval, 'host')
    assert.ok(caps.features.includes('reserve'))
    assert.ok(caps.features.includes('lease-ttl'))
    assert.ok(caps.features.includes('release'))
    assert.ok(!caps.features.includes('consumer-approval'))

    const p2 = await service.establish({ sessionId: h.sessionId, consumer: 'p2-consumer', tools: ['read', 'bash'] })
    assert.equal(p2.ok, true)
    assert.equal(p2.value.state, 'active')
    assert.equal(p2.value.revision, 1)
    assert.deepEqual(p2.value.tools, ['bash', 'read'])
    assert.equal(p2.value.approval, 'host')
    assert.equal(p2.value.subject, undefined)
    assert.equal(h.getCeiling()({ agent: { session: { id: h.sessionId } }, name: 'grep' }), 'session guard lease does not include tool grep')
    const updated = await service.update({ leaseId: p2.value.leaseId, expectedRevision: 1, tools: ['read'] })
    assert.equal(updated.ok, true)
    assert.equal(updated.value.revision, 2)
    const conflict = await service.update({ leaseId: p2.value.leaseId, expectedRevision: 1, tools: ['read'] })
    assert.equal(conflict.ok, false)
    assert.equal(conflict.error.code, 'REVISION_CONFLICT')
    const revoked = await service.revoke({ leaseId: p2.value.leaseId })
    assert.equal(revoked.ok, true)
    assert.equal(revoked.value.state, 'revoked')
    assert.equal(h.getCeiling()({ agent: { session: { id: h.sessionId } }, name: 'read' }), 'session guard lease revoked')
    const closed = await service.close({ leaseId: p2.value.leaseId })
    assert.equal(closed.ok, true)
    assert.equal(closed.value.state, 'closed')
    assert.equal(h.getRetire(), 1)
    assert.equal((await service.close({ leaseId: p2.value.leaseId })).ok, true)
    assert.equal(h.getRetire(), 1)
  } finally { dispose() }
})

test('reservation pins initial tools and opaque subject; P2 update may change the ceiling', async () => {
  const h = harness()
  const { service, dispose } = createGuardSessionService(h.host, h.activation)
  try {
    const reserved = await service.reserve({
      sessionId: h.sessionId, consumer: 'team', tools: ['read'], subject: { id: 'member-1', role: 'member', team: 'team-a' }, leaseTtlMs: 60_000,
    })
    assert.equal(reserved.ok, true)
    assert.equal(reserved.value.approval, 'host')
    assert.deepEqual(reserved.value.tools, ['read'])
    assert.equal(reserved.value.subject.id, 'member-1')
    assert.ok(reserved.value.expiresAt > reserved.value.createdAt)
    const conflict = await service.establish({ sessionId: h.sessionId, consumer: 'team', tools: ['read'] })
    assert.equal(conflict.ok, false)
    assert.equal(conflict.error.code, 'CONFLICT')
    const established = await service.establish({
      sessionId: h.sessionId, consumer: 'team', reservationId: reserved.value.reservationId, tools: ['read'],
    })
    assert.equal(established.ok, true)
    assert.equal(established.value.approval, 'host')
    assert.equal(established.value.subject.id, 'member-1')
    assert.deepEqual(established.value.tools, ['read'])
    const widened = await service.update({ leaseId: established.value.leaseId, expectedRevision: 1, tools: ['bash'] })
    assert.equal(widened.ok, true)
    assert.deepEqual(widened.value.tools, ['bash'])
    assert.equal(widened.value.revision, 2)
    const second = await service.reserve({ sessionId: h.sessionId, consumer: 'team', tools: ['read'] })
    assert.equal(second.ok, false)
    assert.equal(second.error.code, 'CONFLICT')
    const list = await service.list({ consumer: 'team' })
    assert.equal(list.ok, true)
    assert.equal(list.value.length, 1)
    assert.equal(list.value[0].leaseId, established.value.leaseId)
    const status = await service.status({ leaseId: established.value.leaseId })
    assert.equal(status.ok, true)
    assert.equal(status.value.state, 'active')
    const released = await service.release({ leaseId: established.value.leaseId })
    assert.equal(released.ok, true)
    assert.equal(released.value.state, 'closed')
    assert.equal((await service.release({ leaseId: established.value.leaseId })).ok, true)
    assert.equal(h.getRetire(), 1)
  } finally { dispose() }
})

test('unsupported limits/consumer approval and invalid subject/TTL fail closed', async () => {
  const h = harness()
  const { service, dispose } = createGuardSessionService(h.host, h.activation)
  try {
    const limits = await service.reserve({ sessionId: h.sessionId, consumer: 'c', limits: { execute: 'deny' } })
    assert.equal(limits.ok, false)
    assert.equal(limits.error.code, 'UNAVAILABLE')
    const consumer = await service.establish({ sessionId: h.sessionId, consumer: 'c', approval: { kind: 'consumer' } })
    assert.equal(consumer.ok, false)
    assert.equal(consumer.error.code, 'UNAVAILABLE')
    const invalidSubject = await service.reserve({ sessionId: h.sessionId, consumer: 'c', subject: { id: 'x', role: '' } })
    assert.equal(invalidSubject.ok, false)
    assert.equal(invalidSubject.error.code, 'INVALID_REQUEST')
    const invalidTtl = await service.reserve({ sessionId: h.sessionId, consumer: 'c', leaseTtlMs: 1 })
    assert.equal(invalidTtl.ok, false)
    assert.equal(invalidTtl.error.code, 'INVALID_REQUEST')
    const noConsumerList = await service.list({})
    assert.equal(noConsumerList.ok, false)
    assert.equal(noConsumerList.error.code, 'INVALID_REQUEST')
    const missingList = await service.list()
    assert.equal(missingList.ok, false)
    assert.equal(missingList.error.code, 'INVALID_REQUEST')
    const unmanaged = await service.establish({ sessionId: 'unknown', consumer: 'c' })
    assert.equal(unmanaged.ok, false)
    assert.equal(unmanaged.error.code, 'UNAVAILABLE')
  } finally { dispose() }
})

test('a lapsed TTL denies calls, cannot renew, and requires release before re-establishing', async () => {
  const h = harness()
  const { service, dispose } = createGuardSessionService(h.host, h.activation)
  try {
    const lease = await service.establish({ sessionId: h.sessionId, consumer: 'ttl', tools: ['read'], leaseTtlMs: 1_000 })
    assert.equal(lease.ok, true)
    assert.ok(lease.value.expiresAt > 0)
    await new Promise(resolve => setTimeout(resolve, 1_100))
    const expired = await service.status({ leaseId: lease.value.leaseId })
    assert.equal(expired.ok, true)
    assert.equal(expired.value.state, 'expired')
    assert.deepEqual(expired.value.tools, [])
    assert.equal(h.getCeiling()({ agent: { session: { id: h.sessionId } }, name: 'read' }), 'session guard lease expired')
    const renew = await service.renew({ leaseId: lease.value.leaseId })
    assert.equal(renew.ok, false)
    assert.equal(renew.error.code, 'EXPIRED')
    const blocked = await service.establish({ sessionId: h.sessionId, consumer: 'ttl' })
    assert.equal(blocked.ok, false)
    assert.equal(blocked.error.code, 'CONFLICT')
    const released = await service.release({ leaseId: lease.value.leaseId })
    assert.equal(released.ok, true)
    assert.equal(released.value.state, 'closed')
    const fresh = await service.establish({ sessionId: h.sessionId, consumer: 'ttl', tools: ['read'] })
    assert.equal(fresh.ok, true)
  } finally { dispose() }
})

test('a lapsed lease is classified synchronously even when the timer has not run (H1)', async () => {
  const h = harness()
  const { service, dispose } = createGuardSessionService(h.host, h.activation)
  try {
    const lease = await service.establish({ sessionId: h.sessionId, consumer: 'lazy', tools: ['read'], leaseTtlMs: 1_000 })
    assert.equal(lease.ok, true)
    const until = Date.now() + 1_100
    while (Date.now() < until) { /* block the event loop past expiresAt */ }
    assert.equal(h.getCeiling()({ agent: { session: { id: h.sessionId } }, name: 'read' }), 'session guard lease expired')
    const renew = await service.renew({ leaseId: lease.value.leaseId })
    assert.equal(renew.ok, false)
    assert.equal(renew.error.code, 'EXPIRED')
    const status = await service.status({ leaseId: lease.value.leaseId })
    assert.equal(status.value.state, 'expired')
  } finally { dispose() }
})

test('a concurrent close blocks update/renew and does not roll back revision (M1)', async () => {
  const h = harness({ retireDelayMs: 100 })
  const { service, dispose } = createGuardSessionService(h.host, h.activation)
  try {
    const lease = await service.establish({ sessionId: h.sessionId, consumer: 'close-race', tools: ['read'], leaseTtlMs: 60_000 })
    assert.equal(lease.ok, true)
    const closing = service.close({ leaseId: lease.value.leaseId })
    const update = await service.update({ leaseId: lease.value.leaseId, expectedRevision: 1, tools: ['bash'] })
    assert.equal(update.ok, false)
    assert.equal(update.error.code, 'CONFLICT')
    const renew = await service.renew({ leaseId: lease.value.leaseId })
    assert.equal(renew.ok, false)
    assert.equal(renew.error.code, 'CONFLICT')
    const closed = await closing
    assert.equal(closed.ok, true)
    assert.equal(closed.value.state, 'closed')
    assert.equal(closed.value.revision, 2)
    assert.equal(h.getRetire(), 1)
  } finally { dispose() }
})
