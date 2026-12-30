import type { Registration } from '@dsh-session-guard/dsh-adapter'
import { randomBytes, randomUUID } from 'node:crypto'
import type { OfficerDecision, OfficerReviewRequest, OfficerService } from '@dsh-session-guard/officer'
import type { Challenge } from './trust.ts'
import { PolicyConflict, readPolicyDocument, writePolicyDocument, type PolicyVersion } from './config.ts'
import { PreviewAvailabilityError } from './preview.ts'

export type ReviewPort = Pick<Registration, 'id' | 'owns' | 'ready'> & Readonly<{
  begin(sessionId: string): Challenge | undefined
  accept(sessionId: string, challenge: Challenge): void
  cancel(sessionId: string): void
  reload(sessionId: string): Challenge | undefined
  details(sessionId: string): Readonly<{ trustRevision: number; preview: string; digest: string }>
  validatePolicy(sessionId: string, content: string): Readonly<{ preview: string; previewDigest: string; configDigest: string; revision: number }>
  invalidateWorkspace(sessionId: string): void
}>

type GuardRoutePeer = { principal?: { kind?: string }; interactions?: string; signal?: { aborted?: boolean } }
type GuardRouteRequest = { method?: string; headers: Readonly<Record<string, string | string[] | undefined>>; [Symbol.asyncIterator](): AsyncIterator<string | Uint8Array> }
type GuardRouteResponse = { readonly destroyed?: boolean; writeHead(status: number, headers: Record<string, string>): unknown; end(body?: string): unknown }
type GuardRouteAgent = Parameters<ReviewPort['owns']>[0]
type GuardRouteWorkspace = Readonly<{ path?: string; sessionIds?: readonly unknown[] }>
export type GuardWebHost = {
  effect(start: () => () => void): unknown
  on(event: 'webserver/index-inject', callback: (rows: unknown, peer: unknown) => void): unknown
  deviceHub?: { lookup(peer: GuardRoutePeer): unknown; hasPresence(peer: GuardRoutePeer): boolean }
  webServer: { getOrigin(): string; register(route: {
    kind: 'exact'; path: string; auth: 'required'
    handler(req: GuardRouteRequest, res: GuardRouteResponse, peer: GuardRoutePeer): unknown
  }): unknown }
  agents: { get(id: string): GuardRouteAgent | undefined }
  agentPresets: { presetForSession(session: GuardRouteAgent['session']): unknown; composedPreset(ctx: object): unknown }
  workspaceRegistry?: { list(): readonly GuardRouteWorkspace[] }
}
type GuardRouteChallenge = Readonly<{ token: string; preview: string; digest: string; expires: number }>
type GuardRouteAction = 'enable' | 'reload'
type GuardRouteObservation = 'paused' | 'needs-review' | 'changed'
type GuardRouteState = 'hidden' | 'trusted' | GuardRouteObservation
type GuardRouteStatus = Readonly<{ state: GuardRouteState; reason?: string }>
type GuardRouteKind = 'status' | 'preview' | 'details' | 'commit' | 'candidate' | 'policy' | 'policy-save' | 'officer-state' | 'officer-start' | 'officer-takeover' | 'officer-cancel'
type GuardRouteBinding = Readonly<{ agent: GuardRouteAgent; root: string }>
type GuardRoutePending = Readonly<{ peer: GuardRoutePeer; page: symbol; agent: GuardRouteAgent; root: string; challenge: GuardRouteChallenge; action: GuardRouteAction }>
type GuardRoutePolicyPending = Readonly<{ peer: GuardRoutePeer; page: symbol; agent: GuardRouteAgent; root: string; token: string; expected: PolicyVersion; content: string; digest: string; expires: number }>
type GuardOfficerJob = { id: string; title: string; parentSessionId: string; startedAt: number; state: 'running' | 'done' | 'error' | 'cancelled'; decision?: OfficerDecision; error?: string; finishedAt?: number }
type GuardOfficerStateEntry = Readonly<{ id: string; title: string; parentSessionId: string; startedAt: number; state: 'running' | 'done' | 'error' | 'cancelled'; decision?: OfficerDecision; error?: string; finishedAt?: number }>
type GuardRouteRecord = { agent: GuardRouteAgent; root: string; everTrusted: boolean; digest: string | undefined; observation: GuardRouteObservation | undefined }
type GuardRoutePatch = { everTrusted?: boolean; digest?: string | undefined; observation?: GuardRouteObservation | undefined }
type GuardRouteHandler = (form: URLSearchParams, id: string, peer: GuardRoutePeer, res: GuardRouteResponse) => void

export type OfficerPort = Pick<OfficerService, 'review' | 'takeOver' | 'cancel' | 'pending'>

export function registerGuardRoutes(host: GuardWebHost, activation: ReviewPort, officer?: OfficerPort): void {
  const limit = 256
  const pending = new Map<string, GuardRoutePending>()
  const policyPending = new Map<string, GuardRoutePolicyPending>()
  const officerJobs = new Map<string, GuardOfficerJob>()
  const records = new Map<string, GuardRouteRecord>()
  let pages = new WeakMap<GuardRoutePeer, symbol>()
  const attempt = <T>(action: () => T, fallback: T): T => { try { return action() } catch { return fallback } }
  const message = (error: unknown): string => error instanceof Error ? error.message : String(error)
  const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
  const isStrings = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every(item => typeof item === 'string')
  const send = (res: GuardRouteResponse, status: number, value: unknown): void => {
    try { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-frame-options': 'SAMEORIGIN' }); res.end(JSON.stringify(value)) } catch {}
  }
  const human = (peer: unknown): peer is GuardRoutePeer => {
    if (typeof peer !== 'object' || peer === null) return false
    const value = peer as GuardRoutePeer, hub = host.deviceHub
    return value.principal?.kind === 'owner' && value.interactions === 'answer' && !!value.signal && value.signal.aborted === false &&
      !!hub && attempt(() => !!hub.lookup(value) && hub.hasPresence(value), false)
  }
  const pageFor = (peer: GuardRoutePeer): symbol => {
    let page = pages.get(peer)
    if (page === undefined) { page = Symbol(); pages.set(peer, page) }
    return page
  }
  const binding = (id: string): GuardRouteBinding | undefined => {
    if (!id) return undefined
    const agent = attempt(() => host.agents.get(id), undefined)
    if (!agent || agent.session.id !== id) return undefined
    const cwd = agent.session.header?.cwd
    if (typeof cwd !== 'string' || !cwd) return undefined
    const roots = attempt<unknown>(() => host.workspaceRegistry?.list(), undefined)
    if (!Array.isArray(roots)) return undefined
    let root: string | undefined
    for (const raw of roots as readonly unknown[]) {
      if (typeof raw !== 'object' || raw === null) return undefined
      const entry = raw as GuardRouteWorkspace, ids = entry.sessionIds, path = entry.path
      if (!Array.isArray(ids) || !ids.every(value => typeof value === 'string' && value.length > 0)) return undefined
      if (!ids.includes(id)) continue
      if (root !== undefined || typeof path !== 'string' || !path) return undefined
      root = path
    }
    if (root === undefined || root !== cwd) return undefined
    if (attempt(() => host.agentPresets.presetForSession(agent.session), undefined) !== activation.id) return undefined
    if (attempt(() => host.agentPresets.composedPreset(agent.ctx), undefined) !== activation.id) return undefined
    return { agent, root }
  }
  const affectedSessions = (root: string): readonly string[] => {
    const found: string[] = []
    const roots = attempt<unknown>(() => host.workspaceRegistry?.list(), undefined)
    if (!Array.isArray(roots)) return found
    for (const raw of roots as readonly unknown[]) {
      if (typeof raw !== 'object' || raw === null) continue
      const entry = raw as GuardRouteWorkspace, path = entry.path, ids = entry.sessionIds
      if (path !== root || !Array.isArray(ids)) continue
      for (const rawId of ids) {
        if (typeof rawId !== 'string' || rawId.length === 0) continue
        const agent = attempt(() => host.agents.get(rawId), undefined)
        if (!agent || agent.session.id !== rawId) continue
        if (attempt(() => host.agentPresets.presetForSession(agent.session), undefined) !== activation.id) continue
        if (attempt(() => host.agentPresets.composedPreset(agent.ctx), undefined) !== activation.id) continue
        found.push(rawId)
      }
    }
    return found
  }
  const put = <T>(map: Map<string, T>, id: string, value: T): void => {
    map.delete(id); map.set(id, value)
    while (map.size > limit) { const oldest = map.keys().next().value; if (oldest === undefined) break; map.delete(oldest) }
  }
  const forget = (id: string): void => { if (id) { pending.delete(id); records.delete(id) } }
  const cancel = (id: string): void => { try { activation.cancel(id) } catch {} }
  const invalidateSameRoot = (id: string, root: string): void => {
    for (const [sessionId, ticket] of [...pending]) {
      if (sessionId === id || ticket.root !== root) continue
      pending.delete(sessionId); cancel(sessionId)
    }
    for (const [sessionId] of [...policyPending]) {
      if (sessionId !== id) {
        const ticket = policyPending.get(sessionId)
        if (ticket !== undefined && ticket.root === root) policyPending.delete(sessionId)
      }
    }
    for (const [sessionId, record] of [...records]) {
      if (sessionId === id || record.root !== root) continue
      put(records, sessionId, { ...record, observation: 'changed' })
    }
  }
  const sync = (id: string, live: GuardRouteBinding): void => {
    const record = records.get(id), ticket = pending.get(id)
    if (record && (record.agent !== live.agent || record.root !== live.root)) records.delete(id)
    if (ticket && (ticket.agent !== live.agent || ticket.root !== live.root)) pending.delete(id)
  }
  const remember = (id: string, live: GuardRouteBinding, patch: GuardRoutePatch): GuardRouteRecord => {
    const prior = records.get(id)
    const record: GuardRouteRecord = {
      agent: live.agent, root: live.root, everTrusted: patch.everTrusted ?? prior?.everTrusted ?? false,
      digest: 'digest' in patch ? patch.digest : prior?.digest, observation: 'observation' in patch ? patch.observation : prior?.observation,
    }
    put(records, id, record)
    return record
  }
  const statusFor = async (id: string, live: GuardRouteBinding): Promise<GuardRouteStatus> => {
    sync(id, live)
    const prior = records.get(id)
    if (attempt(() => activation.owns(live.agent), false)) {
      try { await activation.ready?.(live.agent) } catch (error) { return { state: 'paused', reason: message(error) } }
      pending.delete(id); remember(id, live, { everTrusted: true, observation: undefined }); return { state: 'trusted' }
    }
    if (prior?.observation === 'needs-review' || prior?.observation === 'changed') return { state: prior.observation }
    const ticket = pending.get(id)
    if (ticket) {
      const state = ticket.action === 'reload' ? 'changed' : 'needs-review'
      remember(id, live, { everTrusted: ticket.action === 'reload' ? true : prior?.everTrusted ?? false, observation: state })
      return { state }
    }
    let challenge: GuardRouteChallenge | undefined
    try { challenge = activation.begin(id) } catch (error) {
      pending.delete(id); remember(id, live, { observation: 'paused' }); return { state: 'paused', reason: message(error) }
    }
    if (challenge === undefined) {
      try { await activation.ready?.(live.agent) } catch (error) { return { state: 'paused', reason: message(error) } }
      remember(id, live, { everTrusted: true, observation: undefined })
      return { state: 'trusted' }
    }
    const state: GuardRouteObservation = prior?.everTrusted === true ? 'changed' : 'needs-review'
    remember(id, live, { observation: state }); return { state }
  }
  const previewFor = async (id: string, live: GuardRouteBinding, peer: GuardRoutePeer, res: GuardRouteResponse): Promise<void> => {
    sync(id, live)
    const prior = records.get(id)
    const active = prior?.everTrusted === true && attempt(() => activation.owns(live.agent), false)
    let challenge: GuardRouteChallenge | undefined
    try { challenge = prior?.everTrusted === true ? activation.reload(id) : activation.begin(id) } catch (error) {
      pending.delete(id); remember(id, live, { observation: 'paused' }); return send(res, 200, { id, outcome: 'unavailable', reason: message(error) })
    }
    if (challenge === undefined) {
      try { await activation.ready?.(live.agent) } catch (error) { return send(res, 200, { id, outcome: 'unavailable', reason: message(error) }) }
      pending.delete(id)
      remember(id, live, { everTrusted: true, observation: undefined, ...(active ? {} : { digest: undefined }) })
      return send(res, 200, { id, outcome: 'trusted' })
    }
    const action: GuardRouteAction = prior?.everTrusted === true ? 'reload' : 'enable', previous = action === 'reload' ? prior?.digest : undefined
    put(pending, id, { peer, page: pageFor(peer), agent: live.agent, root: live.root, challenge, action })
    remember(id, live, { observation: action === 'reload' ? 'changed' : 'needs-review' })
    return send(res, 200, { id, outcome: 'preview', challenge: challenge.token, digest: challenge.digest, preview: challenge.preview,
      expires: challenge.expires, action, ...(previous === undefined ? {} : { previous }) })
  }
  const commitFor = async (form: URLSearchParams, id: string, live: GuardRouteBinding, peer: GuardRoutePeer, res: GuardRouteResponse): Promise<void> => {
    sync(id, live)
    const token = form.get('challenge'), action = form.get('action'), ticket = pending.get(id)
    if (!ticket || ticket.peer !== peer || ticket.page !== pageFor(peer) || ticket.agent !== live.agent || ticket.root !== live.root ||
        ticket.challenge.token !== token) return send(res, 200, { outcome: 'invalid' })
    pending.delete(id)
    const observation = ticket.action === 'reload' ? 'changed' : 'needs-review'
    if (action === 'cancel') { cancel(id); remember(id, live, { observation }); return send(res, 200, { outcome: 'cancelled' }) }
    if (action !== ticket.action) { cancel(id); remember(id, live, { observation }); return send(res, 200, { outcome: 'invalid' }) }
    if (Date.now() >= ticket.challenge.expires) { cancel(id); remember(id, live, { observation }); return send(res, 200, { outcome: 'expired' }) }
    try {
      activation.accept(id, ticket.challenge)
      await activation.ready?.(live.agent)
    } catch (error) {
      const reason = message(error)
      const outcome = /changed/.test(reason) ? 'changed' : /expired/.test(reason) ? 'expired' : 'invalid'
      remember(id, live, { observation }); return send(res, 200, { outcome, reason })
    }
    const digest = ticket.challenge.digest
    remember(id, live, { everTrusted: true, digest, observation: undefined })
    return send(res, 200, { outcome: ticket.action === 'reload' ? 'reloaded' : 'enabled', digest })
  }
  host.effect(() => {
    const releases: Array<() => void> = []
    const track = (value: unknown): void => { if (typeof value === 'function') releases.push(value as () => void) }
    const cleanup = (): void => {
      for (const release of releases.splice(0).reverse()) { try { release() } catch {} }
      for (const job of officerJobs.values()) if (job.state === 'running') { try { officer?.cancel(job.id) } catch {} }
    officerJobs.clear(); pending.clear(); policyPending.clear(); records.clear(); pages = new WeakMap<GuardRoutePeer, symbol>()
    }
    try {
      track(host.on('webserver/index-inject', (_rows, peer) => {
        if (typeof peer !== 'object' || peer === null) return
        const key = peer as GuardRoutePeer; pages.set(key, Symbol())
        for (const [id, ticket] of pending) if (ticket.peer === key) pending.delete(id)
        for (const [id, ticket] of policyPending) if (ticket.peer === key) policyPending.delete(id)
      }))
      const route = (path: string, kind: GuardRouteKind, navigation: boolean, handle: GuardRouteHandler, options?: Readonly<{ keys?: string; maxBytes?: number }>): void => {
        const keys = options?.keys ?? (kind === 'commit' ? 'id,challenge,action' : 'id')
        const maxBytes = options?.maxBytes ?? 1024
        const reject = (res: GuardRouteResponse, status: number, id = ''): void => {
          const value = kind === 'status' ? { state: status >= 500 ? 'paused' : 'hidden', id }
            : kind === 'preview' ? { id, outcome: 'unavailable' } : { outcome: 'invalid' }
          send(res, status, value)
        }
        track(host.webServer.register({
          kind: 'exact', path, auth: 'required',
          async handler(req, res, peer) {
            let id = ''
            try {
              if (!human(peer) || req.method !== 'POST') return reject(res, 403)
              const origin = attempt(() => host.webServer.getOrigin(), undefined)
              if (!origin || req.headers.origin !== origin || req.headers['sec-fetch-site'] !== 'same-origin' ||
                  (navigation && (req.headers['sec-fetch-user'] !== '?1' || req.headers['sec-fetch-dest'] !== 'iframe' ||
                    req.headers['sec-fetch-mode'] !== 'navigate' || req.headers['content-type'] !== 'application/x-www-form-urlencoded'))) {
                return reject(res, 403)
              }
              let body = ''
              for await (const chunk of req) {
                body += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)
                if (body.length > maxBytes) return reject(res, 400)
              }
              const form = new URLSearchParams(body)
              if ([...form.keys()].join(',') !== keys) return reject(res, 400)
              id = form.get('id') ?? ''
              if (!human(peer) || res.destroyed === true) return reject(res, 403, id)
              await handle(form, id, peer, res)
            } catch { reject(res, 500, id) }
          },
        }))
      }
      route('/dsh-session-guard/status', 'status', false, async (_form, id, _peer, res) => {
        const live = binding(id)
        if (!live) { forget(id); return send(res, 200, { state: 'hidden', id }) }
        return send(res, 200, { ...(await statusFor(id, live)), id })
      })
      route('/dsh-session-guard/preview', 'preview', false, (_form, id, peer, res) => {
        const live = binding(id)
        if (!live) { forget(id); return send(res, 403, { id, outcome: 'unavailable' }) }
        return previewFor(id, live, peer, res)
      })
      route('/dsh-session-guard/details', 'details', false, (_form, id, _peer, res) => {
        const live = binding(id)
        if (!live) { forget(id); return send(res, 403, { id, outcome: 'unavailable' }) }
        try {
          const details = activation.details(id)
          return send(res, 200, { id, outcome: 'details', trustRevision: details.trustRevision, preview: details.preview, digest: details.digest })
        } catch (error) { return send(res, 200, { id, outcome: 'unavailable', reason: message(error) }) }
      })
      route('/dsh-session-guard/policy', 'policy', false, (_form, id, _peer, res) => {
        const live = binding(id)
        if (!live) { forget(id); return send(res, 403, { id, outcome: 'unavailable' }) }
        try {
          const document = readPolicyDocument(live.root)
          return send(res, 200, { id, outcome: 'policy', exists: document.exists, workspace: live.root, affectedSessions: affectedSessions(live.root),
            ...(document.exists ? { content: document.content, digest: document.digest } : {}) })
        } catch (error) { return send(res, 200, { id, outcome: 'unavailable', reason: message(error) }) }
      })
      route('/dsh-session-guard/policy-candidate', 'candidate', false, (form, id, peer, res) => {
        const live = binding(id)
        if (!live) { forget(id); return send(res, 403, { id, outcome: 'unavailable' }) }
        const content = form.get('content'), expectedDigest = form.get('expectedDigest') ?? ''
        if (typeof content !== 'string' || content.length === 0) return send(res, 200, { id, outcome: 'invalid', reason: 'provide a nonempty policy candidate' })
        if (expectedDigest !== '' && !/^[0-9a-f]{64}$/.test(expectedDigest)) return send(res, 200, { id, outcome: 'invalid', reason: 'provide the current policy digest or an empty digest for a missing policy' })
        let current
        try { current = readPolicyDocument(live.root) } catch (error) { return send(res, 200, { id, outcome: 'unavailable', reason: message(error) }) }
        const currentDigest = current.exists ? current.digest ?? '' : ''
        if (currentDigest !== expectedDigest) return send(res, 200, { id, outcome: 'stale', current: { exists: current.exists, digest: currentDigest } })
        try {
          const candidate = activation.validatePolicy(id, content)
          const token = randomBytes(32).toString('hex'), expires = Date.now() + 300_000
          put(policyPending, id, { peer, page: pageFor(peer), agent: live.agent, root: live.root, token, expected: { exists: current.exists, digest: current.digest }, content, digest: candidate.configDigest, expires })
          return send(res, 200, { id, outcome: 'candidate', challenge: token, preview: candidate.preview, previewDigest: candidate.previewDigest,
            configDigest: candidate.configDigest, revision: candidate.revision, expires, current: { exists: current.exists, digest: currentDigest } })
        } catch (error) {
          if (error instanceof PreviewAvailabilityError) return send(res, 200, { id, outcome: 'unavailable', reason: message(error) })
          return send(res, 200, { id, outcome: 'invalid', reason: message(error) })
        }
      }, { keys: 'id,content,expectedDigest', maxBytes: 16_384 })
      route('/dsh-session-guard/policy-save', 'policy-save', true, (form, id, peer, res) => {
        const live = binding(id)
        if (!live) { forget(id); return send(res, 403, { id, outcome: 'unavailable' }) }
        const token = form.get('challenge'), ticket = policyPending.get(id)
        if (!ticket || ticket.peer !== peer || ticket.page !== pageFor(peer) || ticket.agent !== live.agent ||
            ticket.root !== live.root || ticket.expires <= Date.now() || typeof token !== 'string' || ticket.token !== token) {
          if (ticket && ticket.expires <= Date.now()) policyPending.delete(id)
          return send(res, 200, { id, outcome: 'invalid' })
        }
        policyPending.delete(id)
        try {
          const document = writePolicyDocument(live.root, ticket.expected, ticket.content)
          try { activation.invalidateWorkspace(id) } catch {}
          invalidateSameRoot(id, live.root)
          pending.delete(id); cancel(id)
          return send(res, 200, { id, outcome: 'saved', exists: document.exists, digest: document.digest })
        } catch (error) {
          try { activation.invalidateWorkspace(id) } catch {}
          invalidateSameRoot(id, live.root)
          pending.delete(id); cancel(id)
          if (error instanceof PolicyConflict) {
            let current = { exists: false, digest: '' }
            try { const latest = readPolicyDocument(live.root); current = { exists: latest.exists, digest: latest.exists ? latest.digest ?? '' : '' } } catch {}
            return send(res, 200, { id, outcome: 'stale', current })
          }
          return send(res, 200, { id, outcome: 'unavailable', reason: message(error) })
        }
      }, { keys: 'id,challenge', maxBytes: 1024 })
      route('/dsh-session-guard/officer/state', 'officer-state', false, (_form, id, _peer, res) => {
        const live = binding(id)
        if (!live) { forget(id); return send(res, 403, { id, outcome: 'unavailable' }) }
        if (officer === undefined) return send(res, 200, { id, outcome: 'unavailable', reason: 'officer service unavailable' })
        const entries: GuardOfficerStateEntry[] = [...officerJobs.values()].filter(job => job.parentSessionId === id)
        const known = new Set(entries.map(entry => entry.id))
        for (const pending of officer.pending()) {
          if (pending.parentSessionId !== id || known.has(pending.id)) continue
          entries.push({ id: pending.id, title: 'Officer review', parentSessionId: id, startedAt: pending.startedAt, state: 'running' })
        }
        entries.sort((left, right) => right.startedAt - left.startedAt)
        return send(res, 200, { id, outcome: 'officer', entries: entries.slice(0, 12) })
      })
      route('/dsh-session-guard/officer/start', 'officer-start', false, (form, id, _peer, res) => {
        const live = binding(id)
        if (!live) { forget(id); return send(res, 403, { id, outcome: 'unavailable' }) }
        if (officer === undefined) return send(res, 200, { id, outcome: 'unavailable', reason: 'officer service unavailable' })
        const requestText = form.get('request')
        if (typeof requestText !== 'string' || requestText.length === 0) return send(res, 200, { id, outcome: 'invalid', reason: 'provide an officer review request' })
        let raw: unknown
        try { raw = JSON.parse(requestText) } catch { return send(res, 200, { id, outcome: 'invalid', reason: 'officer review request is not valid JSON' }) }
        if (!record(raw) || typeof raw.title !== 'string' || raw.title.length === 0 || !isStrings(raw.checkItems) || !isStrings(raw.allowedPaths) ||
            (raw.summary !== undefined && typeof raw.summary !== 'string') || (raw.skills !== undefined && !isStrings(raw.skills))) {
          return send(res, 200, { id, outcome: 'invalid', reason: 'officer review request has invalid fields' })
        }
        if (officer.pending().some(entry => entry.parentSessionId === id)) return send(res, 200, { id, outcome: 'busy', reason: 'another officer review is active for this session' })
        const reviewId = 'officer-ui-' + randomUUID()
        const request: OfficerReviewRequest = { id: reviewId, title: raw.title, checkItems: raw.checkItems, allowedPaths: raw.allowedPaths,
          ...(raw.summary === undefined ? {} : { summary: raw.summary }), ...(raw.skills === undefined ? {} : { skills: raw.skills }) }
        const startedAt = Date.now()
        const job: GuardOfficerJob = { id: reviewId, title: raw.title, parentSessionId: id, startedAt, state: 'running' }
        put(officerJobs, reviewId, job)
        void officer.review(live.agent, request).then(
          decision => { job.state = 'done'; job.decision = decision; job.finishedAt = Date.now() },
          error => { const text = message(error); job.state = /officer review cancelled/i.test(text) ? 'cancelled' : 'error'; job.error = text; job.finishedAt = Date.now() },
        )
        return send(res, 200, { id, outcome: 'started', reviewId })
      }, { keys: 'id,request', maxBytes: 16_384 })
      route('/dsh-session-guard/officer/takeover', 'officer-takeover', false, (form, id, _peer, res) => {
        const live = binding(id)
        if (!live) { forget(id); return send(res, 403, { id, outcome: 'unavailable' }) }
        if (officer === undefined) return send(res, 200, { id, outcome: 'unavailable', reason: 'officer service unavailable' })
        const reviewId = form.get('reviewId'), decision = form.get('decision')
        if (!reviewId || (decision !== 'approve' && decision !== 'reject' && decision !== 'escalate')) return send(res, 200, { id, outcome: 'invalid' })
        if (!officer.pending().some(entry => entry.id === reviewId && entry.parentSessionId === id)) return send(res, 200, { id, outcome: 'invalid', reason: 'review is not active for this session' })
        let taken = false
        try { taken = officer.takeOver(reviewId, decision) } catch { taken = false }
        return send(res, 200, { id, outcome: 'taken', taken })
      }, { keys: 'id,reviewId,decision', maxBytes: 1024 })
      route('/dsh-session-guard/officer/cancel', 'officer-cancel', false, (form, id, _peer, res) => {
        const live = binding(id)
        if (!live) { forget(id); return send(res, 403, { id, outcome: 'unavailable' }) }
        if (officer === undefined) return send(res, 200, { id, outcome: 'unavailable', reason: 'officer service unavailable' })
        const reviewId = form.get('reviewId')
        if (!reviewId) return send(res, 200, { id, outcome: 'invalid' })
        if (!officer.pending().some(entry => entry.id === reviewId && entry.parentSessionId === id)) return send(res, 200, { id, outcome: 'invalid', reason: 'review is not active for this session' })
        let cancelled = false
        try { cancelled = officer.cancel(reviewId) } catch { cancelled = false }
        return send(res, 200, { id, outcome: 'cancelled', cancelled })
      }, { keys: 'id,reviewId', maxBytes: 1024 })
      route('/dsh-session-guard/commit', 'commit', true, (form, id, peer, res) => {
        const live = binding(id)
        if (!live) { forget(id); return send(res, 403, { outcome: 'invalid' }) }
        return commitFor(form, id, live, peer, res)
      })
    } catch (error) { cleanup(); throw error }
    return cleanup
  })
}
