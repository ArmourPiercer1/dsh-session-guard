// P5.1 test-only trusted Team service. It does not import Team code or use a
// second provider; it exercises the public sessionGuard v1.2 protocol only.
export const name = 'p5-team-test-service'
export const inject = ['sessionGuard']

function tool(name, value) {
  return Object.freeze({
    name,
    description: `P5 test collaboration operation ${name}`,
    parameters: { type: 'object', properties: {}, required: [] },
    output: { schema: { type: 'string' }, render: (_input, text) => [{ type: 'text', text: String(text) }] },
    async execute() { return value },
  })
}

export async function apply(ctx) {
  const guard = ctx.sessionGuard
  const bindings = new Set()
  const tools = [
    { name: 'team_status', definition: tool('team_status', '{"state":"ready","member":"alice"}'), effect: 'collaboration' },
    { name: 'team_report', definition: tool('team_report', '{"reported":true}'), effect: 'collaboration' },
  ]
  const registration = ctx.sessionGuard.registerCollaborationSet({
    version: 1, protocol: 'dsh-agent-team/guard-collaboration', tools,
  })
  const ready = registration.then(result => {
    if (!result.ok) throw new Error(`test Team collaboration set failed: ${result.error.message}`)
    return result.value
  })
  const generations = new Map()
  ctx.provide('p5TestTeam', Object.freeze({
    ready,
    async bind(agent, options = {}) {
      const set = await ready
      const current = generations.get(agent.session.id) ?? 0
      const generation = options.generation ?? current + 1
      generations.set(agent.session.id, generation)
      const result = await ctx.sessionGuard.bindManagedSession({
        version: 1, setId: set.setId, agent,
        presetId: options.presetId ?? 'dsh-guard-managed-v040', sessionId: agent.session.id,
        instanceId: options.instanceId ?? 'instance-test', generation,
        teamId: options.teamId ?? 'team-test', memberId: options.memberId ?? 'member-test',
        role: options.role ?? 'member', allowedTools: options.allowedTools ?? ['team_status'],
        ...(options.ttlMs === undefined ? {} : { ttlMs: options.ttlMs }),
      })
      if (result.ok) bindings.add(result.value.bindingId)
      return result
    },
    async release(bindingId) {
      const result = await ctx.sessionGuard.releaseManagedSession({ bindingId })
      if (result.ok) bindings.delete(bindingId)
      return result
    },
    async status(bindingId) { return ctx.sessionGuard.statusManagedSession({ bindingId }) },
    async update(request) { return ctx.sessionGuard.updateManagedSession(request) },
  }))
  ctx.effect(() => async () => {
    for (const bindingId of bindings) {
      try { await guard.releaseManagedSession({ bindingId }) } catch {}
    }
    try {
      const set = await ready
      await guard.releaseCollaborationSet({ setId: set.setId })
    } catch {}
  })
}
