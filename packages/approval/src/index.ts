// Guard approval state machine. It is intentionally independent of the host
// and policy layers: callers open a request, a human/composed answerer decides
// it, the execution path consumes the one-shot grant, and execution settles
// (or becomes unknown). Timestamps are supplied by the caller's clock so the
// transitions can be tested without sleeping.
import { randomUUID } from 'node:crypto'

export type ApprovalRequestId = string
export type ApprovalDecision = 'allow-once' | 'deny' | 'cancel'
export type ApprovalOutcome = 'executed' | 'failed' | 'unknown'
export type ApprovalState =
  | 'pending' | 'allowed' | 'denied' | 'cancelled' | 'expired'
  | 'consumed' | 'executed' | 'failed' | 'unknown'

export type ApprovalOpenInput = Readonly<{
  id?: ApprovalRequestId
  sessionId: string
  generation: number
  revision: number
  tool: string
  callId?: string
  reason: string
  details?: string
  createdAt: number
  deadline: number
  executionWindowMs?: number
}>

export type ApprovalRequest = Readonly<{
  id: ApprovalRequestId
  sessionId: string
  generation: number
  revision: number
  tool: string
  callId?: string
  reason: string
  details?: string
  createdAt: number
  deadline: number
  executionWindowMs: number
}>

export type ApprovalRecord = Readonly<{
  request: ApprovalRequest
  state: ApprovalState
  decision?: ApprovalDecision
  decidedAt?: number
  actor?: string
  consumedAt?: number
  executionDeadline?: number
  settledAt?: number
  outcome?: ApprovalOutcome
  reason?: string
}>

export type ApprovalTransition = Readonly<{
  id: ApprovalRequestId
  from: ApprovalState
  to: ApprovalState
  at: number
  action: 'open' | 'decide' | 'revoke' | 'consume' | 'settle' | 'expire' | 'unknown'
  actor?: string
  detail?: string
}>

export type ApprovalGrant = Readonly<{ id: ApprovalRequestId; sessionId: string; tool: string; callId?: string }>

export type ApprovalConflict = Readonly<{ code: 'UNKNOWN_REQUEST' | 'WRONG_STATE' | 'EXPIRED' | 'EXECUTION_UNKNOWN'; message: string; state?: ApprovalState }>
export type ApprovalResult<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: ApprovalConflict }>

const TERMINAL: ReadonlySet<ApprovalState> = new Set(['denied', 'cancelled', 'expired', 'executed', 'failed', 'unknown'])
const DECISIONS: ReadonlySet<ApprovalDecision> = new Set(['allow-once', 'deny', 'cancel'])
const OUTCOMES: ReadonlySet<ApprovalOutcome> = new Set(['executed', 'failed', 'unknown'])

function failure(code: ApprovalConflict['code'], message: string, state?: ApprovalState): ApprovalConflict {
  return Object.freeze({ code, message, ...(state === undefined ? {} : { state }) })
}

function validInput(input: ApprovalOpenInput): ApprovalRequest {
  if (typeof input !== 'object' || input === null) throw new Error('invalid approval request')
  const string = (value: unknown, name: string) => {
    if (typeof value !== 'string' || value.length === 0 || value.length > 4096) throw new Error(`invalid approval ${name}`)
    return value
  }
  const integer = (value: unknown, name: string, min = 0) => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) throw new Error(`invalid approval ${name}`)
    return value
  }
  const createdAt = integer(input.createdAt, 'createdAt'), deadline = integer(input.deadline, 'deadline')
  if (deadline <= createdAt) throw new Error('invalid approval deadline')
  const executionWindowMs = input.executionWindowMs === undefined ? 30_000 : integer(input.executionWindowMs, 'executionWindowMs', 1)
  const id = input.id === undefined ? randomUUID() : string(input.id, 'id')
  const request: ApprovalRequest = Object.freeze({
    id, sessionId: string(input.sessionId, 'sessionId'), generation: integer(input.generation, 'generation'),
    revision: integer(input.revision, 'revision'), tool: string(input.tool, 'tool'),
    ...(input.callId === undefined ? {} : { callId: string(input.callId, 'callId') }),
    reason: string(input.reason, 'reason'),
    ...(input.details === undefined ? {} : { details: string(input.details, 'details') }),
    createdAt, deadline, executionWindowMs,
  })
  return request
}

export class ApprovalBroker {
  private readonly records = new Map<ApprovalRequestId, ApprovalRecord>()
  private readonly history: ApprovalTransition[] = []
  private readonly limit: number

  constructor(options: { limit?: number } = {}) {
    this.limit = options.limit ?? 10_000
    if (!Number.isSafeInteger(this.limit) || this.limit < 1) throw new Error('invalid approval limit')
  }

  open(input: ApprovalOpenInput): ApprovalResult<ApprovalRecord> {
    const request = validInput(input)
    if (this.records.has(request.id)) return { ok: false, error: failure('WRONG_STATE', 'duplicate request id') }
    if (this.records.size >= this.limit) return { ok: false, error: failure('WRONG_STATE', 'approval capacity reached') }
    const record: ApprovalRecord = { request, state: 'pending' }
    this.records.set(request.id, record)
    this.note(record.request.id, 'pending', 'pending', 'open', request.createdAt)
    return { ok: true, value: record }
  }

  get(id: ApprovalRequestId): ApprovalRecord | undefined { return this.records.get(id) }
  pending(now: number): readonly ApprovalRecord[] {
    const changed = this.sweep(now)
    void changed
    return [...this.records.values()].filter(record => record.state === 'pending')
  }
  audit(): readonly ApprovalTransition[] { return this.history.slice() }

  decide(id: ApprovalRequestId, decision: ApprovalDecision, now: number, actor = 'human'): ApprovalResult<ApprovalRecord> {
    if (!DECISIONS.has(decision)) return { ok: false, error: failure('WRONG_STATE', 'invalid approval decision') }
    const current = this.before(id, now)
    if (!current.ok) return current
    const record = current.value
    if (record.state === 'expired') return { ok: false, error: failure('EXPIRED', 'approval expired', 'expired') }
    if (record.state !== 'pending') return { ok: false, error: failure('WRONG_STATE', 'approval is not pending', record.state) }
    const state: ApprovalState = decision === 'allow-once' ? 'allowed' : decision === 'deny' ? 'denied' : 'cancelled'
    const next: ApprovalRecord = Object.freeze({ ...record, state, decision, decidedAt: now, actor, reason: decision })
    this.records.set(id, next)
    this.note(id, record.state, state, 'decide', now, actor, decision)
    return { ok: true, value: next }
  }

  revoke(id: ApprovalRequestId, now: number, actor = 'human', reason = 'revoked'): ApprovalResult<ApprovalRecord> {
    const current = this.before(id, now)
    if (!current.ok) return current
    const record = current.value
    if (record.state !== 'pending' && record.state !== 'allowed') {
      return { ok: false, error: failure('WRONG_STATE', 'approval cannot be revoked', record.state) }
    }
    const next: ApprovalRecord = Object.freeze({ ...record, state: 'cancelled', actor, reason })
    this.records.set(id, next)
    this.note(id, record.state, 'cancelled', 'revoke', now, actor, reason)
    return { ok: true, value: next }
  }

  consume(id: ApprovalRequestId, now: number, callId?: string): ApprovalResult<ApprovalGrant> {
    const current = this.before(id, now)
    if (!current.ok) return current
    const record = current.value
    if (record.state !== 'allowed') return { ok: false, error: failure('WRONG_STATE', 'approval grant is not available', record.state) }
    if (record.request.callId !== undefined && callId !== record.request.callId) {
      return { ok: false, error: failure('WRONG_STATE', 'approval grant belongs to a different call', record.state) }
    }
    const executionDeadline = now + record.request.executionWindowMs
    const next: ApprovalRecord = Object.freeze({ ...record, state: 'consumed', consumedAt: now, executionDeadline })
    this.records.set(id, next)
    this.note(id, record.state, 'consumed', 'consume', now, undefined, callId ?? '')
    return { ok: true, value: Object.freeze({ id, sessionId: record.request.sessionId, tool: record.request.tool, ...(record.request.callId === undefined ? {} : { callId: record.request.callId }) }) }
  }

  settle(id: ApprovalRequestId, outcome: ApprovalOutcome, now: number): ApprovalResult<ApprovalRecord> {
    if (!OUTCOMES.has(outcome)) return { ok: false, error: failure('WRONG_STATE', 'invalid approval outcome') }
    const current = this.before(id, now)
    if (!current.ok) return current
    const record = current.value
    if (record.state !== 'consumed') return { ok: false, error: failure('WRONG_STATE', 'approval was not consumed', record.state) }
    if (record.executionDeadline !== undefined && now >= record.executionDeadline && outcome !== 'unknown') {
      const expired: ApprovalRecord = Object.freeze({ ...record, state: 'unknown', settledAt: record.executionDeadline, outcome: 'unknown', reason: 'execution deadline passed' })
      this.records.set(id, expired)
      this.note(id, record.state, 'unknown', 'unknown', record.executionDeadline, undefined, 'execution deadline passed')
      return { ok: false, error: failure('EXECUTION_UNKNOWN', 'execution result is unknown', 'unknown') }
    }
    const next: ApprovalRecord = Object.freeze({ ...record, state: outcome, settledAt: now, outcome })
    this.records.set(id, next)
    this.note(id, record.state, outcome, 'settle', now, undefined, outcome)
    return { ok: true, value: next }
  }

  /** Expire pending/allowed grants and mark consumed executions past their deadline unknown. */
  sweep(now: number): readonly ApprovalTransition[] {
    const changes: ApprovalTransition[] = []
    for (const record of [...this.records.values()]) {
      if ((record.state === 'pending' || record.state === 'allowed') && now >= record.request.deadline) {
        const next: ApprovalRecord = Object.freeze({ ...record, state: 'expired', reason: 'deadline passed' })
        this.records.set(record.request.id, next)
        changes.push(this.note(record.request.id, record.state, 'expired', 'expire', record.request.deadline))
      } else if (record.state === 'consumed' && record.executionDeadline !== undefined && now >= record.executionDeadline) {
        const next: ApprovalRecord = Object.freeze({ ...record, state: 'unknown', settledAt: record.executionDeadline, outcome: 'unknown', reason: 'execution result unknown' })
        this.records.set(record.request.id, next)
        changes.push(this.note(record.request.id, record.state, 'unknown', 'unknown', record.executionDeadline, undefined, 'execution deadline passed'))
      }
    }
    return changes
  }

  private before(id: ApprovalRequestId, now: number): ApprovalResult<ApprovalRecord> {
    const record = this.records.get(id)
    if (record === undefined) return { ok: false, error: failure('UNKNOWN_REQUEST', 'approval request not found') }
    this.sweep(now)
    const current = this.records.get(id)
    if (current === undefined) return { ok: false, error: failure('UNKNOWN_REQUEST', 'approval request not found') }
    return { ok: true, value: current }
  }

  private note(id: ApprovalRequestId, from: ApprovalState, to: ApprovalState, action: ApprovalTransition['action'], at: number, actor?: string, detail?: string): ApprovalTransition {
    const transition: ApprovalTransition = Object.freeze({ id, from, to, at, action, ...(actor === undefined ? {} : { actor }), ...(detail === undefined ? {} : { detail }) })
    this.history.push(transition)
    return transition
  }
}

export function isTerminal(state: ApprovalState): boolean { return TERMINAL.has(state) }
