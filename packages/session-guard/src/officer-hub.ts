import { randomUUID } from 'node:crypto'
import type { Agent, Host } from '@dsh-session-guard/dsh-adapter'
import type { OfficerDecision, OfficerReviewRequest, OfficerService } from '@dsh-session-guard/officer'
import type { OfficerDelegation } from './config.ts'

export type { OfficerDelegation } from './config.ts'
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
  state(sessionId: string, delegatedTools?: readonly string[]): OfficerHubState
  startManual(agent: Agent, request: Omit<OfficerReviewRequest, 'id'>): Readonly<{ ok: true; reviewId: string } | { ok: false; error: 'busy' | 'unavailable' }>
  startAsk(input: Parameters<NonNullable<Host['askOfficer']>>[0], delegate: OfficerDelegation): Promise<Readonly<{ decision: 'approve' | 'reject' | 'escalate'; reason?: string }> | undefined>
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
function clean(value: string): string { return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() }
function message(error: unknown): string { return error instanceof Error ? error.message : String(error) }

export function createOfficerHub(
  service: OfficerService,
  options: Readonly<{ ignoredProfileOfficerAsk?: boolean }> = {},
): OfficerHub {
  // A profile-level officerAsk was never part of the workspace policy or its
  // trust preview. It is now ignored rather than silently kept as a second,
  // invisible delegation path; the panel reports that fail-closed change.
  const configError = options.ignoredProfileOfficerAsk === true
    ? 'profile officerAsk is ignored; configure officerAsk in the workspace policy and confirm the change'
    : undefined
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
  const state = (sessionId: string, delegatedTools: readonly string[] = []): OfficerHubState => Object.freeze({
    entries: Object.freeze([...jobs.values()].filter(job => job.parentSessionId === sessionId)
      .sort((left, right) => right.startedAt - left.startedAt).slice(0, 12)
      .map(job => Object.freeze({
        id: job.id, kind: job.kind, title: job.title, parentSessionId: job.parentSessionId, state: job.state, startedAt: job.startedAt,
        ...(job.finishedAt === undefined ? {} : { finishedAt: job.finishedAt }), ...(job.decision === undefined ? {} : { decision: job.decision }),
        ...(job.error === undefined ? {} : { error: job.error }), ...(job.settledBy === undefined ? {} : { settledBy: job.settledBy }),
        ...(job.ask === undefined ? {} : { ask: job.ask }), ...(job.approval === undefined ? {} : { approval: job.approval }), ...(job.execution === undefined ? {} : { execution: job.execution }),
      }))),
    delegatedTools: Object.freeze([...new Set(delegatedTools.filter(tool =>
      typeof tool === 'string' && tool.length > 0 && tool.length <= 128 && !/[\u0000-\u001f\u007f]/.test(tool)))].sort()),
    ...(configError === undefined ? {} : { configError }),
  })
  const startManual = (agent: Agent, request: Omit<OfficerReviewRequest, 'id'>): Readonly<{ ok: true; reviewId: string } | { ok: false; error: 'busy' | 'unavailable' }> => {
    if (pendingFor(agent.session.id)) return Object.freeze({ ok: false, error: 'busy' })
    const id = 'officer-ui-' + randomUUID()
    const job: Job = { id, kind: 'manual', title: typeof request.title === 'string' ? request.title : 'Officer review', parentSessionId: agent.session.id, state: 'running', startedAt: Date.now() }
    pushJob(job)
    void service.review(agent, { ...request, id }).then(decision => settle(job, decision), error => fail(job, error))
    return Object.freeze({ ok: true, reviewId: id })
  }
  const startAsk = async (
    input: Parameters<NonNullable<Host['askOfficer']>>[0],
    delegate: OfficerDelegation,
  ): Promise<Readonly<{ decision: 'approve' | 'reject' | 'escalate'; reason?: string }> | undefined> => {
    if (delegate.allowedPaths.length === 0 || delegate.checkItems.length === 0) return undefined
    if (input.signal?.aborted || pendingFor(input.sessionId)) return undefined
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
  return Object.freeze({ state, startManual, startAsk, cancelSession, reportAsk, takeOver, cancel, dispose })
}
