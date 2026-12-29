// P0 test-only approval broker and officer context owner. It uses public host
// services: subagent activation with an independent preset and outputSchema,
// agent/created for binding, Session events for the read-only sandbox override,
// and direct disposal for cancel, timeout and user takeover. Its policy code is
// an interface probe, not the product state machine.
import { appendFileSync, existsSync, readFileSync, unlinkSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'

export const name = 'p0-officer-host'
export const inject = ['agents', 'agentPresets', 'subagents', 'sandboxPolicy', 'approval']

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    decision: { type: 'string', enum: ['approve', 'reject', 'escalate'] },
    reason: { type: 'string' },
    evidence: { type: 'array', items: { type: 'string' } },
  },
  required: ['decision', 'reason', 'evidence'],
  additionalProperties: false,
}

export function apply(ctx, config) {
  const logPath = config.log
  const officerPreset = config.officerPreset ?? 'p0-officer'
  const requesterPreset = config.requesterPreset ?? 'p0-requester'
  const allowedRoots = (config.allowedRoots ?? []).map(root => resolve(root))
  const log = entry => {
    if (logPath) appendFileSync(logPath, JSON.stringify({ at: Date.now(), ...entry }) + '\n')
  }
  const officers = new Map()
  const expectedParents = new Map()
  const reject = reason => ({ allowed: false, reason })
  const consumeExpected = parentId => {
    const count = expectedParents.get(parentId) ?? 0
    if (count <= 1) expectedParents.delete(parentId)
    else expectedParents.set(parentId, count - 1)
  }
  const disposeActivation = async activation => {
    let timer
    try {
      await Promise.race([
        activation.dispose(),
        new Promise((_, rejectTimeout) => {
          timer = setTimeout(() => rejectTimeout(new Error('officer dispose timeout')), 5_000)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  const service = {
    protocol: Object.freeze({ major: 1, minor: 0 }),
    isBound(agent) { return officers.get(agent?.session?.id) === agent },
    officerCount() { return officers.size },
    authorizeOfficer(agent, tool, args) {
      if (ctx.agents.get(agent?.session?.id) !== agent) return reject('officer-identity')
      if (officers.get(agent.session.id) !== agent) return reject('officer-unbound')
      if (ctx.agentPresets.composedPreset(agent.ctx) !== officerPreset) return reject('officer-preset')
      if (tool === 'read_script') {
        const requested = String(args?.path ?? '')
        if (requested === '' || isAbsolute(requested)) return reject('read-scope')
        const target = resolve(process.cwd(), requested)
        const inside = allowedRoots.some(root => {
          const rel = relative(root, target)
          return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
        })
        if (!inside) return reject('read-scope')
        return { allowed: true }
      }
      if (tool === 'officer_escalate') return { allowed: true }
      return reject('unknown-tool')
    },
    async review(parentAgent, request, requestSignal) {
      if (ctx.agents.get(parentAgent?.session?.id) !== parentAgent) throw new Error('review: untrusted requester')
      if (ctx.agentPresets.composedPreset(parentAgent.ctx) !== requesterPreset) throw new Error('review: wrong requester preset')
      log({ event: 'review-request', parentSessionId: parentAgent.session.id, request })
      const cancel = new AbortController()
      const combined = requestSignal ? AbortSignal.any([requestSignal, cancel.signal]) : cancel.signal
      const prompt = [{
        type: 'text',
        text: `P0-OFFICER review request\n${JSON.stringify(request)}\nAllowed roots: ${allowedRoots.join(', ')}\nRead the two script layers, load the approved review skill, and submit your structured decision.`,
      }]
      const expectedParent = parentAgent.session.id
      expectedParents.set(expectedParent, (expectedParents.get(expectedParent) ?? 0) + 1)
      let activation
      try {
        activation = await ctx.subagents.startActivation({
          provider: 'spawn', label: 'officer', name: 'officer', parent: parentAgent,
          prompt, signal: combined, delivery: 'caller', agentPreset: officerPreset,
          outputSchema: OUTPUT_SCHEMA,
        })
      } catch (error) {
        consumeExpected(expectedParent)
        log({ event: 'spawn-failed', error: String(error?.message ?? error) })
        throw error
      }
      const childId = activation.childId
      if (!officers.has(childId)) {
        consumeExpected(expectedParent)
        log({ event: 'spawn-untrusted', parentSessionId: expectedParent, childId })
        throw new Error('officer: activation was not bound from the trusted source')
      }
      log({ event: 'spawned', parentSessionId: parentAgent.session.id, childId })
      const resultPromise = activation.result.then(
        result => ({ kind: 'result', result }),
        error => ({ kind: 'error', error }),
      )
      const cleanups = []
      const candidates = [resultPromise]
      if (config.timeoutMs !== undefined) {
        let timer
        candidates.push(new Promise(resolveTimeout => {
          timer = setTimeout(() => resolveTimeout({ kind: 'timeout' }), Number(config.timeoutMs))
        }))
        cleanups.push(() => clearTimeout(timer))
      }
      if (config.takeoverTrigger) {
        let timer
        candidates.push(new Promise(resolveHuman => {
          timer = setInterval(() => {
            if (!existsSync(config.takeoverTrigger)) return
            let decision
            try { decision = JSON.parse(readFileSync(config.takeoverTrigger, 'utf8')) } catch { decision = { decision: 'reject', reason: 'human-takeover' } }
            try { unlinkSync(config.takeoverTrigger) } catch {}
            clearInterval(timer)
            resolveHuman({ kind: 'human', decision })
          }, 25)
        }))
        cleanups.push(() => clearInterval(timer))
      }
      if (config.cancelTrigger) {
        let timer
        candidates.push(new Promise(resolveCancelTrigger => {
          timer = setInterval(() => {
            if (!existsSync(config.cancelTrigger)) return
            try { unlinkSync(config.cancelTrigger) } catch {}
            clearInterval(timer)
            resolveCancelTrigger({ kind: 'cancel' })
          }, 25)
        }))
        cleanups.push(() => clearInterval(timer))
      }
      if (requestSignal) {
        candidates.push(new Promise(resolveAbort => {
          if (requestSignal.aborted) return resolveAbort({ kind: 'cancel' })
          requestSignal.addEventListener('abort', () => resolveAbort({ kind: 'cancel' }), { once: true })
        }))
      }
      let winner
      let late
      try {
        winner = await Promise.race(candidates)
        for (const cleanup of cleanups) cleanup()
        if (winner.kind === 'result') {
          const result = winner.result
          log({ event: 'officer-result', childId, stopReason: result?.stopReason, structured: result?.structured === undefined ? null : result.structured })
          await disposeActivation(activation)
          log({ event: 'disposed', childId, liveAgents: ctx.agents.list().map(agent => agent.session.id) })
          if (result?.stopReason !== 'completed' || result?.structured === undefined) {
            return { decision: 'escalate', reason: `officer-${result?.stopReason ?? 'unknown'}`, evidence: [] }
          }
          return result.structured
        }
        if (winner.kind === 'human') {
          log({ event: 'human-takeover', childId, decision: winner.decision })
          await disposeActivation(activation)
          const lateResult = await resultPromise.catch(() => undefined)
          late = lateResult?.kind === 'result' ? lateResult.result : lateResult
          log({ event: 'late-officer-result', childId, stopReason: late?.stopReason ?? null, structured: late?.structured === undefined ? null : late?.structured })
          log({ event: 'disposed', childId, liveAgents: ctx.agents.list().map(agent => agent.session.id) })
          return winner.decision
        }
        if (winner.kind === 'timeout') {
          log({ event: 'timeout', childId })
          await disposeActivation(activation)
          const lateResult = await resultPromise.catch(() => undefined)
          late = lateResult?.kind === 'result' ? lateResult.result : lateResult
          log({ event: 'late-officer-result', childId, stopReason: late?.stopReason ?? null, structured: late?.structured === undefined ? null : late.structured })
          log({ event: 'disposed', childId, liveAgents: ctx.agents.list().map(agent => agent.session.id) })
          return { decision: 'escalate', reason: 'timeout', evidence: [] }
        }
        if (winner.kind === 'cancel') {
          log({ event: 'cancel', childId })
          cancel.abort()
          await disposeActivation(activation)
          const lateResult = await resultPromise.catch(() => undefined)
          late = lateResult?.kind === 'result' ? lateResult.result : lateResult
          log({ event: 'late-officer-result', childId, stopReason: late?.stopReason ?? null, structured: late?.structured === undefined ? null : late.structured })
          log({ event: 'disposed', childId, liveAgents: ctx.agents.list().map(agent => agent.session.id) })
          throw new Error('officer review cancelled')
        }
        if (winner.kind === 'error') {
          log({ event: 'officer-error', childId, error: String(winner.error?.message ?? winner.error) })
          await disposeActivation(activation).catch(() => undefined)
          throw winner.error
        }
      } catch (error) {
        for (const cleanup of cleanups) cleanup()
        throw error
      }
    },
  }

  ctx.provide('p0Approval', service)
  ctx.on('agent/created', ({ agent, source }) => {
    if (source !== 'startup' && source !== 'resume') return
    if (ctx.agentPresets.composedPreset(agent.ctx) !== officerPreset) return
    if (ctx.agents.get(agent.session.id) !== agent) throw new Error('officer: unregistered agent')
    if (officers.has(agent.session.id)) throw new Error('officer: duplicate binding')
    const header = agent.session.header
    const parentId = header.parentSession
    const expected = parentId === undefined ? 0 : (expectedParents.get(parentId) ?? 0)
    if (header.origin !== 'subagent' || expected <= 0) {
      log({
        event: 'officer-rejected', sessionId: agent.session.id, source,
        parentSession: parentId ?? null, origin: header.origin ?? null,
      })
      return
    }
    consumeExpected(parentId)
    // A delegated child inherits the parent's explicit sandbox override, which
    // can be danger-full-access. Guard owns this officer and closes that
    // inheritance before the child's first step.
    agent.session.append('sandbox/mode', { mode: 'read-only' })
    officers.set(agent.session.id, agent)
    log({
      event: 'officer-bound', sessionId: agent.session.id, source, parentSession: parentId,
      sandbox: ctx.sandboxPolicy.overrideOf(agent.session),
      approval: ctx.approval.overrideOf(agent.session),
      preset: ctx.agentPresets.composedPreset(agent.ctx),
    })
  })
  ctx.on('agent/disposed', ({ agent }) => {
    if (officers.get(agent.session.id) === agent) {
      officers.delete(agent.session.id)
      log({ event: 'officer-released', sessionId: agent.session.id })
    }
  })
  log({ event: 'started', protocolMajor: 1, officerPreset, requesterPreset })
}
