// P3 test-only observer: records real host agents, their effective sandbox and
// approval overrides, disposal, and every tool result including Officer reads,
// skills and structured_output submissions.
import { appendFileSync } from 'node:fs'

export const name = 'p3-officer-observer'
export const inject = ['agents', 'agentPresets', 'sandboxPolicy', 'approval', 'tools']

export function apply(ctx, config) {
  const logPath = config.log
  const log = entry => { if (logPath) appendFileSync(logPath, JSON.stringify({ at: Date.now(), ...entry }) + '\n') }
  const override = (service, session) => { try { return service.overrideOf(session) ?? null } catch { return null } }
  ctx.on('agent-preset/selected', (sessionId, selection) => log({ event: 'preset-selected', sessionId, selection }))
  ctx.on('agent/created', ({ agent, source }) => {
    const header = agent.session.header
    log({
      event: 'agent-created', sessionId: agent.session.id, source: source ?? null,
      origin: header.origin ?? null, parentSession: header.parentSession ?? null,
      agentPreset: header.agentPreset ?? null,
      composedPreset: (() => { try { return ctx.agentPresets.composedPreset(agent.ctx) } catch { return null } })(),
      sandboxOverride: override(ctx.sandboxPolicy, agent.session),
      approvalOverride: override(ctx.approval, agent.session),
    })
  })
  ctx.on('agent/disposed', ({ agent }) => {
    try { log({ event: 'agent-disposed', sessionId: agent.session.id, composedPreset: ctx.agentPresets.composedPreset(agent.ctx) }) } catch {
      log({ event: 'agent-disposed', sessionId: agent.session.id })
    }
  })
  ctx.on('tools/pre-execute', (exec, next) => {
    if (exec?.agent?.session?.header?.origin === 'subagent') {
      log({
        event: 'pre-execute', sessionId: exec.agent.session.id, tool: exec.name, callId: exec.callId ?? null,
        sandboxOverride: override(ctx.sandboxPolicy, exec.agent.session),
      })
    }
    return next()
  })
  ctx.on('tools/result', (exec, result) => {
    const text = (result.content ?? []).filter(block => block?.type === 'text').map(block => block.text).join('\n')
    log({
      event: 'tool-result', sessionId: exec.agent?.session?.id ?? null, tool: exec.name, callId: exec.callId ?? null,
      isError: result.isError === true, text: text.slice(0, 4000), arguments: exec.arguments,
    })
  })
  log({ event: 'started' })
}
