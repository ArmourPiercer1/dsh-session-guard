// P1 test-only observer. It adds no policy or tool; it records host-created
// Guard sessions and the results of the tools the real Guard product controls.
import { appendFileSync } from 'node:fs'

export const name = 'p1-guard-observer'
export const inject = ['agents', 'agentPresets', 'permissionPresets', 'sandboxPolicy', 'approval', 'tools']
const WATCHED = new Set(['read', 'write', 'edit', 'grep', 'glob', 'bash', 'web_search', 'web_fetch'])

export function apply(ctx, config) {
  const logPath = config.log
  const log = entry => { if (logPath) appendFileSync(logPath, JSON.stringify({ at: Date.now(), ...entry }) + '\n') }
  const override = (service, session) => { try { return service.overrideOf(session) ?? null } catch { return null } }
  ctx.on('agent-preset/selected', (sessionId, selection) => log({ event: 'preset-selected', sessionId, selection }))
  ctx.on('agent/created', ({ agent, source }) => {
    const header = agent.session.header
    log({
      event: 'agent-created', sessionId: agent.session.id, source,
      origin: header.origin ?? null, agentPreset: header.agentPreset ?? null,
      composedPreset: (() => { try { return ctx.agentPresets.composedPreset(agent.ctx) } catch { return null } })(),
      permission: (() => { try { return ctx.permissionPresets.current(agent.session) ?? null } catch { return null } })(),
      sandboxOverride: override(ctx.sandboxPolicy, agent.session),
      approvalOverride: override(ctx.approval, agent.session),
    })
  })
  ctx.on('tools/result', (exec, result) => {
    if (!WATCHED.has(exec.name)) return
    const text = (result.content ?? []).filter(block => block?.type === 'text').map(block => block.text).join('\n')
    log({ event: 'tool-result', sessionId: exec.agent?.session?.id ?? null, tool: exec.name, callId: exec.callId ?? null, isError: result.isError === true, text: text.slice(0, 2000), arguments: exec.arguments })
  })
  log({ event: 'started' })
}
