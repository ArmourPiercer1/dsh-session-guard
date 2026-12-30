// Consumer-facing session service. Guard remains the sole execution owner.
// P2 consumers get lease/tool-ceiling/revoke/close. P5 adds optional protocol
// v1.1 fields for opaque subject labels, reservations and lease TTLs while
// keeping the P2 calls and responses behavior-compatible.
import { randomUUID } from 'node:crypto'
import type { Agent, Host } from '@dsh-session-guard/dsh-adapter'
import type { GuardHostActivation } from './index.ts'

export const SERVICE_PROTOCOL = Object.freeze({ name: 'dsh-session-guard', major: 1, minor: 1 })
export const SERVICE_TOOLS = Object.freeze(['read', 'write', 'edit', 'grep', 'glob', 'bash', 'web_search', 'web_fetch'] as const)
const KNOWN_TOOLS: ReadonlySet<string> = new Set(SERVICE_TOOLS)
const RESERVATION_WINDOW_MS = 5 * 60_000
const MIN_LEASE_TTL_MS = 1_000
const MAX_LEASE_TTL_MS = 24 * 60 * 60_000

export type GuardServiceErrorCode =
  | 'INVALID_REQUEST' | 'NOT_FOUND' | 'UNAVAILABLE' | 'CONFLICT' | 'REVISION_CONFLICT' | 'CLOSED' | 'EXPIRED'
export type GuardServiceError = Readonly<{ code: GuardServiceErrorCode; message: string; currentRevision?: number }>
export type GuardServiceResult<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: GuardServiceError }>
export type GuardConsumerSubject = Readonly<{ id: string; role?: string; team?: string }>
export type GuardLeaseLimits = Readonly<{
  read?: Readonly<{ allow?: readonly string[]; ask?: readonly string[]; deny?: readonly string[]; default?: 'deny' }>
  write?: Readonly<{ allow?: readonly string[]; ask?: readonly string[]; deny?: readonly string[]; default?: 'deny' }>
  execute?: 'allow' | 'ask' | 'deny'
  web?: 'allow' | 'ask' | 'deny'
}>
export type GuardApprovalTarget = Readonly<{ kind: 'host' }> | Readonly<{ kind: 'consumer' }>
export type GuardLeaseView = Readonly<{
  leaseId: string; sessionId: string; consumer: string; tools: readonly string[];
  revision: number; state: 'active' | 'revoked' | 'closed' | 'expired';
  subject?: GuardConsumerSubject; approval?: 'host'; expiresAt?: number;
}>
export type GuardReserveRequest = Readonly<{
  sessionId: string; consumer: string; tools?: readonly string[];
  limits?: GuardLeaseLimits; subject?: GuardConsumerSubject; approval?: GuardApprovalTarget; leaseTtlMs?: number;
}>
export type GuardLeaseRequest = GuardReserveRequest & Readonly<{ reservationId?: string }>
export type GuardReservationView = Readonly<{
  reservationId: string; sessionId: string; consumer: string; tools?: readonly string[];
  subject?: GuardConsumerSubject; approval: 'host'; leaseTtlMs?: number; createdAt: number; expiresAt: number;
}>
export type GuardLeaseUpdate = Readonly<{ leaseId: string; expectedRevision: number; tools: readonly string[] }>
export type GuardLeaseRef = Readonly<{ leaseId: string }>
export type GuardPendingAsk = Readonly<{
  askId: string; leaseId: string; sessionId: string; consumer: string; subject?: GuardConsumerSubject
  tool: string; summary: string; effects: readonly string[]
  callId?: string; createdAt: number; deadline: number
  state: 'pending' | 'allowed' | 'denied' | 'expired' | 'consumed' | 'unknown'
}>
export type GuardDecision = Readonly<{
  leaseId: string; askId: string; expectedRevision: number
  decision: 'allow-once' | 'deny' | 'cancel'; reviewer?: string
}>
export type GuardSessionService = Readonly<{
  protocol: typeof SERVICE_PROTOCOL
  capabilities(): Readonly<{
    protocol: typeof SERVICE_PROTOCOL; tools: readonly string[]; backends: readonly string[]; features: readonly string[]
    transport: 'in-process'; visibility: 'deny-only'; approval: 'host'; limitsVersion?: 1
  }>
  establish(request: GuardLeaseRequest): Promise<GuardServiceResult<GuardLeaseView>>
  update(request: GuardLeaseUpdate): Promise<GuardServiceResult<GuardLeaseView>>
  revoke(request: GuardLeaseRef): Promise<GuardServiceResult<GuardLeaseView>>
  close(request: GuardLeaseRef): Promise<GuardServiceResult<GuardLeaseView>>
  reserve?(request: GuardReserveRequest): Promise<GuardServiceResult<GuardReservationView>>
  release?(request: GuardLeaseRef): Promise<GuardServiceResult<GuardLeaseView>>
  renew?(request: GuardLeaseRef): Promise<GuardServiceResult<GuardLeaseView>>
  status?(request: GuardLeaseRef): Promise<GuardServiceResult<GuardLeaseView>>
  list?(request?: Readonly<{ consumer?: string }>): Promise<GuardServiceResult<readonly GuardLeaseView[]>>
  pending?(request?: Readonly<{ leaseId?: string; sessionId?: string }>): Promise<GuardServiceResult<readonly GuardPendingAsk[]>>
  decide?(request: GuardDecision): Promise<GuardServiceResult<GuardPendingAsk>>
  subscribe?(request: Readonly<{ consumer?: string; listener: (snapshot: readonly GuardPendingAsk[]) => void }>): () => void
}>
type LeaseRecord = {
  leaseId: string; sessionId: string; consumer: string; tools: readonly string[] | undefined;
  revision: number; state: 'active' | 'revoked' | 'closed' | 'expired'
  subject?: GuardConsumerSubject; approval: 'host'; leaseTtlMs?: number; expiresAt?: number;
}
type ReservationRecord = {
  reservationId: string; sessionId: string; consumer: string; tools: readonly string[] | undefined;
  subject?: GuardConsumerSubject; approval: 'host'; leaseTtlMs?: number; createdAt: number; expiresAt: number;
}

function fail(code: GuardServiceErrorCode, message: string, currentRevision?: number): GuardServiceResult<never> {
  return { ok: false, error: { code, message, ...(currentRevision === undefined ? {} : { currentRevision }) } }
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function validText(value: unknown, max = 256): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value)
}
function validTools(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > SERVICE_TOOLS.length) return undefined
  const seen = new Set<string>()
  for (const tool of value) {
    if (typeof tool !== 'string' || !KNOWN_TOOLS.has(tool) || seen.has(tool)) return undefined
    seen.add(tool)
  }
  return Object.freeze([...seen].sort())
}
function validSubject(value: unknown): { ok: true; value?: GuardConsumerSubject } | { ok: false } {
  if (value === undefined) return { ok: true }
  if (!record(value)) return { ok: false }
  const allowed = new Set(['id', 'role', 'team'])
  if (Object.keys(value).some(key => !allowed.has(key))) return { ok: false }
  if (!validText(value.id, 128)) return { ok: false }
  if (value.role !== undefined && !validText(value.role, 64)) return { ok: false }
  if (value.team !== undefined && !validText(value.team, 128)) return { ok: false }
  return { ok: true, value: Object.freeze({
    id: value.id,
    ...(value.role === undefined ? {} : { role: value.role }),
    ...(value.team === undefined ? {} : { team: value.team }),
  }) }
}
function validApproval(value: unknown): { ok: true; value: GuardApprovalTarget } | { ok: false } {
  if (value === undefined) return { ok: true, value: Object.freeze({ kind: 'host' }) }
  if (!record(value) || Object.keys(value).some(key => key !== 'kind')) return { ok: false }
  if (value.kind === 'host') return { ok: true, value: Object.freeze({ kind: 'host' }) }
  if (value.kind === 'consumer') return { ok: true, value: Object.freeze({ kind: 'consumer' }) }
  return { ok: false }
}
function validTtl(value: unknown): { ok: true; value?: number } | { ok: false } {
  if (value === undefined) return { ok: true }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < MIN_LEASE_TTL_MS || value > MAX_LEASE_TTL_MS) return { ok: false }
  return { ok: true, value }
}
function view(record: LeaseRecord): GuardLeaseView {
  return Object.freeze({
    leaseId: record.leaseId, sessionId: record.sessionId, consumer: record.consumer,
    tools: record.tools === undefined ? SERVICE_TOOLS : record.tools.slice(), revision: record.revision, state: record.state,
    approval: record.approval,
    ...(record.subject === undefined ? {} : { subject: record.subject }),
    ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
  })
}
function reservationView(record: ReservationRecord): GuardReservationView {
  return Object.freeze({
    reservationId: record.reservationId, sessionId: record.sessionId, consumer: record.consumer,
    ...(record.tools === undefined ? {} : { tools: record.tools.slice() }), approval: record.approval,
    ...(record.subject === undefined ? {} : { subject: record.subject }),
    ...(record.leaseTtlMs === undefined ? {} : { leaseTtlMs: record.leaseTtlMs }),
    createdAt: record.createdAt, expiresAt: record.expiresAt,
  })
}

export function createGuardSessionService(host: Host, activation: GuardHostActivation): Readonly<{
  service: GuardSessionService; dispose(): void
}> {
  const leases = new Map<string, LeaseRecord>()
  const reservations = new Map<string, ReservationRecord>()
  const bySession = new Map<string, string>()
  const reservationBySession = new Map<string, string>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const reservationTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const closing = new Set<string>()
  const clearTimer = (leaseId: string): void => {
    const timer = timers.get(leaseId)
    if (timer !== undefined) { clearTimeout(timer); timers.delete(leaseId) }
  }
  const clearReservationTimer = (reservationId: string): void => {
    const timer = reservationTimers.get(reservationId)
    if (timer !== undefined) { clearTimeout(timer); reservationTimers.delete(reservationId) }
  }
  const dropReservation = (reservationId: string): void => {
    const reservation = reservations.get(reservationId)
    clearReservationTimer(reservationId)
    reservations.delete(reservationId)
    if (reservation !== undefined && reservationBySession.get(reservation.sessionId) === reservationId) reservationBySession.delete(reservation.sessionId)
  }
  const retire = async (sessionId: string): Promise<void> => {
    const agent = host.agents.get(sessionId)
    if (agent !== undefined) await activation.retire(agent)
  }
  const overdue = (record: LeaseRecord): boolean =>
    record.state === 'active' && record.expiresAt !== undefined && record.expiresAt <= Date.now()
  const expire = (leaseId: string): void => {
    const record = leases.get(leaseId)
    if (record === undefined || record.state !== 'active' || closing.has(leaseId) || !overdue(record)) return
    const next: LeaseRecord = { ...record, state: 'expired', tools: Object.freeze([]), revision: record.revision + 1 }
    leases.set(leaseId, next)
    clearTimer(leaseId)
    void retire(record.sessionId).catch(() => {})
  }
  // Timers are only a background retirement convenience. Every read/execute
  // path must classify a lapsed lease synchronously, even if the event loop
  // was blocked and the timer has not run yet.
  const syncExpiry = (record: LeaseRecord): LeaseRecord => {
    if (closing.has(record.leaseId)) return leases.get(record.leaseId) ?? record
    if (overdue(record)) expire(record.leaseId)
    return leases.get(record.leaseId) ?? record
  }
  const scheduleLease = (record: LeaseRecord): void => {
    clearTimer(record.leaseId)
    if (record.state !== 'active' || record.expiresAt === undefined || closing.has(record.leaseId)) return
    const timer = setTimeout(() => expire(record.leaseId), Math.max(0, record.expiresAt - Date.now()))
    timer.unref?.()
    timers.set(record.leaseId, timer)
  }
  const remains = (sessionId: string, reservationId: string): void => {
    const reservation = reservations.get(reservationId)
    if (reservation === undefined) return
    const timer = setTimeout(() => dropReservation(reservationId), Math.max(0, reservation.expiresAt - Date.now()))
    timer.unref?.()
    reservationTimers.set(reservationId, timer)
  }
  // The Guard reader already owns the controlled tools. This second guard is
  // the consumer ceiling: it can only deny a call the owned reader would allow.
  const stopCeiling = host.tools.guard((exec): string | undefined => {
    const sessionId = exec.agent?.session?.id
    if (!sessionId) return undefined
    const id = bySession.get(sessionId)
    if (id === undefined) return undefined
    const initial = leases.get(id)
    if (initial === undefined) return undefined
    if (closing.has(initial.leaseId)) return 'session guard lease closing'
    const lease = syncExpiry(initial)
    if (lease.state === 'revoked') return 'session guard lease revoked'
    if (lease.state === 'closed') return 'session guard lease closed'
    if (lease.state === 'expired') return 'session guard lease expired'
    if (lease.state !== 'active') return 'session guard lease is not active'
    if (lease.tools === undefined || lease.tools.includes(exec.name)) return undefined
    return `session guard lease does not include tool ${exec.name}`
  })
  const sessionOf = (request: unknown): { leaseId: string } | undefined => {
    if (typeof request !== 'object' || request === null || Array.isArray(request)) return undefined
    const value = request as Partial<GuardLeaseRef>
    if (!validText(value.leaseId, 128)) return undefined
    return { leaseId: value.leaseId }
  }
  const unsupported = (request: GuardReserveRequest): GuardServiceResult<never> | undefined => {
    if ((request as { limits?: unknown }).limits !== undefined) return fail('UNAVAILABLE', 'consumer path/effect limits require protocol implementation after the P5 contract stage')
    return undefined
  }
  const priorConflict = (sessionId: string): GuardServiceResult<never> | undefined => {
    const pendingReservation = reservationBySession.get(sessionId)
    if (pendingReservation !== undefined) {
      const reservation = reservations.get(pendingReservation)
      if (reservation !== undefined && reservation.expiresAt <= Date.now()) dropReservation(pendingReservation)
    }
    const priorId = bySession.get(sessionId)
    if (priorId !== undefined) {
      const found = leases.get(priorId)
      if (found !== undefined) {
        const prior = syncExpiry(found)
        if (prior.state !== 'closed') {
          if (prior.state === 'revoked') return fail('CONFLICT', 'close the revoked consumer lease before establishing a new one')
          if (prior.state === 'expired') return fail('CONFLICT', 'release or close the expired consumer lease before establishing a new one')
          return fail('CONFLICT', closing.has(prior.leaseId)
            ? 'the session consumer lease is closing'
            : 'the session already has an active consumer lease')
        }
      }
    }
    if (reservationBySession.has(sessionId)) return fail('CONFLICT', 'the session has a pending consumer reservation')
    return undefined
  }
  const closeLease = async (request: GuardLeaseRef): Promise<GuardServiceResult<GuardLeaseView>> => {
    const ref = sessionOf(request)
    if (ref === undefined) return fail('INVALID_REQUEST', 'leaseId is required')
    const record = leases.get(ref.leaseId)
    if (record === undefined) return fail('NOT_FOUND', 'consumer lease not found')
    if (record.state === 'closed') return { ok: true, value: view(record) }
    if (closing.has(record.leaseId)) return fail('CONFLICT', 'consumer lease is closing')
    closing.add(record.leaseId)
    clearTimer(record.leaseId)
    try { await retire(record.sessionId) } catch (error) {
      closing.delete(record.leaseId)
      const current = leases.get(record.leaseId) ?? record
      scheduleLease(current)
      return fail('UNAVAILABLE', `could not close Guard activation: ${error instanceof Error ? error.message : String(error)}`)
    }
    const current = leases.get(record.leaseId) ?? record
    closing.delete(record.leaseId)
    const next: LeaseRecord = { ...current, tools: [], state: 'closed', revision: current.revision + 1, leaseTtlMs: undefined, expiresAt: undefined }
    leases.set(record.leaseId, next)
    return { ok: true, value: view(next) }
  }
  const service: GuardSessionService = {
    protocol: SERVICE_PROTOCOL,
    capabilities: () => Object.freeze({
      protocol: SERVICE_PROTOCOL, tools: SERVICE_TOOLS, backends: ['landlock', 'bwrap'],
      features: ['lease', 'tool-ceiling', 'revision', 'revoke', 'close', 'reserve', 'status', 'list', 'lease-ttl', 'renew', 'release'],
      transport: 'in-process', visibility: 'deny-only', approval: 'host',
    }),
    async reserve(request) {
      if (!record(request)) return fail('INVALID_REQUEST', 'reserve request must be an object')
      const body = request as Partial<GuardReserveRequest>
      if (!validText(body.sessionId, 256) || !validText(body.consumer)) return fail('INVALID_REQUEST', 'sessionId and consumer are required strings')
      const tools = validTools(body.tools)
      if (body.tools !== undefined && tools === undefined) return fail('INVALID_REQUEST', 'tools must be a duplicate-free subset of supported Guard tools')
      const subject = validSubject(body.subject)
      if (!subject.ok) return fail('INVALID_REQUEST', 'subject must be an object with opaque bounded id and optional role/team strings')
      const approval = validApproval(body.approval)
      if (!approval.ok) return fail('INVALID_REQUEST', 'approval must be {kind:"host"} or {kind:"consumer"}')
      if (approval.value.kind === 'consumer') return fail('UNAVAILABLE', 'consumer approval is not implemented by this protocol minor')
      const ttl = validTtl(body.leaseTtlMs)
      if (!ttl.ok) return fail('INVALID_REQUEST', `leaseTtlMs must be an integer in [${MIN_LEASE_TTL_MS}, ${MAX_LEASE_TTL_MS}]`)
      const unsupportedRequest = unsupported(body as GuardReserveRequest)
      if (unsupportedRequest !== undefined) return unsupportedRequest
      const prior = priorConflict(body.sessionId)
      if (prior !== undefined) return prior
      const reservationId = randomUUID()
      const createdAt = Date.now()
      const recordValue: ReservationRecord = {
        reservationId, sessionId: body.sessionId, consumer: body.consumer,
        tools: tools ?? undefined, approval: 'host',
        ...(subject.value === undefined ? {} : { subject: subject.value }),
        ...(ttl.value === undefined ? {} : { leaseTtlMs: ttl.value }),
        createdAt, expiresAt: createdAt + RESERVATION_WINDOW_MS,
      }
      reservations.set(reservationId, recordValue)
      reservationBySession.set(body.sessionId, reservationId)
      remains(body.sessionId, reservationId)
      return { ok: true, value: reservationView(recordValue) }
    },
    async establish(request) {
      if (!record(request)) return fail('INVALID_REQUEST', 'establish request must be an object')
      const body = request as Partial<GuardLeaseRequest>
      if (!validText(body.sessionId, 256) || !validText(body.consumer)) return fail('INVALID_REQUEST', 'sessionId and consumer are required strings')
      const requestedTools = validTools(body.tools)
      if (body.tools !== undefined && requestedTools === undefined) return fail('INVALID_REQUEST', 'tools must be a duplicate-free subset of supported Guard tools')
      const subject = validSubject(body.subject)
      if (!subject.ok) return fail('INVALID_REQUEST', 'subject must be an object with opaque bounded id and optional role/team strings')
      const approval = validApproval(body.approval)
      if (!approval.ok) return fail('INVALID_REQUEST', 'approval must be {kind:"host"} or {kind:"consumer"}')
      if (approval.value.kind === 'consumer') return fail('UNAVAILABLE', 'consumer approval is not implemented by this protocol minor')
      const ttl = validTtl(body.leaseTtlMs)
      if (!ttl.ok) return fail('INVALID_REQUEST', `leaseTtlMs must be an integer in [${MIN_LEASE_TTL_MS}, ${MAX_LEASE_TTL_MS}]`)
      const unsupportedRequest = unsupported(body as GuardLeaseRequest)
      if (unsupportedRequest !== undefined) return unsupportedRequest
      const reservationId = body.reservationId
      if (reservationId !== undefined && !validText(reservationId, 128)) return fail('INVALID_REQUEST', 'reservationId must be a bounded string')
      const reserved = reservationId === undefined ? undefined : reservations.get(reservationId)
      if (reserved !== undefined && reserved.expiresAt <= Date.now()) {
        dropReservation(reservationId as string)
        return fail('NOT_FOUND', 'consumer reservation not found or expired')
      }
      if (reservationId !== undefined && reserved === undefined) return fail('NOT_FOUND', 'consumer reservation not found or expired')
      if (reserved !== undefined) {
        if (reserved.sessionId !== body.sessionId || reserved.consumer !== body.consumer) return fail('CONFLICT', 'consumer reservation does not match this session and consumer')
        if (reserved.subject !== undefined && subject.value !== undefined
          && (reserved.subject.id !== subject.value.id || reserved.subject.role !== subject.value.role || reserved.subject.team !== subject.value.team)) {
          return fail('CONFLICT', 'subject cannot change a reservation')
        }
        if (requestedTools !== undefined) {
          const allowed = reserved.tools
          if (allowed !== undefined && requestedTools.some(tool => !allowed.includes(tool))) return fail('CONFLICT', 'tools cannot widen the reserved ceiling')
          if (allowed === undefined && requestedTools.length > SERVICE_TOOLS.length) return fail('INVALID_REQUEST', 'tools are invalid')
        }
        if (ttl.value !== undefined && reserved.leaseTtlMs !== undefined && ttl.value !== reserved.leaseTtlMs) return fail('CONFLICT', 'leaseTtlMs cannot change a reservation')
      } else {
        const pending = reservationBySession.get(body.sessionId)
        if (pending !== undefined) return fail('CONFLICT', 'establish must consume the pending consumer reservation')
        const prior = priorConflict(body.sessionId)
        if (prior !== undefined) return prior
      }
      const agent = host.agents.get(body.sessionId)
      if (agent === undefined) return fail('UNAVAILABLE', 'the host session is not registered')
      let inspected
      try { inspected = activation.inspect(body.sessionId) } catch (error) {
        return fail('UNAVAILABLE', `the session is not a Guard-managed session: ${error instanceof Error ? error.message : String(error)}`)
      }
      if (!inspected.trusted) return fail('UNAVAILABLE', 'the Guard session is not trusted yet')
      if (reservationId === undefined) {
        const prior = priorConflict(body.sessionId)
        if (prior !== undefined) return prior
      }
      const tools = requestedTools ?? reserved?.tools
      const effectiveTtl = ttl.value ?? reserved?.leaseTtlMs
      const effectiveSubject = subject.value ?? reserved?.subject
      const leaseId = randomUUID()
      const recordValue: LeaseRecord = {
        leaseId, sessionId: body.sessionId, consumer: body.consumer, tools: tools ?? undefined,
        revision: 1, state: 'active', approval: 'host',
        ...(effectiveSubject === undefined ? {} : { subject: effectiveSubject }),
        ...(effectiveTtl === undefined ? {} : { leaseTtlMs: effectiveTtl, expiresAt: Date.now() + effectiveTtl }),
      }
      leases.set(leaseId, recordValue); bySession.set(body.sessionId, leaseId)
      if (reservationId !== undefined) dropReservation(reservationId)
      scheduleLease(recordValue)
      return { ok: true, value: view(recordValue) }
    },
    async update(request) {
      if (!record(request)) return fail('INVALID_REQUEST', 'update request must be an object')
      const { leaseId, expectedRevision, tools } = request as Partial<GuardLeaseUpdate>
      if (!validText(leaseId, 128) || typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) return fail('INVALID_REQUEST', 'leaseId and expectedRevision are required')
      const parsed = validTools(tools)
      if (parsed === undefined || request.tools === undefined) return fail('INVALID_REQUEST', 'tools must be a duplicate-free subset of supported Guard tools')
      const found = leases.get(leaseId)
      if (found === undefined) return fail('NOT_FOUND', 'consumer lease not found')
      if (closing.has(leaseId)) return fail('CONFLICT', 'consumer lease is closing')
      const recordValue = syncExpiry(found)
      if (recordValue.state === 'closed') return fail('CLOSED', 'consumer lease is closed')
      if (recordValue.state === 'revoked') return fail('CONFLICT', 'consumer lease was revoked')
      if (recordValue.state === 'expired') return fail('EXPIRED', 'consumer lease expired')
      if (recordValue.revision !== expectedRevision) return fail('REVISION_CONFLICT', 'permission revision changed', recordValue.revision)
      const next: LeaseRecord = { ...recordValue, tools: parsed, revision: recordValue.revision + 1 }
      leases.set(leaseId, next)
      return { ok: true, value: view(next) }
    },
    async revoke(request) {
      const ref = sessionOf(request)
      if (ref === undefined) return fail('INVALID_REQUEST', 'leaseId is required')
      const found = leases.get(ref.leaseId)
      if (found === undefined) return fail('NOT_FOUND', 'consumer lease not found')
      if (closing.has(ref.leaseId)) return fail('CONFLICT', 'consumer lease is closing')
      const recordValue = syncExpiry(found)
      if (recordValue.state === 'closed') return fail('CLOSED', 'consumer lease is closed')
      if (recordValue.state === 'revoked' || recordValue.state === 'expired') return { ok: true, value: view(recordValue) }
      clearTimer(recordValue.leaseId)
      const next: LeaseRecord = { ...recordValue, tools: [], state: 'revoked', revision: recordValue.revision + 1 }
      leases.set(recordValue.leaseId, next)
      return { ok: true, value: view(next) }
    },
    async close(request) { return closeLease(request) },
    async release(request) { return closeLease(request) },
    async renew(request) {
      const ref = sessionOf(request)
      if (ref === undefined) return fail('INVALID_REQUEST', 'leaseId is required')
      const found = leases.get(ref.leaseId)
      if (found === undefined) return fail('NOT_FOUND', 'consumer lease not found')
      if (closing.has(ref.leaseId)) return fail('CONFLICT', 'consumer lease is closing')
      const recordValue = syncExpiry(found)
      if (recordValue.state === 'closed') return fail('CLOSED', 'consumer lease is closed')
      if (recordValue.state === 'revoked') return fail('CONFLICT', 'consumer lease was revoked')
      if (recordValue.state === 'expired') return fail('EXPIRED', 'consumer lease expired')
      if (recordValue.leaseTtlMs === undefined) return fail('INVALID_REQUEST', 'lease has no renewal TTL')
      const next: LeaseRecord = { ...recordValue, expiresAt: Date.now() + recordValue.leaseTtlMs }
      leases.set(recordValue.leaseId, next)
      scheduleLease(next)
      return { ok: true, value: view(next) }
    },
    async status(request) {
      const ref = sessionOf(request)
      if (ref === undefined) return fail('INVALID_REQUEST', 'leaseId is required')
      const recordValue = leases.get(ref.leaseId)
      if (recordValue === undefined) return fail('NOT_FOUND', 'consumer lease not found')
      return { ok: true, value: view(syncExpiry(recordValue)) }
    },
    async list(request) {
      if (!record(request)) return fail('INVALID_REQUEST', 'list request must be an object with the calling consumer')
      const consumer = (request as { consumer?: unknown }).consumer
      if (!validText(consumer)) return fail('INVALID_REQUEST', 'consumer must be a bounded string')
      const values = [...leases.values()].filter(item => item.consumer === consumer).map(item => view(syncExpiry(item)))
      return { ok: true, value: Object.freeze(values) }
    },
  }
  return Object.freeze({
    service: Object.freeze(service),
    dispose() {
      try { stopCeiling() } catch {}
      for (const timer of timers.values()) clearTimeout(timer)
      for (const timer of reservationTimers.values()) clearTimeout(timer)
      timers.clear(); reservationTimers.clear(); closing.clear(); reservations.clear(); reservationBySession.clear(); leases.clear(); bySession.clear()
    },
  })
}
