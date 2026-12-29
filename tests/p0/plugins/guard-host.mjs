// P0 test-only Guard shell. It proves a host plugin can own a session-scoped
// execution surface through public services (ctx.provide, ctx.on,
// ctx.agentPresets.composedPreset, ctx.agents.get). Real sandbox backends are
// deliberately out of scope here and are implemented in the product layers.
import { appendFileSync, existsSync, readFileSync, unlinkSync } from 'node:fs'
import { resolve, relative, isAbsolute } from 'node:path'

export const name = 'p0-guard-host'
export const inject = ['agents', 'agentPresets']

const MAJOR = 1
const PRESET = 'p0-guard'

export async function apply(ctx, config) {
  const allowedRoot = config.allowedRoot
  const logPath = config.log
  const log = entry => {
    if (logPath) appendFileSync(logPath, JSON.stringify({ at: Date.now(), ...entry }) + '\n')
  }
  if (Number(config.startDelayMs ?? 0) > 0) {
    await new Promise(resolve => setTimeout(resolve, Number(config.startDelayMs)))
  }
  const bindings = new Map()
  let closed = false
  let revokedReason
  const reject = (reason) => ({ allowed: false, reason })
  const service = {
    protocol: Object.freeze({ major: MAJOR, minor: 0 }),
    get closed() { return closed },
    get revokedReason() { return revokedReason },
    isBound(agent) {
      const binding = bindings.get(agent?.session?.id)
      return closed !== true && binding === agent
    },
    bindingCount() { return bindings.size },
    authorize(agent, tool, args) {
      const verdict = (() => {
        if (closed) return reject('guard-closed')
        if (revokedReason !== undefined) return reject('guard-revoked')
        if (ctx.agents.get(agent?.session?.id) !== agent) return reject('guard-identity')
        if (!this.isBound(agent)) return reject('guard-unbound')
        const preset = ctx.agentPresets.composedPreset(agent.ctx)
        if (preset !== PRESET) return reject('guard-preset')
        if (tool === 'grep') {
          const requested = String(args?.path ?? '.')
          if (isAbsolute(requested)) return reject('grep-scope')
          const resolved = resolve(process.cwd(), requested)
          const rel = relative(allowedRoot, resolved)
          if (rel.startsWith('..') || isAbsolute(rel)) return reject('grep-scope')
          return { allowed: true }
        }
        if (tool === 'bash') {
          const command = String(args?.command ?? '')
          if (command.includes(allowedRoot) || /(?:^|[\/\s])allowed(?:[\/\s]|$)/.test(command)) {
            return reject('bash-scope')
          }
          return { allowed: true }
        }
        return reject('unknown-tool')
      })()
      log({ event: 'authorize', sessionId: agent?.session?.id, tool, allowed: verdict.allowed, reason: verdict.reason })
      return verdict
    },
    revoke(reason) {
      revokedReason = reason ?? 'revoked'
      bindings.clear()
      log({ event: 'revoke', reason: revokedReason, removed: true })
    },
    // test-only introspection for negative binding probes
    bindForTest(agent) {
      if (closed) throw new Error('guard-closed')
      const id = agent?.session?.id
      if (typeof id !== 'string' || id.length === 0 || ctx.agents.get(id) !== agent) throw new Error('guard-identity')
      if (bindings.has(id)) throw new Error('guard-duplicate-binding')
      bindings.set(id, agent)
      return () => bindings.delete(id)
    },
  }
  ctx.effect(() => () => {
    closed = true
    bindings.clear()
    log({ event: 'close' })
  })
  ctx.on('agent/created', ({ agent, source }) => {
    if (closed) return
    if (source !== 'startup' && source !== 'resume') return
    if (ctx.agentPresets.composedPreset(agent.ctx) !== PRESET) return
    const id = agent.session.id
    if (ctx.agents.get(id) !== agent) throw new Error('guard: unregistered agent')
    if (bindings.has(id)) throw new Error('guard: duplicate binding')
    bindings.set(id, agent)
    log({ event: 'bind', sessionId: id, source, preset: PRESET })
  })
  ctx.on('agent/disposed', ({ agent }) => {
    if (bindings.get(agent.session.id) === agent) {
      bindings.delete(agent.session.id)
      log({ event: 'release', sessionId: agent.session.id })
    }
  })
  if (config.trigger) {
    ctx.effect(() => {
      const timer = setInterval(() => {
        if (!existsSync(config.trigger)) return
        let action = 'revoke'
        try { action = readFileSync(config.trigger, 'utf8').trim() || 'revoke' } catch {}
        try { unlinkSync(config.trigger) } catch {}
        log({ event: 'trigger', action })
        if (action === 'revoke') service.revoke('human-revoke')
        else if (action === 'unload') ctx.fiber.dispose()
      }, 25)
      return () => clearInterval(timer)
    })
  }
  ctx.provide('p0Guard', service)
  log({ event: 'started', protocolMajor: MAJOR, preset: PRESET })
}
