import type { Agent, Host, Product } from './services.ts'
import { present } from './identity.ts'

type RuntimeServices = Readonly<{ fs: object; binding: object; subprocess?: object }>
type Generation = RuntimeServices & Readonly<{ state: { active: boolean } }>
type BindingService = Readonly<{ generation: number; fs: object; owns(agent: Agent): boolean }>
export const FS = 'fs',
  BINDING = 'managedBinding'

export function presetBinding(
  ctx: Host,
  id: string,
  product: Product,
  current: () => Generation | undefined,
) {
  function runtime(agent: Agent, gen: RuntimeServices): boolean {
    try {
      return (
        ctx.agentPresets.composedPreset(agent.ctx) === id &&
        ctx.agentPresets.presetForSession(agent.session) === id &&
        ctx.agentPresets.serviceFor(agent, FS) === gen.fs &&
        ctx.agentPresets.serviceFor(agent, BINDING) === gen.binding &&
        (!gen.subprocess || ctx.agentPresets.serviceFor(agent, 'subprocess') === gen.subprocess)
      )
    } catch {
      return false
    }
  }
  function ordinary(agent: Agent): boolean {
    try {
      const composed = ctx.agentPresets.composedPreset(agent.ctx),
        selected = ctx.agentPresets.presetForSession(agent.session)
      return typeof composed === 'string' && composed.length > 0 && composed === selected && composed !== id
    } catch {
      return false
    }
  }
  function handoff(_agent: Agent, _old: Generation | undefined): boolean {
    return false
  }
  function handedOff(agent: Agent, old: Generation | undefined): boolean {
    try {
      return handoff(agent, old)
    } catch {
      return false
    }
  }
  function ours(agent: Agent): boolean {
    if (agent.session.header.agentPreset === id) return true
    return (
      ctx.agentPresets.composedPreset(agent.ctx) === id ||
      ctx.agentPresets.presetForSession(agent.session) === id
    )
  }
  return { runtime, ordinary, handoff, handedOff, ours }
}
