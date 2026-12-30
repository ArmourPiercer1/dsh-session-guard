import test from 'node:test'
import assert from 'node:assert/strict'
import { createGuardSessionService, SERVICE_PROTOCOL } from '../../packages/session-guard/src/service.ts'

function harness() {
  const agents = new Map()
  const sessionId = 'session-p5-contract'
  agents.set(sessionId, { session: { id: sessionId } })
  let retireCalls = 0
  let ceiling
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
    async retire(agent) { retireCalls += 1; assert.equal(agent.session.id, sessionId) },
  }
  return { sessionId, host, activation, getRetire: () => retireCalls, getCeiling: () => ceiling }
}

test('P5 protocol v1.1 preserves P2 lease behavior and adds reservation/TTL vocabulary', async () => {
  const h = harness()
  const { service, dispose } = createGuardSessionService(h.host, h.activation)
  try {
    assert.equal(SERVICE_PROTOCOL.major, 1)
    assert.equal(SERVICE_PROTOCOL.minor, 1)
    assert.equal(typeof service.pending, 'undefined')
    const caps = service.capabilities()
    assert.equal(caps.protocol.minor, 1)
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

test('reserve pins a tool ceiling and opaque subject until establish, and release is idempotent', async () => {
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
