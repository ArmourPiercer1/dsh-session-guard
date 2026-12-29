// P0 test-only human-entry host half: one versioned Guard service, an owner-only
// fetch endpoint guarded by a page nonce, a session revision, and a pending
// request state machine used by the panel and its approval card.
import { appendFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

export const name = 'p0-guard-web'
export const inject = ['connection', 'agents', 'agentPresets', 'permissionPresets', 'sandboxPolicy', 'approval', 'tools']

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

export function apply(ctx, config = {}) {
  const logPath = config.log
  const log = entry => {
    if (logPath) appendFileSync(logPath, JSON.stringify({ at: Date.now(), ...entry }) + '\n')
  }
  let revision = Number(config.initialRevision ?? 1)
  const adminNonce = randomUUID()
  const pending = new Map()
  const histories = new Map()
  const historyOf = sessionId => histories.get(sessionId) ?? []
  const record = (sessionId, entry) => {
    const list = histories.get(sessionId) ?? []
    list.push(entry)
    histories.set(sessionId, list)
    log({ event: 'history', sessionId, ...entry })
  }
  const publicRequest = entry => ({
    id: entry.id, sessionId: entry.sessionId, operation: entry.operation, tool: entry.tool,
    revision: entry.revision, createdAt: entry.createdAt, status: entry.status,
    stale: entry.revision !== revision,
  })
  const snapshot = sessionId => {
    const agent = ctx.agents.get(sessionId)
    const history = historyOf(sessionId)
    if (agent === undefined) {
      return {
        sessionId, exists: false, configRevision: revision, managed: false, preset: null,
        pending: [...pending.values()].filter(entry => entry.sessionId === sessionId).map(publicRequest),
        history,
      }
    }
    const session = agent.session
    let preset
    try { preset = ctx.agentPresets.composedPreset(agent.ctx) ?? ctx.agentPresets.presetForSession(session) } catch { preset = null }
    let permission
    try { permission = ctx.permissionPresets.current(session) } catch { permission = null }
    let sandbox
    try { sandbox = ctx.sandboxPolicy.overrideOf(session) ?? 'default' } catch { sandbox = null }
    let approval
    try { approval = ctx.approval.overrideOf(session) ?? 'ask' } catch { approval = null }
    let tools = []
    try { tools = ctx.tools.getAll(agent).map(definition => definition.name).sort() } catch {}
    return {
      sessionId, exists: true, configRevision: revision,
      managed: preset === 'guard-strict', preset,
      permission, sandbox, approval, tools,
      pending: [...pending.values()].filter(entry => entry.sessionId === sessionId).map(publicRequest),
      history,
    }
  }

  const service = {
    protocol: Object.freeze({ major: 1, minor: 0 }),
    get revision() { return revision },
    state: snapshot,
    request(agent, args, signal) {
      if (ctx.agents.get(agent?.session?.id) !== agent) throw new Error('guard: untrusted session')
      if (ctx.agentPresets.composedPreset(agent.ctx) !== 'guard-strict') throw new Error('guard: session is not managed')
      const sessionId = agent.session.id
      const id = randomUUID()
      const entry = {
        id, sessionId, operation: String(args?.operation ?? ''), tool: 'guard_request',
        revision, createdAt: Date.now(), status: 'pending',
      }
      log({ event: 'request', requestId: id, sessionId, operation: entry.operation, revision })
      return new Promise((resolve, reject) => {
        const onAbort = () => {
          if (pending.get(id) !== entry) return
          pending.delete(id)
          entry.status = 'cancelled'
          record(sessionId, { requestId: id, operation: entry.operation, outcome: 'cancelled', reason: 'aborted', revision: entry.revision, decidedAt: Date.now() })
          reject(new Error('guard request cancelled'))
        }
        entry.resolve = resolve
        entry.reject = reject
        entry.signal = signal
        entry.onAbort = onAbort
        pending.set(id, entry)
        if (signal?.aborted) { onAbort(); return }
        signal?.addEventListener?.('abort', onAbort, { once: true })
      })
    },
  }

  const authorized = request => request.headers.get('x-p0-guard-admin') === adminNonce
  const decide = payload => {
    const { sessionId, requestId, expectedRevision, decision, reason } = payload ?? {}
    if (typeof sessionId !== 'string' || sessionId === '' || typeof requestId !== 'string' || requestId === ''
      || !Number.isInteger(expectedRevision) || !['allow', 'deny'].includes(decision)) {
      return json({ error: 'invalid-decision' }, 400)
    }
    const entry = pending.get(requestId)
    if (entry === undefined) {
      const recorded = historyOf(sessionId).find(item => item.requestId === requestId)
      if (recorded !== undefined) return json({ error: 'already-decided', outcome: recorded.outcome }, 409)
      return json({ error: 'unknown-request' }, 404)
    }
    if (entry.sessionId !== sessionId) return json({ error: 'session-mismatch' }, 409)
    if (expectedRevision !== revision || entry.revision !== revision) {
      return json({ error: 'stale', revision, requestRevision: entry.revision }, 409)
    }
    pending.delete(requestId)
    entry.signal?.removeEventListener?.('abort', entry.onAbort)
    entry.status = 'decided'
    const outcome = {
      requestId, sessionId, operation: entry.operation, outcome: decision,
      reason: String(reason ?? ''), revision, decidedAt: Date.now(),
    }
    record(sessionId, outcome)
    entry.resolve({ decision, reason: outcome.reason, requestId, operation: entry.operation })
    return json({ ok: true, requestId, decision })
  }

  ctx.on('tools/result', (exec, result) => {
    if (exec.name !== 'bash' && !exec.name.startsWith('guard_')) return
    const text = (result.content ?? []).filter(block => block?.type === 'text').map(block => block.text).join('\n')
    log({
      event: 'tool-result', sessionId: exec.agent?.session?.id, tool: exec.name,
      isError: result.isError === true, text: text.slice(0, 500),
    })
  })
  ctx.on('webserver/index-inject', (table, peer) => {
    if (peer.interactions !== 'answer' || peer.principal?.kind !== 'owner') return
    table.push({ kind: 'global', name: '__P0_GUARD_ADMIN__', value: adminNonce })
  })

  const routes = [
    ctx.connection.fetch.register({
      path: '/api/p0-guard/state', methods: ['GET'], requestBody: 'buffered',
      fetch: async request => {
        if (!authorized(request)) return json({ error: 'guard-admin-required' }, 403)
        const sessionId = new URL(request.url).searchParams.get('sessionId')
        if (sessionId === null || sessionId === '') return json({ error: 'missing-session' }, 400)
        return json(snapshot(sessionId))
      },
    }),
    ctx.connection.fetch.register({
      path: '/api/p0-guard/decide', methods: ['POST'], requestBody: 'buffered',
      fetch: async request => {
        if (!authorized(request)) return json({ error: 'guard-admin-required' }, 403)
        let payload
        try { payload = await request.json() } catch { return json({ error: 'invalid-json' }, 400) }
        return decide(payload)
      },
    }),
    ctx.connection.fetch.register({
      path: '/api/p0-guard/config', methods: ['POST'], requestBody: 'buffered',
      fetch: async request => {
        if (!authorized(request)) return json({ error: 'guard-admin-required' }, 403)
        revision += 1
        log({ event: 'config-change', revision })
        return json({ revision })
      },
    }),
  ]
  ctx.effect(() => {
    return async () => {
      for (const dispose of routes) await dispose()
    }
  }, 'p0 guard management endpoints')
  ctx.provide('p0GuardWeb', service)
  log({ event: 'started', protocolMajor: 1, initialRevision: revision })
}
