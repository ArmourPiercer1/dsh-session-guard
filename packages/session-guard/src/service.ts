// P2 consumer-facing session service. Guard remains the sole execution owner;
// a consumer receives a lease and may only narrow the tool names Guard exposes
// for one host session, inspect the revision, revoke it, or close it. Calls are
// trusted in-process plugin calls (this is not a remote authentication layer).
import { randomUUID } from 'node:crypto'
import type { Agent, Host } from '@dsh-session-guard/dsh-adapter'
import type { GuardHostActivation } from './index.ts'

export const SERVICE_PROTOCOL = Object.freeze({ name: 'dsh-session-guard', major: 1, minor: 0 })
export const SERVICE_TOOLS = Object.freeze(['read', 'write', 'edit', 'grep', 'glob', 'bash', 'web_search', 'web_fetch'] as const)
const KNOWN_TOOLS: ReadonlySet<string> = new Set(SERVICE_TOOLS)

export type GuardServiceErrorCode =
  | 'INVALID_REQUEST' | 'NOT_FOUND' | 'UNAVAILABLE' | 'CONFLICT' | 'REVISION_CONFLICT' | 'CLOSED'
export type GuardServiceError = Readonly<{ code: GuardServiceErrorCode; message: string; currentRevision?: number }>
export type GuardServiceResult<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: GuardServiceError }>
export type GuardLeaseView = Readonly<{
  leaseId: string; sessionId: string; consumer: string; tools: readonly string[];
  revision: number; state: 'active' | 'revoked' | 'closed';
}>
export type GuardLeaseRequest = Readonly<{ sessionId: string; consumer: string; tools?: readonly string[] }>
export type GuardLeaseUpdate = Readonly<{ leaseId: string; expectedRevision: number; tools: readonly string[] }>
export type GuardLeaseRef = Readonly<{ leaseId: string }>
export type GuardSessionService = Readonly<{
  protocol: typeof SERVICE_PROTOCOL
  capabilities(): Readonly<{ protocol: typeof SERVICE_PROTOCOL; tools: readonly string[]; backends: readonly string[]; features: readonly string[] }>
  establish(request: GuardLeaseRequest): Promise<GuardServiceResult<GuardLeaseView>>
  update(request: GuardLeaseUpdate): Promise<GuardServiceResult<GuardLeaseView>>
  revoke(request: GuardLeaseRef): Promise<GuardServiceResult<GuardLeaseView>>
  close(request: GuardLeaseRef): Promise<GuardServiceResult<GuardLeaseView>>
}>
type LeaseRecord = {
  leaseId: string; sessionId: string; consumer: string; tools: readonly string[] | undefined;
  revision: number; state: 'active' | 'revoked' | 'closed';
}

function fail(code: GuardServiceErrorCode, message: string, currentRevision?: number): GuardServiceResult<never> {
  return { ok: false, error: { code, message, ...(currentRevision === undefined ? {} : { currentRevision }) } }
}
function validText(value: unknown, max = 256): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max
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
function view(record: LeaseRecord): GuardLeaseView {
  return Object.freeze({
    leaseId: record.leaseId, sessionId: record.sessionId, consumer: record.consumer,
    tools: record.tools === undefined ? SERVICE_TOOLS : record.tools.slice(), revision: record.revision, state: record.state,
  })
}

export function createGuardSessionService(host: Host, activation: GuardHostActivation): Readonly<{
  service: GuardSessionService; dispose(): void
}> {
  const leases = new Map<string, LeaseRecord>()
  const bySession = new Map<string, string>()
  // The Guard reader already owns the controlled tools. This second guard is
  // the consumer ceiling: it can only deny a call the owned reader would allow.
  const stopCeiling = host.tools.guard((exec): string | undefined => {
    const sessionId = exec.agent?.session?.id
    if (!sessionId) return undefined
    const id = bySession.get(sessionId)
    if (id === undefined) return undefined
    const lease = leases.get(id)
    if (lease === undefined) return undefined
    if (lease.state === 'revoked') return 'session guard lease revoked'
    if (lease.state === 'closed') return 'session guard lease closed'
    if (lease.tools === undefined || lease.tools.includes(exec.name)) return undefined
    return `session guard lease does not include tool ${exec.name}`
  })
  const sessionOf = (request: unknown): { leaseId: string } | undefined => {
    if (typeof request !== 'object' || request === null || Array.isArray(request)) return undefined
    const value = request as Partial<GuardLeaseRef>
    if (!validText(value.leaseId, 128)) return undefined
    return { leaseId: value.leaseId }
  }

  const service: GuardSessionService = {
    protocol: SERVICE_PROTOCOL,
    capabilities: () => Object.freeze({ protocol: SERVICE_PROTOCOL, tools: SERVICE_TOOLS, backends: ['landlock', 'bwrap'], features: ['lease', 'tool-ceiling', 'revision', 'revoke', 'close'] }),
    async establish(request) {
      if (typeof request !== 'object' || request === null || Array.isArray(request)) return fail('INVALID_REQUEST', 'establish request must be an object')
      const { sessionId, consumer } = request as Partial<GuardLeaseRequest>
      if (!validText(sessionId, 256) || !validText(consumer)) return fail('INVALID_REQUEST', 'sessionId and consumer are required strings')
      const tools = validTools(request.tools)
      if (request.tools !== undefined && tools === undefined) return fail('INVALID_REQUEST', 'tools must be a duplicate-free subset of supported Guard tools')
      const agent = host.agents.get(sessionId)
      if (agent === undefined) return fail('UNAVAILABLE', 'the host session is not registered')
      let inspected
      try { inspected = activation.inspect(sessionId) } catch (error) {
        return fail('UNAVAILABLE', `the session is not a Guard-managed session: ${error instanceof Error ? error.message : String(error)}`)
      }
      if (!inspected.trusted) return fail('UNAVAILABLE', 'the Guard session is not trusted yet')
      const priorId = bySession.get(sessionId)
      if (priorId !== undefined) {
        const prior = leases.get(priorId)
        if (prior !== undefined && prior.state !== 'closed') {
          return fail('CONFLICT', prior.state === 'revoked'
            ? 'close the revoked consumer lease before establishing a new one'
            : 'the session already has an active consumer lease')
        }
      }
      const leaseId = randomUUID()
      const record: LeaseRecord = { leaseId, sessionId, consumer, tools: tools ?? undefined, revision: 1, state: 'active' }
      leases.set(leaseId, record); bySession.set(sessionId, leaseId)
      return { ok: true, value: view(record) }
    },
    async update(request) {
      if (typeof request !== 'object' || request === null || Array.isArray(request)) return fail('INVALID_REQUEST', 'update request must be an object')
      const { leaseId, expectedRevision, tools } = request as Partial<GuardLeaseUpdate>
      if (!validText(leaseId, 128) || typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) return fail('INVALID_REQUEST', 'leaseId and expectedRevision are required')
      const parsed = validTools(tools)
      if (parsed === undefined || request.tools === undefined) return fail('INVALID_REQUEST', 'tools must be a duplicate-free subset of supported Guard tools')
      const record = leases.get(leaseId)
      if (record === undefined) return fail('NOT_FOUND', 'consumer lease not found')
      if (record.state === 'closed') return fail('CLOSED', 'consumer lease is closed')
      if (record.state === 'revoked') return fail('CONFLICT', 'consumer lease was revoked')
      if (record.revision !== expectedRevision) return fail('REVISION_CONFLICT', 'permission revision changed', record.revision)
      const next: LeaseRecord = { ...record, tools: parsed, revision: record.revision + 1 }
      leases.set(leaseId, next)
      return { ok: true, value: view(next) }
    },
    async revoke(request) {
      const ref = sessionOf(request)
      if (ref === undefined) return fail('INVALID_REQUEST', 'leaseId is required')
      const record = leases.get(ref.leaseId)
      if (record === undefined) return fail('NOT_FOUND', 'consumer lease not found')
      if (record.state === 'closed') return fail('CLOSED', 'consumer lease is closed')
      if (record.state === 'revoked') return { ok: true, value: view(record) }
      const next: LeaseRecord = { ...record, tools: [], state: 'revoked', revision: record.revision + 1 }
      leases.set(record.leaseId, next)
      return { ok: true, value: view(next) }
    },
    async close(request) {
      const ref = sessionOf(request)
      if (ref === undefined) return fail('INVALID_REQUEST', 'leaseId is required')
      const record = leases.get(ref.leaseId)
      if (record === undefined) return fail('NOT_FOUND', 'consumer lease not found')
      if (record.state === 'closed') return { ok: true, value: view(record) }
      const agent = host.agents.get(record.sessionId)
      try {
        if (agent !== undefined) await activation.retire(agent)
      } catch (error) {
        return fail('UNAVAILABLE', `could not close Guard activation: ${error instanceof Error ? error.message : String(error)}`)
      }
      const next: LeaseRecord = { ...record, tools: [], state: 'closed', revision: record.revision + 1 }
      leases.set(record.leaseId, next)
      return { ok: true, value: view(next) }
    },
  }
  return Object.freeze({
    service: Object.freeze(service),
    dispose() {
      try { stopCeiling() } catch {}
      leases.clear()
      bySession.clear()
    },
  })
}
