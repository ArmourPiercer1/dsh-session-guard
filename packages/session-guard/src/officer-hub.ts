import { randomUUID } from 'node:crypto'
import type { Agent, Host } from '@dsh-session-guard/dsh-adapter'
import type { OfficerDecision, OfficerReviewRequest, OfficerService } from '@dsh-session-guard/officer'

export type OfficerDelegation = Readonly<{
  allowedPaths: readonly string[]
  checkItems: readonly string[]
  skills: readonly string[]
  timeoutMs?: number
}>
export type OfficerAskConfig = Readonly<Record<string, OfficerDelegation>>
export type OfficerAskEnvelope = Readonly<{
  askId: string
  tool: string
  summary: string
  reason: string
  details: string
  effects: readonly string[]
  trustRevision?: number
  workspace: string
  policyRevision: number
  allowedPaths: readonly string[]
  checkItems: readonly string[]
  skills: readonly string[]
  callId?: string
}>
export type OfficerHubEntry = Readonly<{
  id: string
  kind: 'manual' | 'ask'
  title: string
  parentSessionId: string
  state: 'running' | 'done' | 'error' | 'cancelled'
  startedAt: number
  finishedAt?: number
  decision?: OfficerDecision
  error?: string
  settledBy?: 'officer' | 'user' | 'system'
  ask?: OfficerAskEnvelope
  approval?: 'allowed' | 'denied' | 'fallback' | 'apply-failed' | 'expired' | 'cancelled'
  execution?: 'executed' | 'failed'
}>
export type OfficerHubState = Readonly<{ entries: readonly OfficerHubEntry[]; delegatedTools: readonly string[]; configError?: string }>
export type OfficerHub = Readonly<{
  state(sessionId: string): OfficerHubState
  startManual(agent: Agent, request: Omit<OfficerReviewRequest, 'id'>): Readonly<{ ok: true; reviewId: string } | { ok: false; error: 'busy' | 'unavailable' }>
  startAsk(input: Parameters<NonNullable<Host['askOfficer']>>[0]): Promise<Readonly<{ decision: 'approve' | 'reject' | 'escalate'; reason?: string }> | undefined>
  handles(tool: string): boolean
  cancelSession(sessionId: string): void
  reportAsk(report: Parameters<NonNullable<Host['reportOfficer']>>[0]): void
  takeOver(sessionId: string, reviewId: string, decision: 'approve' | 'reject' | 'escalate'): boolean
  cancel(sessionId: string, reviewId: string): boolean
  dispose(): void
}>
type Job = {
  id: string; kind: 'manual' | 'ask'; title: string; parentSessionId: string; state: 'running' | 'done' | 'error' | 'cancelled'
  startedAt: number; finishedAt?: number; decision?: OfficerDecision; error?: string; settledBy?: 'officer' | 'user' | 'system'; ask?: OfficerAskEnvelope; approval?: 'allowed' | 'denied' | 'fallback' | 'apply-failed' | 'expired' | 'cancelled'; execution?: 'executed' | 'failed'
}
const ASK_TIMEOUT_MS = 60_000
const MAX_ASK_TIMEOUT_MS = 120_000
const MAX_JOBS = 256
function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function clean(value: string): string { return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() }
function bounded(value: unknown, name: string, max: number, required = true): string | undefined {
  if (value === undefined && !required) return undefined
  if (typeof value !== 'string' || value.length === 0 || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`invalid officer ask config: ${name} must be a bounded string`)
  return value
}
function strings(value: unknown, name: string, maxItems: number, maxLength: number, required: boolean): readonly string[] {
  if (value === undefined && !required) return []
  if (!Array.isArray(value) || value.length > maxItems) throw new Error(`invalid officer ask config: ${name} must be an array of at most ${maxItems} strings`)
  for (const [index, item] of value.entries()) bounded(item, `${name}[${index}]`, maxLength)
  return Object.freeze([(value as readonly string[])].flat())
}
function parseConfig(raw: unknown): Readonly<{ config: OfficerAskConfig; error?: string }> {
  if (raw === undefined) return Object.freeze({ config: Object.freeze({}) })
  try {
    if (!record(raw)) throw new Error('invalid officer ask config: expected an object of tool delegates')
    const config: Record<string, OfficerDelegation> = {}
    for (const [tool, rawDelegate] of Object.entries(raw)) {
      if (typeof tool !== 'string' || tool.length === 0 || tool.length > 128 || /[\u0000-\u001f\u007f]/.test(tool)) throw new Error('invalid officer ask config: tool names must be bounded strings')
      if (!record(rawDelegate)) throw new Error(`invalid officer ask config: delegate ${tool} must be an object`)
      const allowed = new Set(['allowedPaths', 'checkItems', 'skills', 'timeoutMs'])
      for (const key of Object.keys(rawDelegate)) if (!allowed.has(key)) throw new Error(`invalid officer ask config: unknown key ${key} in delegate ${tool}`)
      let timeout: number | undefined
      if (rawDelegate.timeoutMs !== undefined) {
        if (typeof rawDelegate.timeoutMs !== 'number' || !Number.isSafeInteger(rawDelegate.timeoutMs) || rawDelegate.timeoutMs < 1 || rawDelegate.timeoutMs > 1_800_000) throw new Error(`invalid officer ask config: timeoutMs in delegate ${tool} must be an integer in [1, 1800000]`)
        timeout = rawDelegate.timeoutMs
      }
      const allowedPaths = strings(rawDelegate.allowedPaths, 'allowedPaths', 64, 4096, true)
      const checkItems = strings(rawDelegate.checkItems, 'checkItems', 32, 1000, true)
      if (allowedPaths.length === 0 || checkItems.length === 0) throw new Error(`invalid officer ask config: delegate ${tool} must declare nonempty allowedPaths and checkItems`)
      const skills = strings(rawDelegate.skills, 'skills', 64, 128, false)
      config[tool] = Object.freeze({ allowedPaths, checkItems, skills, ...(timeout === undefined ? {} : { timeoutMs: timeout }) })
    }
    return Object.freeze({ config: Object.freeze(config) })
  } catch (error) {
    return Object.freeze({ config: Object.freeze({}), error: clean(error instanceof Error ? error.message : 'invalid officer ask config').slice(0, 500) })
  }
}
function message(error: unknown): string { return error instanceof Error ? error.message : String(error) }

export function createOfficerHub(service: OfficerService, rawConfig: unknown): OfficerHub {
  const parsed = parseConfig(rawConfig)
  const config = parsed.config
  const configError = parsed.error
  const jobs = new Map<string, Job>()
  const pushJob = (job: Job): void => {
    jobs.set(job.id, job)
    while (jobs.size > MAX_JOBS) {
      const oldest = [...jobs.entries()].find(([, item]) => item.state !== 'running')?.[0]
      if (oldest === undefined) break
      jobs.delete(oldest)
    }
  }
  const pendingFor = (sessionId: string): boolean => {
    try { return service.pending().some(entry => entry.parentSessionId === sessionId) } catch { return false }
  }
  const settle = (job: Job, decision: OfficerDecision): void => {
    const source = decision.settledBy
    if (source === 'error') { job.state = 'error'; job.error = decision.reason; job.decision = decision; job.finishedAt = Date.now(); if (job.settledBy === undefined) job.settledBy = 'system'; return }
    job.state = 'done'; job.decision = decision; job.finishedAt = Date.now()
    if (job.settledBy === undefined) job.settledBy = source === 'user' ? 'user' : source === 'officer' ? 'officer' : 'system'
  }
  const fail = (job: Job, error: unknown): void => {
    const text = message(error)
    job.state = /officer review cancelled/i.test(text) ? 'cancelled' : 'error'
    job.error = text.slice(0, 1000); job.finishedAt = Date.now()
    if (job.settledBy === undefined) job.settledBy = 'system'
  }
  const state = (sessionId: string): OfficerHubState => Object.freeze({
    entries: Object.freeze([...jobs.values()].filter(job => job.parentSessionId === sessionId)
      .sort((left, right) => right.startedAt - left.startedAt).slice(0, 12)
      .map(job => Object.freeze({
        id: job.id, kind: job.kind, title: job.title, parentSessionId: job.parentSessionId, state: job.state, startedAt: job.startedAt,
        ...(job.finishedAt === undefined ? {} : { finishedAt: job.finishedAt }), ...(job.decision === undefined ? {} : { decision: job.decision }),
        ...(job.error === undefined ? {} : { error: job.error }), ...(job.settledBy === undefined ? {} : { settledBy: job.settledBy }),
        ...(job.ask === undefined ? {} : { ask: job.ask }), ...(job.approval === undefined ? {} : { approval: job.approval }), ...(job.execution === undefined ? {} : { execution: job.execution }),
      }))),
    delegatedTools: Object.freeze(Object.keys(config).sort()),
    ...(configError === undefined ? {} : { configError }),
  })
  const handles = (tool: string): boolean => config[tool] !== undefined
  const startManual = (agent: Agent, request: Omit<OfficerReviewRequest, 'id'>): Readonly<{ ok: true; reviewId: string } | { ok: false; error: 'busy' | 'unavailable' }> => {
    if (pendingFor(agent.session.id)) return Object.freeze({ ok: false, error: 'busy' })
    const id = 'officer-ui-' + randomUUID()
    const job: Job = { id, kind: 'manual', title: typeof request.title === 'string' ? request.title : 'Officer review', parentSessionId: agent.session.id, state: 'running', startedAt: Date.now() }
    pushJob(job)
    void service.review(agent, { ...request, id }).then(decision => settle(job, decision), error => fail(job, error))
    return Object.freeze({ ok: true, reviewId: id })
  }
  const startAsk = async (input: Parameters<NonNullable<Host['askOfficer']>>[0]): Promise<Readonly<{ decision: 'approve' | 'reject' | 'escalate'; reason?: string }> | undefined> => {
    const delegate = config[input.tool]
    if (delegate === undefined || input.signal?.aborted || pendingFor(input.sessionId)) return undefined
    if (input.workspace !== input.agent.session.header.cwd) return undefined
    const id = 'officer-ask-' + randomUUID()
    const title = clean(`Guard approval for ${input.tool}`).slice(0, 512)
    const summary = clean(`Tool: ${input.tool}\nRequest: ${input.summary}\nPolicy: ${input.reason}\nDetails: ${input.details}`).slice(0, 8000)
    const ask: OfficerAskEnvelope = Object.freeze({
      askId: input.askId, tool: input.tool, summary: input.summary, reason: input.reason, details: input.details, effects: input.effects,
      ...(input.trustRevision === undefined ? {} : { trustRevision: input.trustRevision }),
      workspace: input.workspace, policyRevision: input.policyRevision, allowedPaths: delegate.allowedPaths, checkItems: delegate.checkItems,
      skills: delegate.skills, ...(input.callId === undefined ? {} : { callId: input.callId }),
    })
    const job: Job = { id, kind: 'ask', title, parentSessionId: input.sessionId, state: 'running', startedAt: Date.now(), ask }
    pushJob(job)
    try {
      const request: OfficerReviewRequest = {
        id, title, summary, checkItems: delegate.checkItems, allowedPaths: delegate.allowedPaths,
        ...(delegate.skills.length === 0 ? {} : { skills: delegate.skills }),
      }
      const decision = await service.review(input.agent, request, { timeoutMs: Math.min(delegate.timeoutMs ?? ASK_TIMEOUT_MS, MAX_ASK_TIMEOUT_MS), ...(input.signal === undefined ? {} : { signal: input.signal }) })
      settle(job, decision)
      return Object.freeze({ decision: decision.decision, reason: decision.reason })
    } catch (error) { fail(job, error); return undefined }
  }
  const cancelSession = (sessionId: string): void => {
    for (const job of jobs.values()) {
      if (job.parentSessionId !== sessionId || job.state !== 'running') continue
      try { service.cancel(job.id) } catch {}
    }
  }
  const reportAsk = (report: Parameters<NonNullable<Host['reportOfficer']>>[0]): void => {
    for (const job of jobs.values()) {
      if (job.parentSessionId !== report.sessionId || job.ask?.askId !== report.askId) continue
      if (report.outcome !== undefined) job.approval = report.outcome
      if (report.execution !== undefined) job.execution = report.execution
      return
    }
  }
  const takeOver = (sessionId: string, reviewId: string, decision: 'approve' | 'reject' | 'escalate'): boolean => {
    const job = jobs.get(reviewId)
    if (job === undefined || job.parentSessionId !== sessionId || job.state !== 'running') return false
    let taken = false
    try { taken = service.takeOver(reviewId, decision) } catch { taken = false }
    if (taken) job.settledBy = 'user'
    return taken
  }
  const cancel = (sessionId: string, reviewId: string): boolean => {
    const job = jobs.get(reviewId)
    if (job === undefined || job.parentSessionId !== sessionId || job.state !== 'running') return false
    let cancelled = false
    try { cancelled = service.cancel(reviewId) } catch { cancelled = false }
    if (cancelled) job.settledBy = 'user'
    return cancelled
  }
  const dispose = (): void => {
    for (const job of jobs.values()) if (job.state === 'running') { try { service.cancel(job.id) } catch {} }
    jobs.clear()
  }
  return Object.freeze({ state, startManual, startAsk, handles, cancelSession, reportAsk, takeOver, cancel, dispose })
}
