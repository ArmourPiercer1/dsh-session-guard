import test from 'node:test'
import assert from 'node:assert/strict'
import { ApprovalBroker, isTerminal } from '../../packages/approval/src/index.ts'

const open = (broker, extra = {}) => {
  const result = broker.open({ sessionId: 'session-1', generation: 1, revision: 1, tool: 'bash', reason: 'run shell', createdAt: 0, deadline: 1_000, ...extra })
  assert.equal(result.ok, true)
  return result.value.request.id
}

test('approval state machine', async t => {
  await t.test('allow-once is consumed once and settled', () => {
    const broker = new ApprovalBroker()
    const id = open(broker, { details: 'cat file' })
    assert.equal(broker.get(id).state, 'pending')
    assert.equal(broker.decide(id, 'allow-once', 10, 'alice').ok, true)
    assert.equal(broker.get(id).state, 'allowed')
    const first = broker.consume(id, 11, 'call-1')
    assert.equal(first.ok, true)
    assert.equal(first.value.sessionId, 'session-1')
    assert.equal(broker.consume(id, 12, 'call-2').ok, false)
    assert.equal(broker.settle(id, 'executed', 13).ok, true)
    assert.equal(broker.get(id).state, 'executed')
    assert.equal(isTerminal('executed'), true)
  })

  await t.test('concurrent consumption has exactly one winner', async () => {
    const broker = new ApprovalBroker()
    const id = open(broker)
    assert.equal(broker.decide(id, 'allow-once', 10).ok, true)
    const results = await Promise.all([
      Promise.resolve().then(() => broker.consume(id, 11, 'a')),
      Promise.resolve().then(() => broker.consume(id, 11, 'b')),
      Promise.resolve().then(() => broker.consume(id, 11, 'c')),
    ])
    assert.equal(results.filter(result => result.ok).length, 1)
  })

  await t.test('request and grant expire; decisions after expiry fail', () => {
    const broker = new ApprovalBroker()
    const id = open(broker, { deadline: 100 })
    broker.sweep(100)
    assert.equal(broker.get(id).state, 'expired')
    assert.equal(broker.decide(id, 'allow-once', 101).ok, false)
    const second = open(broker, { deadline: 200 })
    assert.equal(broker.decide(second, 'allow-once', 120).ok, true)
    broker.sweep(200)
    assert.equal(broker.get(second).state, 'expired')
    assert.equal(broker.consume(second, 201).ok, false)
  })

  await t.test('consumed execution becomes unknown at its execution deadline', () => {
    const broker = new ApprovalBroker()
    const id = open(broker, { deadline: 100, executionWindowMs: 50 })
    assert.equal(broker.decide(id, 'allow-once', 10).ok, true)
    assert.equal(broker.consume(id, 20).ok, true)
    assert.equal(broker.get(id).state, 'consumed')
    broker.sweep(70)
    assert.equal(broker.get(id).state, 'unknown')
    const late = broker.settle(id, 'executed', 71)
    assert.equal(late.ok, false)
    assert.equal(late.error.code, 'WRONG_STATE')
  })

  await t.test('deny, cancel, revoke and duplicate decisions are terminal/refused', () => {
    const broker = new ApprovalBroker()
    const denied = open(broker)
    assert.equal(broker.decide(denied, 'deny', 5).ok, true)
    assert.equal(broker.decide(denied, 'allow-once', 6).ok, false)
    assert.equal(broker.consume(denied, 7).ok, false)
    const cancelled = open(broker)
    assert.equal(broker.decide(cancelled, 'cancel', 5).ok, true)
    assert.equal(broker.get(cancelled).state, 'cancelled')
    const revoked = open(broker)
    assert.equal(broker.decide(revoked, 'allow-once', 5).ok, true)
    assert.equal(broker.revoke(revoked, 6).ok, true)
    assert.equal(broker.consume(revoked, 7).ok, false)
  })

  await t.test('a grant bound to a call cannot be consumed by another call', () => {
    const broker = new ApprovalBroker()
    const id = open(broker, { callId: 'call-a' })
    assert.equal(broker.decide(id, 'allow-once', 10).ok, true)
    const wrong = broker.consume(id, 11, 'call-b')
    assert.equal(wrong.ok, false)
    assert.equal(broker.get(id).state, 'allowed')
    assert.equal(broker.consume(id, 12, 'call-a').ok, true)
  })

  await t.test('audit records the real transition edges', () => {
    const broker = new ApprovalBroker()
    const id = open(broker, { deadline: 100 })
    assert.equal(broker.decide(id, 'allow-once', 10).ok, true)
    assert.equal(broker.consume(id, 11).ok, true)
    assert.equal(broker.settle(id, 'unknown', 12).ok, true)
    const audit = broker.audit().filter(entry => entry.id === id).map(entry => [entry.from, entry.to, entry.action])
    assert.deepEqual(audit, [['pending', 'pending', 'open'], ['pending', 'allowed', 'decide'], ['allowed', 'consumed', 'consume'], ['consumed', 'unknown', 'settle']])
  })
})
