// P0 D test-only observer. It does not add tools, permissions, or policy; it
// records the real host-created Team sessions and the Team tools' results.
import { appendFileSync } from 'node:fs'

export const name = 'p0-native-team-observer'
export const inject = ['agents', 'agentPresets', 'permissionPresets', 'sandboxPolicy', 'approval', 'tools']

export function apply(ctx, config) {
  const logPath = config.log
  const log = entry => {
    if (logPath) appendFileSync(logPath, JSON.stringify({ at: Date.now(), ...entry }) + '\n')
  }
  const override = (service, session) => {
    try { return service.overrideOf(session) ?? null } catch { return null }
  }
  ctx.on('agent/created', ({ agent, source }) => {
    const header = agent.session.header
    log({
      event: 'agent-created', sessionId: agent.session.id, source,
      origin: header.origin ?? null, parentSession: header.parentSession ?? null,
      agentPreset: header.agentPreset ?? null,
      composedPreset: (() => { try { return ctx.agentPresets.composedPreset(agent.ctx) } catch { return null } })(),
      permission: (() => { try { return ctx.permissionPresets.current(agent.session) ?? null } catch { return null } })(),
      sandboxOverride: override(ctx.sandboxPolicy, agent.session),
      approvalOverride: override(ctx.approval, agent.session),
      cwd: header.cwd ?? null,
    })
  })
  ctx.on('agent/disposed', ({ agent }) => {
    log({ event: 'agent-disposed', sessionId: agent.session.id })
  })
  ctx.on('tools/result', (exec, result) => {
    if (typeof exec.name !== 'string' || !(exec.name.startsWith('team_') || exec.name === 'read')) return
    const text = (result.content ?? []).filter(block => block?.type === 'text').map(block => block.text).join('\n')
    log({
      event: 'team-tool-result', sessionId: exec.agent?.session?.id ?? null,
      tool: exec.name, isError: result.isError === true, text: text.slice(0, 1200),
    })
  })
  log({ event: 'started' })
}
