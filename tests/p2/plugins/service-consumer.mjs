// P2 test-only consumer plugin. It exercises the public sessionGuard service
// through owner fetch routes, so the host, Guard plugin, service and consumer
// are all real Cordis plugins; only the LLM is scripted.
import { appendFileSync } from 'node:fs'

export const name = 'p2-service-consumer'
export const inject = ['sessionGuard', 'connection']

export function apply(ctx, config) {
  const logPath = config.log
  const log = entry => { if (logPath) appendFileSync(logPath, JSON.stringify({ at: Date.now(), ...entry }) + '\n') }
  const service = ctx.sessionGuard
  const routes = []
  routes.push(ctx.connection.fetch.register({
    path: '/api/p2-consumer', methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      let body
      try { body = await request.json() } catch { return Response.json({ ok: false, error: { code: 'INVALID_REQUEST', message: 'invalid JSON' } }, { status: 400 }) }
      const action = body?.action
      let result
      try {
        if (action === 'capabilities') result = { ok: true, value: service.capabilities() }
        else if (action === 'establish') result = await service.establish(body)
        else if (action === 'update') result = await service.update(body)
        else if (action === 'revoke') result = await service.revoke(body)
        else if (action === 'close') result = await service.close(body)
        else result = { ok: false, error: { code: 'INVALID_REQUEST', message: 'unknown action' } }
      } catch (error) {
        result = { ok: false, error: { code: 'UNAVAILABLE', message: error instanceof Error ? error.message : String(error) } }
      }
      log({ event: 'action', action, result })
      return Response.json(result)
    },
  }))
  ctx.effect(() => async () => { for (const dispose of routes) await dispose() })
  log({ event: 'started' })
}
