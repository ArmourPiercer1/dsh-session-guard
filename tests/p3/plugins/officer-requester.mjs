// P3 test-only consumer. It exercises the guardOfficer service through owner
// fetch routes: start a one-request review, read its result, take over as the
// user, cancel, and inspect pending/live state. It is not registered as a model
// tool; the browser owner is the test's human channel.
import { appendFileSync } from 'node:fs'

export const name = 'p3-officer-requester'
export const inject = ['guardOfficer', 'agents', 'connection', 'agentPresets', 'sandboxPolicy']

export function apply(ctx, config) {
  const logPath = config.log
  const service = ctx.guardOfficer
  const jobs = new Map()
  const log = entry => { if (logPath) appendFileSync(logPath, JSON.stringify({ at: Date.now(), ...entry }) + '\n') }
  const routes = []
  const reply = value => Response.json(value)
  const jsonBody = async request => JSON.parse(await request.text())
  routes.push(ctx.connection.fetch.register({
    path: '/api/p3-officer/start', methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      let body
      try { body = await jsonBody(request) } catch { return reply({ ok: false, error: 'invalid-json' }) }
      const parent = ctx.agents.get(body.parentSessionId)
      if (parent === undefined) return reply({ ok: false, error: 'unknown-parent' })
      let promise
      try {
        promise = service.review(parent, body.request, body.timeoutMs === undefined ? {} : { timeoutMs: body.timeoutMs })
      } catch (error) {
        return reply({ ok: false, error: error instanceof Error ? error.message : String(error) })
      }
      const id = body.request?.id
      jobs.set(id, { promise, parentSessionId: body.parentSessionId })
      promise.catch(() => undefined)
      log({ event: 'start', id, parentSessionId: body.parentSessionId, title: body.request?.title })
      return reply({ ok: true, id })
    },
  }))
  routes.push(ctx.connection.fetch.register({
    path: '/api/p3-officer/result', methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      let body
      try { body = await jsonBody(request) } catch { return reply({ ok: false, error: 'invalid-json' }) }
      const job = jobs.get(body.id)
      if (job === undefined) return reply({ ok: false, error: 'unknown-job' })
      try {
        const decision = await job.promise
        jobs.delete(body.id)
        log({ event: 'result', id: body.id, decision })
        return reply({ ok: true, decision })
      } catch (error) {
        jobs.delete(body.id)
        const message = error instanceof Error ? error.message : String(error)
        log({ event: 'result-error', id: body.id, error: message })
        return reply({ ok: false, error: message })
      }
    },
  }))
  routes.push(ctx.connection.fetch.register({
    path: '/api/p3-officer/takeover', methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      let body
      try { body = await jsonBody(request) } catch { return reply({ ok: false, error: 'invalid-json' }) }
      const taken = service.takeOver(body.id, body.decision, body.reason)
      log({ event: 'takeover', id: body.id, decision: body.decision, taken })
      return reply({ ok: true, taken })
    },
  }))
  routes.push(ctx.connection.fetch.register({
    path: '/api/p3-officer/cancel', methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      let body
      try { body = await jsonBody(request) } catch { return reply({ ok: false, error: 'invalid-json' }) }
      const cancelled = service.cancel(body.id)
      log({ event: 'cancel', id: body.id, cancelled })
      return reply({ ok: true, cancelled })
    },
  }))
  routes.push(ctx.connection.fetch.register({
    path: '/api/p3-officer/state', methods: ['GET'], requestBody: 'buffered',
    fetch: async () => {
      const live = ctx.agents.list().map(agent => ({
        sessionId: agent.session.id, composedPreset: (() => { try { return ctx.agentPresets.composedPreset(agent.ctx) } catch { return null } })(),
        sandboxOverride: (() => { try { return ctx.sandboxPolicy.overrideOf(agent.session) ?? null } catch { return null } })(),
        origin: agent.session.header.origin ?? null, parentSession: agent.session.header.parentSession ?? null,
      }))
      return reply({ ok: true, live, pending: service.pending(), capabilities: service.capabilities() })
    },
  }))
  ctx.effect(() => async () => { for (const dispose of routes) await dispose() })
  log({ event: 'started', capabilities: service.capabilities() })
}
