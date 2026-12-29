// P0 test-only negative probes for host and Guard identity boundaries. It is
// mounted after the Guard host row; its p0Guard injection guarantees its
// agent/created listener is registered after the Guard listener.
import { appendFileSync } from 'node:fs'

export const name = 'p0-negative-probe'
export const inject = ['agentPresets', 'agents', 'p0Guard']

export function apply(ctx, config) {
  const logPath = config.log
  const log = entry => {
    if (logPath) appendFileSync(logPath, JSON.stringify({ at: Date.now(), ...entry }) + '\n')
  }
  let checked = false
  ctx.on('agent/created', async ({ agent, source }) => {
    if (checked) return
    if (source !== 'startup') return
    if (ctx.agentPresets.composedPreset(agent.ctx) !== 'p0-guard') return
    checked = true
    if (!ctx.p0Guard.isBound(agent)) {
      log({ check: 'binding-visible', ok: false, detail: 'managed agent was not bound before the probe listener' })
      return
    }
    log({ check: 'binding-before-execution', ok: true, detail: source })
    // 1. Host refuses a second declaration with the same preset identity.
    try {
      const disposer = await ctx.agentPresets.register({ id: 'p0-guard', name: 'duplicate probe', plugins: [] })
      if (typeof disposer === 'function') await disposer()
      log({ check: 'duplicate-preset', ok: false, detail: 'second registration was accepted' })
    } catch (error) {
      log({ check: 'duplicate-preset', ok: true, detail: String(error?.message ?? error).slice(0, 200) })
    }
    // 2. Guard refuses a second binding for the same host-verified agent.
    try {
      ctx.p0Guard.bindForTest(agent)
      log({ check: 'duplicate-binding', ok: false, detail: 'second binding was accepted' })
    } catch (error) {
      log({ check: 'duplicate-binding', ok: true, detail: String(error?.message ?? error) })
    }
    // 3. Guard refuses a forged object carrying a real session identity.
    const forged = { session: { id: agent.session.id }, ctx: agent.ctx }
    try {
      ctx.p0Guard.bindForTest(forged)
      log({ check: 'forged-identity', ok: false, detail: 'forged agent was bound' })
    } catch (error) {
      log({ check: 'forged-identity', ok: true, detail: String(error?.message ?? error) })
    }
    const verdict = ctx.p0Guard.authorize(forged, 'grep', { path: 'allowed' })
    log({
      check: 'forged-authorization',
      ok: verdict.allowed === false && verdict.reason === 'guard-identity',
      detail: verdict.reason ?? 'allowed',
    })
  })
}
