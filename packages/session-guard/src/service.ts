// Consumer-facing session service. Guard remains the sole execution owner.
// P2 consumers get lease/tool-ceiling/revoke/close. P5 adds optional protocol
// v1.1 fields for opaque subject labels, reservations and lease TTLs while
// keeping the P2 calls and responses behavior-compatible.
import { randomUUID } from 'node:crypto'
import type { Agent, Host, HostScope } from '@dsh-session-guard/dsh-adapter'
import {
  COLLABORATION_PROTOCOL, COLLABORATION_VERSION, MANAGED_PRESET_ID,
  type ManagedResolver,
} from '@dsh-session-guard/dsh-adapter'
import type { GuardHostActivation } from './index.ts'

export const SERVICE_PROTOCOL = Object.freeze({ name: 'dsh-session-guard', major: 1, minor: 2 })
export const SERVICE_TOOLS = Object.freeze(['read', 'write', 'edit', 'grep', 'glob', 'bash', 'web_search', 'web_fetch'] as const)
const KNOWN_TOOLS: ReadonlySet<string> = new Set(SERVICE_TOOLS)
const RESERVATION_WINDOW_MS = 5 * 60_000
const MIN_LEASE_TTL_MS = 1_000
const MAX_LEASE_TTL_MS = 24 * 60 * 60_000
const COLLABORATION_NAMES = /^(team_[a-z0-9_]+|wait_agent)$/

export type GuardServiceErrorCode =
  | 'INVALID_REQUEST' | 'NOT_FOUND' | 'UNAVAILABLE' | 'CONFLICT' | 'REVISION_CONFLICT' | 'CLOSED' | 'EXPIRED'
  | 'GENERATION_CONFLICT' | 'BINDING_NOT_FOUND'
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
export type GuardCollaborationTool = Readonly<{
  name: string
  definition: object
  effect: 'collaboration'
}>
export type GuardCollaborationSetView = Readonly<{ setId: string; tools: readonly string[] }>
export type GuardCollaborationReleaseView = Readonly<{ setId: string; releasedBindings: readonly string[] }>
export type GuardManagedBindingState = 'active' | 'released' | 'expired'
export type GuardManagedBindingView = Readonly<{
  bindingId: string; sessionId: string; setId: string; presetId: string
  instanceId: string; generation: number; teamId: string; memberId: string; role: string
  allowedTools: readonly string[]; revision: number; state: GuardManagedBindingState
  leaseId?: string; ttlMs?: number; expiresAt?: number
}>
export type GuardManagedBindRequest = Readonly<{
  version: 1; setId: string; agent: Agent
  presetId: string; sessionId: string; hostId?: string
  instanceId: string; generation: number; teamId: string; memberId: string; role: string
  allowedTools: readonly string[]; ttlMs?: number
}>
export type GuardManagedUpdateRequest = Readonly<{
  leaseId?: string; bindingId: string; expectedRevision: number
  generation?: number; role?: string; allowedTools?: readonly string[]
  ttlMs?: number | null
}>
export type GuardManagedRef = Readonly<{ bindingId: string }>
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
  list?(request: Readonly<{ consumer: string }>): Promise<GuardServiceResult<readonly GuardLeaseView[]>>
  pending?(request?: Readonly<{ leaseId?: string; sessionId?: string }>): Promise<GuardServiceResult<readonly GuardPendingAsk[]>>
  decide?(request: GuardDecision): Promise<GuardServiceResult<GuardPendingAsk>>
  subscribe?(request: Readonly<{ consumer?: string; listener: (snapshot: readonly GuardPendingAsk[]) => void }>): () => void
  registerCollaborationSet(request: Readonly<{
    version: 1; protocol: string; tools: readonly GuardCollaborationTool[]
  }>): Promise<GuardServiceResult<GuardCollaborationSetView>>
  releaseCollaborationSet(request: Readonly<{ setId: string }>): Promise<GuardServiceResult<GuardCollaborationReleaseView>>
  bindManagedSession(request: GuardManagedBindRequest): Promise<GuardServiceResult<GuardManagedBindingView>>
  updateManagedSession(request: GuardManagedUpdateRequest): Promise<GuardServiceResult<GuardManagedBindingView>>
  renewManagedSession(request: GuardManagedRef): Promise<GuardServiceResult<GuardManagedBindingView>>
  releaseManagedSession(request: GuardManagedRef): Promise<GuardServiceResult<GuardManagedBindingView>>
  statusManagedSession(request: GuardManagedRef): Promise<GuardServiceResult<GuardManagedBindingView>>
}>
type LeaseRecord = {
  leaseId: string; sessionId: string; consumer: string; tools: readonly string[] | undefined;
  revision: number; state: 'active' | 'revoked' | 'closed' | 'expired'
  subject?: GuardConsumerSubject; approval: 'host'; leaseTtlMs?: number; expiresAt?: number; deadline?: number;
  managedBindingId?: string
}
type ReservationRecord = {
  reservationId: string; sessionId: string; consumer: string; tools: readonly string[] | undefined;
  subject?: GuardConsumerSubject; approval: 'host'; leaseTtlMs?: number; createdAt: number; expiresAt: number; deadline: number;
}
type CollaborationSetRecord = Readonly<{
  setId: string; tools: ReadonlyMap<string, object>; names: readonly string[]
}>
type ManagedToolRegistration = Readonly<{ definition: object; dispose: () => void }>
type ManagedBindingRecord = {
  bindingId: string; sessionId: string; setId: string; presetId: string
  instanceId: string; generation: number; teamId: string; memberId: string; role: string
  allowedTools: readonly string[]; revision: number; state: GuardManagedBindingState
  agent: Agent; registered: ReadonlyMap<string, ManagedToolRegistration>
  ttlMs?: number; deadline?: number; expiresAt?: number
}

export type GuardSessionServiceOptions = Readonly<{
  presetId?: string
  clock?: Readonly<{ now(): number; wall(): number }>
  schedule?: (callback: () => void, delayMs: number) => Readonly<{ cancel(): void }>
  managed?: Readonly<{ resolver: ManagedResolver }>
}>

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
function managedView(record: ManagedBindingRecord, leaseId?: string): GuardManagedBindingView {
  return Object.freeze({
    bindingId: record.bindingId, sessionId: record.sessionId, setId: record.setId, presetId: record.presetId,
    instanceId: record.instanceId, generation: record.generation, teamId: record.teamId, memberId: record.memberId,
    role: record.role, allowedTools: Object.freeze(record.allowedTools.slice()),
    revision: record.revision, state: record.state,
    ...(leaseId === undefined ? {} : { leaseId }),
    ...(record.ttlMs === undefined ? {} : { ttlMs: record.ttlMs }),
    ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
  })
}
function validBoundedText(value: unknown, max = 128): value is string {
  return validText(value, max)
}
function validGeneration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
function validToolList(value: unknown, allowed: ReadonlySet<string>): readonly string[] | undefined {
  if (!Array.isArray(value) || value.length > allowed.size) return undefined
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string' || !allowed.has(item) || seen.has(item)) return undefined
    seen.add(item)
  }
  return Object.freeze([...seen].sort())
}
function validCollaborationTools(value: unknown): ReadonlyMap<string, object> | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) return undefined
  const tools = new Map<string, object>()
  for (const item of value) {
    if (!record(item)) return undefined
    const keys = Object.keys(item)
    if (keys.some(key => !['name', 'definition', 'effect'].includes(key))) return undefined
    const { name, definition, effect } = item
    if (typeof name !== 'string' || !COLLABORATION_NAMES.test(name) || (KNOWN_TOOLS as ReadonlySet<string>).has(name)) return undefined
    if (effect !== 'collaboration') return undefined
    if (!record(definition) && typeof definition !== 'function') return undefined
    const actual = (definition as { name?: unknown }).name
    if (actual !== name || typeof (definition as { execute?: unknown }).execute !== 'function') return undefined
    if (tools.has(name)) return undefined
    tools.set(name, definition as object)
  }
  return tools
}

export function createGuardSessionService(host: Host, activation: GuardHostActivation, options: GuardSessionServiceOptions = {}): Readonly<{
  service: GuardSessionService; managed: ManagedResolver; dispose(): void
}> {
  const now = options.clock?.now ?? (() => performance.now())
  const wall = options.clock?.wall ?? (() => Date.now())
  const schedule = options.schedule ?? ((callback: () => void, delayMs: number) => {
    const handle = setTimeout(callback, delayMs)
    handle.unref?.()
    return Object.freeze({ cancel: () => clearTimeout(handle) })
  })
  const managedPresetId = options.presetId ?? MANAGED_PRESET_ID
  const leases = new Map<string, LeaseRecord>()
  const reservations = new Map<string, ReservationRecord>()
  const bySession = new Map<string, string>()
  const reservationBySession = new Map<string, string>()
  const timers = new Map<string, Readonly<{ cancel(): void }>>()
  const reservationTimers = new Map<string, Readonly<{ cancel(): void }>>()
  const managedBindings = new Map<string, ManagedBindingRecord>()
  const managedBySession = new Map<string, string>()
  const managedTimers = new Map<string, Readonly<{ cancel(): void }>>()
  const managedReleasing = new Set<string>()
  const managedLastGeneration = new Map<string, number>()
  let collaboration: CollaborationSetRecord | undefined
  const closing = new Set<string>()
  const clearTimer = (leaseId: string): void => {
    const timer = timers.get(leaseId)
    if (timer !== undefined) { timer.cancel(); timers.delete(leaseId) }
  }
  const clearReservationTimer = (reservationId: string): void => {
    const timer = reservationTimers.get(reservationId)
    if (timer !== undefined) { timer.cancel(); reservationTimers.delete(reservationId) }
  }
  const clearManagedTimer = (bindingId: string): void => {
    const timer = managedTimers.get(bindingId)
    if (timer !== undefined) { timer.cancel(); managedTimers.delete(bindingId) }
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
    record.state === 'active' && record.deadline !== undefined && record.deadline <= now()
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
    if (record.state !== 'active' || record.deadline === undefined || closing.has(record.leaseId)) return
    const timer = schedule(() => expire(record.leaseId), Math.max(0, record.deadline - now()))
    timers.set(record.leaseId, timer)
  }
  const remains = (sessionId: string, reservationId: string): void => {
    const reservation = reservations.get(reservationId)
    if (reservation === undefined) return
    const timer = schedule(() => dropReservation(reservationId), Math.max(0, reservation.deadline - now()))
    reservationTimers.set(reservationId, timer)
  }
  // The Guard reader already owns the controlled tools. This second guard is
  // the consumer ceiling: it can only deny a call the owned reader would allow.
  const stopCeiling = host.tools.guard((exec): string | undefined => {
    const sessionId = exec.agent?.session?.id
    if (!sessionId) return undefined
    const managedSession = managedBySession.has(sessionId) ||
      (exec.agent?.session?.header?.agentPreset === managedPresetId)
    if (managedSession) {
      const managedBinding = syncManagedSession(sessionId)
      if (managedBinding?.state !== 'active') return 'managed session has no active Team binding'
      if (collaborationFor(managedBinding)?.get(exec.name) === exec.definition) return undefined
      const published = managedResolver.resources(sessionId)
      if (published !== undefined && published.includes(exec.name)) return undefined
      return 'managed tool is not currently published'
    }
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
      if (reservation !== undefined && reservation.deadline <= now()) dropReservation(pendingReservation)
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
    const next: LeaseRecord = { ...current, tools: [], state: 'closed', revision: current.revision + 1, leaseTtlMs: undefined, expiresAt: undefined, deadline: undefined }
    leases.set(record.leaseId, next)
    return { ok: true, value: view(next) }
  }
  const dropCollaboration = (binding: ManagedBindingRecord): void => {
    for (const entry of binding.registered.values()) { try { entry.dispose() } catch {} }
  }
  const closeManagedResourceLease = (binding: ManagedBindingRecord): void => {
    const leaseId = bySession.get(binding.sessionId)
    if (leaseId === undefined) return
    const lease = leases.get(leaseId)
    if (lease === undefined || lease.state !== 'active' || lease.managedBindingId !== binding.bindingId) return
    clearTimer(leaseId)
    const next: LeaseRecord = {
      ...lease, tools: [], state: 'closed', revision: lease.revision + 1,
      leaseTtlMs: undefined, expiresAt: undefined, deadline: undefined,
    }
    leases.set(leaseId, next)
  }
  const expireManaged = (binding: ManagedBindingRecord): ManagedBindingRecord => {
    if (binding.state !== 'active') return binding
    const next: ManagedBindingRecord = {
      ...binding, state: 'expired', allowedTools: Object.freeze([]), revision: binding.revision + 1,
      ttlMs: undefined, deadline: undefined, expiresAt: undefined, registered: new Map(),
    }
    dropCollaboration(binding)
    managedBindings.set(binding.bindingId, next)
    clearManagedTimer(binding.bindingId)
    closeManagedResourceLease(next)
    // Expiry is final. Releasing the execution binding is best effort because
    // the services and registry have already been removed from publication.
    void retire(binding.sessionId).catch(() => {})
    return next
  }
  const syncManaged = (binding: ManagedBindingRecord): ManagedBindingRecord => {
    if (binding.state !== 'active' || binding.deadline === undefined || binding.deadline > now()) return binding
    return expireManaged(binding)
  }
  const syncManagedSession = (sessionId: string): ManagedBindingRecord | undefined => {
    const bindingId = managedBySession.get(sessionId)
    if (bindingId === undefined) return undefined
    const binding = managedBindings.get(bindingId)
    if (binding === undefined) return undefined
    return syncManaged(binding)
  }
  const scheduleManaged = (binding: ManagedBindingRecord): void => {
    clearManagedTimer(binding.bindingId)
    if (binding.state !== 'active' || binding.deadline === undefined) return
    const timer = schedule(() => {
      const current = managedBindings.get(binding.bindingId)
      if (current === undefined) return
      const next = syncManaged(current)
      if (next.state === 'active') scheduleManaged(next)
    }, Math.max(0, binding.deadline - now()))
    managedTimers.set(binding.bindingId, timer)
  }
  const collaborationFor = (binding: ManagedBindingRecord): ReadonlyMap<string, object> | undefined => {
    const set = collaboration
    if (set === undefined || set.setId !== binding.setId) return undefined
    const selected = new Map<string, object>()
    for (const name of binding.allowedTools) {
      const definition = set.tools.get(name)
      if (definition !== undefined) selected.set(name, definition)
    }
    return selected
  }
  const managedResolver: ManagedResolver = Object.freeze({
    active(sessionId: string): boolean {
      return syncManagedSession(sessionId)?.state === 'active'
    },
    collaboration(sessionId: string): ReadonlyMap<string, object> | undefined {
      const binding = syncManagedSession(sessionId)
      if (binding === undefined || binding.state !== 'active') return undefined
      return collaborationFor(binding)
    },
    resources(sessionId: string): readonly string[] | undefined {
      const binding = syncManagedSession(sessionId)
      if (binding === undefined || binding.state !== 'active') return undefined
      const leaseId = bySession.get(sessionId)
      if (leaseId === undefined) return undefined
      const found = leases.get(leaseId)
      if (found === undefined || found.managedBindingId !== binding.bindingId) return undefined
      const lease = syncExpiry(found)
      if (lease.state !== 'active') return undefined
      const ceiling = new Set<string>((() => {
        try { return activation.tools?.(sessionId) ?? [] } catch { return [] }
      })())
      const requested = lease.tools ?? [...ceiling]
      return Object.freeze(requested.filter(name => ceiling.has(name)))
    },
  })
  const managedRef = (request: unknown): GuardManagedRef | undefined => {
    if (!record(request)) return undefined
    const value = request as Partial<GuardManagedRef>
    if (!validBoundedText(value.bindingId, 128)) return undefined
    return { bindingId: value.bindingId }
  }
  const managedLeaseId = (binding: ManagedBindingRecord): string | undefined => {
    if (binding.state !== 'active') return undefined
    const leaseId = bySession.get(binding.sessionId)
    if (leaseId === undefined) return undefined
    const lease = leases.get(leaseId)
    return lease?.managedBindingId === binding.bindingId ? leaseId : undefined
  }
  const viewManaged = (binding: ManagedBindingRecord) => managedView(binding, managedLeaseId(binding))
  const service: GuardSessionService = {
    protocol: SERVICE_PROTOCOL,
    capabilities: () => Object.freeze({
      protocol: SERVICE_PROTOCOL, tools: SERVICE_TOOLS, backends: ['landlock', 'bwrap'],
      features: [
        'lease', 'tool-ceiling', 'revision', 'revoke', 'close', 'reserve', 'status', 'list',
        'lease-ttl', 'renew', 'release', 'managed-session', 'managed-collaboration', 'managed-resource-separation', 'managed-collaboration-release',
      ],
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
      const createdAt = wall()
      const recordValue: ReservationRecord = {
        reservationId, sessionId: body.sessionId, consumer: body.consumer,
        tools: tools ?? undefined, approval: 'host',
        ...(subject.value === undefined ? {} : { subject: subject.value }),
        ...(ttl.value === undefined ? {} : { leaseTtlMs: ttl.value }),
        createdAt, expiresAt: createdAt + RESERVATION_WINDOW_MS, deadline: now() + RESERVATION_WINDOW_MS,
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
      if (reserved !== undefined && reserved.deadline <= now()) {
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
      const managedSession = managedBySession.has(body.sessionId) ||
        (agent.session.header?.agentPreset === managedPresetId)
      let managedBindingId: string | undefined
      if (managedSession) {
        const binding = syncManagedSession(body.sessionId)
        if (binding === undefined || binding.state !== 'active') return fail('BINDING_NOT_FOUND', 'the managed Team binding is not active')
        managedBindingId = binding.bindingId
      }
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
        ...(managedBindingId === undefined ? {} : { managedBindingId }),
        ...(effectiveSubject === undefined ? {} : { subject: effectiveSubject }),
        ...(effectiveTtl === undefined ? {} : { leaseTtlMs: effectiveTtl, expiresAt: wall() + effectiveTtl, deadline: now() + effectiveTtl }),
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
      const next: LeaseRecord = {
        ...recordValue, tools: parsed, revision: recordValue.revision + 1,
      }
      leases.set(leaseId, next)
      scheduleLease(next)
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
      const next: LeaseRecord = { ...recordValue, expiresAt: wall() + recordValue.leaseTtlMs, deadline: now() + recordValue.leaseTtlMs }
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
    async registerCollaborationSet(request) {
      if (!record(request)) return fail('INVALID_REQUEST', 'registerCollaborationSet request must be an object')
      const body = request as Partial<{ version: unknown; protocol: unknown; tools: unknown }>
      if (Object.keys(body).some(key => !['version', 'protocol', 'tools'].includes(key))) {
        return fail('INVALID_REQUEST', 'registerCollaborationSet accepts only version, protocol, and tools')
      }
      if (body.version !== COLLABORATION_VERSION) return fail('INVALID_REQUEST', `collaboration version must be ${COLLABORATION_VERSION}`)
      if (body.protocol !== COLLABORATION_PROTOCOL) return fail('INVALID_REQUEST', `collaboration protocol must be ${COLLABORATION_PROTOCOL}`)
      const tools = validCollaborationTools(body.tools)
      if (tools === undefined) {
        return fail('INVALID_REQUEST', 'tools must be unique fixed team_* definitions with effect collaboration and no resource names')
      }
      if (collaboration !== undefined) return fail('CONFLICT', 'a collaboration set is already registered')
      const setId = randomUUID()
      collaboration = Object.freeze({ setId, tools, names: Object.freeze([...tools.keys()].sort()) })
      return { ok: true, value: Object.freeze({ setId, tools: collaboration.names }) }
    },
    async releaseCollaborationSet(request) {
      if (!record(request)) return fail('INVALID_REQUEST', 'releaseCollaborationSet request must be an object')
      const body = request as Partial<{ setId: unknown }>
      if (Object.keys(body).some(key => key !== 'setId') || !validBoundedText(body.setId, 128)) {
        return fail('INVALID_REQUEST', 'releaseCollaborationSet accepts only a bounded setId')
      }
      const set = collaboration
      if (set === undefined || set.setId !== body.setId) return fail('NOT_FOUND', 'collaboration set not registered')
      const releasing = [...managedBindings.values()].some(binding =>
        binding.setId === body.setId && binding.state === 'active' && managedReleasing.has(binding.bindingId))
      if (releasing) return fail('CONFLICT', 'a managed binding is releasing')
      const released: string[] = []
      const sessions = new Set<string>()
      for (const found of [...managedBindings.values()]) {
        if (found.setId !== body.setId) continue
        const current = syncManaged(found)
        if (current.state !== 'active') continue
        managedReleasing.add(current.bindingId)
        clearManagedTimer(current.bindingId)
        const next: ManagedBindingRecord = {
          ...current, state: 'released', revision: current.revision + 1,
          allowedTools: Object.freeze([]), ttlMs: undefined, deadline: undefined, expiresAt: undefined, registered: new Map(),
        }
        managedBindings.set(next.bindingId, next)
        dropCollaboration(current)
        closeManagedResourceLease(next)
        sessions.add(current.sessionId)
        released.push(current.bindingId)
      }
      // Clear publication before awaiting teardown so a reloading Team can
      // register its fixed set without racing the old bindings.
      collaboration = undefined
      for (const sessionId of sessions) {
        try { await retire(sessionId) } catch { /* binding and tools are already closed */ }
      }
      for (const bindingId of released) managedReleasing.delete(bindingId)
      return { ok: true, value: Object.freeze({ setId: set.setId, releasedBindings: Object.freeze(released) }) }
    },
    async bindManagedSession(request) {
      if (!record(request)) return fail('INVALID_REQUEST', 'bindManagedSession request must be an object')
      const body = request as Partial<GuardManagedBindRequest>
      if (body.version !== 1) return fail('INVALID_REQUEST', 'bindManagedSession version must be 1')
      if (body.presetId !== managedPresetId) return fail('INVALID_REQUEST', 'presetId must be the persistent managed Guard preset')
      if (!validBoundedText(body.sessionId, 256) || !validBoundedText(body.setId, 128) ||
          !validBoundedText(body.instanceId, 128) || !validBoundedText(body.teamId, 128) ||
          !validBoundedText(body.memberId, 128) || !validBoundedText(body.role, 128)) {
        return fail('INVALID_REQUEST', 'sessionId, setId, instanceId, teamId, memberId, and role are required bounded strings')
      }
      if (!validGeneration(body.generation)) return fail('INVALID_REQUEST', 'generation must be a nonnegative safe integer')
      if (!record(body.agent)) return fail('INVALID_REQUEST', 'agent is required')
      const agent = body.agent as Agent
      if (typeof agent.session?.id !== 'string' || agent.session.id !== body.sessionId) {
        return fail('INVALID_REQUEST', 'agent and sessionId do not identify the same session')
      }
      if (agent.session.header?.agentPreset !== managedPresetId) {
        return fail('INVALID_REQUEST', 'the session does not carry the persistent managed preset marker')
      }
      const hostAgent = host.agents.get(body.sessionId)
      if (hostAgent !== undefined && hostAgent !== agent) {
        return fail('INVALID_REQUEST', 'agent does not match the host session registration')
      }
      if (typeof agent.ctx?.tools?.register !== 'function' || typeof agent.ctx?.tools?.setRoot !== 'function') {
        return fail('UNAVAILABLE', 'the Agent cannot accept the managed tool root and collaboration tools')
      }
      const set = collaboration
      if (set === undefined || set.setId !== body.setId) {
        return fail('UNAVAILABLE', 'the trusted Team collaboration set is not registered')
      }
      const allowed = new Set(set.tools.keys())
      const allowedTools = validToolList(body.allowedTools, allowed)
      if (allowedTools === undefined) return fail('INVALID_REQUEST', 'allowedTools must be a duplicate-free subset of the registered collaboration set')
      const ttl = validTtl(body.ttlMs)
      if (!ttl.ok) return fail('INVALID_REQUEST', `ttlMs must be an integer in [${MIN_LEASE_TTL_MS}, ${MAX_LEASE_TTL_MS}]`)
      const priorId = managedBySession.get(body.sessionId)
      if (priorId !== undefined) {
        const prior = managedBindings.get(priorId)
        if (prior !== undefined) {
          const current = syncManaged(prior)
          if (current.state === 'active') return fail('CONFLICT', 'the session already has an active managed binding')
        }
      }
      const priorGeneration = managedLastGeneration.get(body.sessionId)
      if (priorGeneration !== undefined && body.generation <= priorGeneration) {
        return fail('GENERATION_CONFLICT', 'generation must advance when a managed binding is replaced')
      }
      let composed: unknown
      try { composed = host.agentPresets.composedPreset(agent.ctx) } catch { composed = undefined }
      if (composed !== undefined && composed !== managedPresetId) {
        return fail('INVALID_REQUEST', 'the Agent is composed under another preset')
      }
      const selected = host.agentPresets.presetForSession(agent.session)
      if (selected !== undefined && selected !== managedPresetId) {
        return fail('INVALID_REQUEST', 'the session selected another preset')
      }
      try { activation.prepareManaged!(agent.ctx, agent) } catch (error) {
        return fail('UNAVAILABLE', `could not install the managed tool root: ${error instanceof Error ? error.message : String(error)}`)
      }
      const registeredTools = new Map<string, ManagedToolRegistration>()
      try {
        for (const name of allowedTools) {
          const definition = set.tools.get(name)
          if (definition === undefined) throw new Error(`the collaboration definition ${name} is missing`)
          registeredTools.set(name, { definition, dispose: agent.ctx.tools!.register(definition) })
        }
      } catch (error) {
        for (const entry of registeredTools.values()) { try { entry.dispose() } catch {} }
        return fail('CONFLICT', `the managed collaboration tool set could not be registered: ${error instanceof Error ? error.message : String(error)}`)
      }
      try {
        if (composed === undefined) await host.agentPresets.mount(agent.ctx, managedPresetId)
      } catch (error) {
        for (const entry of registeredTools.values()) { try { entry.dispose() } catch {} }
        return fail('UNAVAILABLE', `could not mount the managed preset: ${error instanceof Error ? error.message : String(error)}`)
      }
      const racedId = managedBySession.get(body.sessionId)
      const raced = racedId === undefined ? undefined : managedBindings.get(racedId)
      if (raced !== undefined && syncManaged(raced).state === 'active') {
        for (const entry of registeredTools.values()) { try { entry.dispose() } catch {} }
        return fail('CONFLICT', 'the session already has an active managed binding')
      }
      const racedGeneration = managedLastGeneration.get(body.sessionId)
      if (racedGeneration !== undefined && body.generation <= racedGeneration) {
        for (const entry of registeredTools.values()) { try { entry.dispose() } catch {} }
        return fail('GENERATION_CONFLICT', 'generation must advance when a managed binding is replaced')
      }
      // A Team unload can release the fixed set while the preset mount was
      // awaiting. Never leave a binding pointing at a set that is no longer
      // registered (it would fail closed but be impossible to repair).
      if (collaboration !== set) {
        for (const entry of registeredTools.values()) { try { entry.dispose() } catch {} }
        return fail('UNAVAILABLE', 'the trusted Team collaboration set was released while binding was prepared')
      }
      const bindingId = randomUUID()
      const recordValue: ManagedBindingRecord = {
        bindingId, sessionId: body.sessionId, setId: body.setId, presetId: managedPresetId,
        instanceId: body.instanceId, generation: body.generation, teamId: body.teamId, memberId: body.memberId,
        role: body.role, allowedTools, revision: 1, state: 'active', agent, registered: registeredTools,
        ...(ttl.value === undefined ? {} : { ttlMs: ttl.value, deadline: now() + ttl.value, expiresAt: wall() + ttl.value }),
      }
      managedBindings.set(bindingId, recordValue)
      managedBySession.set(body.sessionId, bindingId)
      managedLastGeneration.set(body.sessionId, body.generation)
      scheduleManaged(recordValue)
      return { ok: true, value: viewManaged(recordValue) }
    },
    async updateManagedSession(request) {
      if (!record(request)) return fail('INVALID_REQUEST', 'updateManagedSession request must be an object')
      const body = request as Partial<GuardManagedUpdateRequest>
      if (!validBoundedText(body.bindingId, 128)) return fail('INVALID_REQUEST', 'bindingId is required')
      if (typeof body.expectedRevision !== 'number' || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0) {
        return fail('INVALID_REQUEST', 'expectedRevision is required')
      }
      if (body.leaseId !== undefined && !validBoundedText(body.leaseId, 128)) return fail('INVALID_REQUEST', 'leaseId must be a bounded string')
      const found = managedBindings.get(body.bindingId)
      if (found === undefined) return fail('BINDING_NOT_FOUND', 'managed binding not found')
      if (managedReleasing.has(found.bindingId)) return fail('CONFLICT', 'managed binding is releasing')
      const current = syncManaged(found)
      if (current.state === 'released') return fail('CLOSED', 'managed binding is released')
      if (current.state === 'expired') return fail('EXPIRED', 'managed binding expired')
      if (current.revision !== body.expectedRevision) return fail('REVISION_CONFLICT', 'managed binding revision changed', current.revision)
      if (body.generation !== undefined && (!validGeneration(body.generation) || body.generation !== current.generation)) {
        return fail('GENERATION_CONFLICT', 'generation changes require release and a higher-generation bind')
      }
      if (body.leaseId !== undefined && body.leaseId !== managedLeaseId(current)) {
        return fail('CONFLICT', 'leaseId does not belong to this managed binding')
      }
      let allowedTools = current.allowedTools
      if (body.allowedTools !== undefined) {
        const set = collaboration
        if (set === undefined || set.setId !== current.setId) return fail('UNAVAILABLE', 'the collaboration set is unavailable')
        const parsed = validToolList(body.allowedTools, new Set(set.tools.keys()))
        if (parsed === undefined) return fail('INVALID_REQUEST', 'allowedTools must be a duplicate-free subset of the registered collaboration set')
        allowedTools = parsed
      }
      if (body.role !== undefined && !validBoundedText(body.role, 128)) return fail('INVALID_REQUEST', 'role must be a bounded string')
      let ttlMs = current.ttlMs
      let deadline = current.deadline
      let expiresAt = current.expiresAt
      if (body.ttlMs === null) { ttlMs = undefined; deadline = undefined; expiresAt = undefined }
      else if (body.ttlMs !== undefined) {
        const ttl = validTtl(body.ttlMs)
        if (!ttl.ok) return fail('INVALID_REQUEST', `ttlMs must be an integer in [${MIN_LEASE_TTL_MS}, ${MAX_LEASE_TTL_MS}] or null`)
        ttlMs = ttl.value
        deadline = ttl.value === undefined ? undefined : now() + ttl.value
        expiresAt = ttl.value === undefined ? undefined : wall() + ttl.value
      }
      const desired = new Set(allowedTools)
      const added: ManagedToolRegistration[] = []
      const nextRegistered = new Map<string, ManagedToolRegistration>()
      try {
        for (const name of allowedTools) {
          const existing = current.registered.get(name)
          if (existing !== undefined) { nextRegistered.set(name, existing); continue }
          const set = collaboration
          if (set === undefined || set.setId !== current.setId) throw new Error('the collaboration set is unavailable')
          const definition = set.tools.get(name)
          if (definition === undefined) throw new Error(`the collaboration definition ${name} is missing`)
          const entry = { definition, dispose: current.agent.ctx.tools!.register(definition) }
          nextRegistered.set(name, entry)
          added.push(entry)
        }
      } catch (error) {
        for (const entry of added) { try { entry.dispose() } catch {} }
        return fail('CONFLICT', `the managed collaboration tool set could not be updated: ${error instanceof Error ? error.message : String(error)}`)
      }
      const next: ManagedBindingRecord = {
        ...current,
        generation: current.generation,
        role: body.role ?? current.role,
        allowedTools,
        revision: current.revision + 1,
        ttlMs, deadline, expiresAt, registered: nextRegistered,
      }
      managedBindings.set(next.bindingId, next)
      for (const [name, entry] of current.registered) {
        if (!desired.has(name)) { try { entry.dispose() } catch {} }
      }
      scheduleManaged(next)
      return { ok: true, value: viewManaged(next) }
    },
    async renewManagedSession(request) {
      const ref = managedRef(request)
      if (ref === undefined) return fail('INVALID_REQUEST', 'bindingId is required')
      const found = managedBindings.get(ref.bindingId)
      if (found === undefined) return fail('BINDING_NOT_FOUND', 'managed binding not found')
      if (managedReleasing.has(found.bindingId)) return fail('CONFLICT', 'managed binding is releasing')
      const current = syncManaged(found)
      if (current.state === 'released') return fail('CLOSED', 'managed binding is released')
      if (current.state === 'expired') return fail('EXPIRED', 'managed binding expired')
      if (current.ttlMs === undefined) return fail('INVALID_REQUEST', 'managed binding has no renewal TTL')
      const next: ManagedBindingRecord = { ...current, deadline: now() + current.ttlMs, expiresAt: wall() + current.ttlMs }
      managedBindings.set(next.bindingId, next)
      scheduleManaged(next)
      return { ok: true, value: viewManaged(next) }
    },
    async releaseManagedSession(request) {
      const ref = managedRef(request)
      if (ref === undefined) return fail('INVALID_REQUEST', 'bindingId is required')
      const found = managedBindings.get(ref.bindingId)
      if (found === undefined) return fail('BINDING_NOT_FOUND', 'managed binding not found')
      const current = syncManaged(found)
      if (current.state !== 'active') return { ok: true, value: viewManaged(current) }
      if (managedReleasing.has(current.bindingId)) return fail('CONFLICT', 'managed binding is releasing')
      managedReleasing.add(current.bindingId)
      clearManagedTimer(current.bindingId)
      const next: ManagedBindingRecord = {
        ...current, state: 'released', revision: current.revision + 1,
        ttlMs: undefined, deadline: undefined, expiresAt: undefined, registered: new Map(), allowedTools: Object.freeze([]),
      }
      managedBindings.set(next.bindingId, next)
      dropCollaboration(current)
      closeManagedResourceLease(next)
      try { await retire(next.sessionId) } catch { /* state remains released and closed */ }
      finally { managedReleasing.delete(next.bindingId) }
      return { ok: true, value: viewManaged(next) }
    },
    async statusManagedSession(request) {
      const ref = managedRef(request)
      if (ref === undefined) return fail('INVALID_REQUEST', 'bindingId is required')
      const found = managedBindings.get(ref.bindingId)
      if (found === undefined) return fail('BINDING_NOT_FOUND', 'managed binding not found')
      const current = syncManaged(found)
      return { ok: true, value: viewManaged(current) }
    },
  }
  return Object.freeze({
    service: Object.freeze(service),
    managed: managedResolver,
    dispose() {
      try { stopCeiling() } catch {}
      for (const binding of managedBindings.values()) {
        if (binding.state === 'active') {
          const next: ManagedBindingRecord = {
            ...binding, state: 'released', revision: binding.revision + 1,
            allowedTools: Object.freeze([]), ttlMs: undefined, deadline: undefined, expiresAt: undefined, registered: new Map(),
          }
          managedBindings.set(binding.bindingId, next)
          dropCollaboration(binding)
        }
        clearManagedTimer(binding.bindingId)
      }
      for (const timer of timers.values()) timer.cancel()
      for (const timer of reservationTimers.values()) timer.cancel()
      for (const timer of managedTimers.values()) timer.cancel()
      timers.clear(); reservationTimers.clear(); managedTimers.clear()
      closing.clear(); managedReleasing.clear(); reservations.clear(); reservationBySession.clear()
      leases.clear(); bySession.clear(); managedBindings.clear(); managedBySession.clear()
      managedLastGeneration.clear(); collaboration = undefined
    },
  })
}
