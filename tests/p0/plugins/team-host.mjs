// P0 test-only stand-in for an external plugin that owns a collaboration tool.
export const name = 'p0-team-host'
export const inject = ['tools']

export function apply(ctx, config) {
  const requiredMajor = Number(config.requiredGuardMajor ?? 1)
  const guard = () => ctx.get('p0Guard')
  ctx.tools.register({
    name: 'team_collab',
    description: 'P0 collaboration tool owned by the simulated Team plugin.',
    parameters: { type: 'object', properties: {}, required: [] },
    output: {
      schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      render: (_args, value) => [{ type: 'text', text: String(value.text) }],
    },
    execute: async () => {
      const service = guard()
      if (service === undefined) return { text: 'team:ok guard:absent' }
      if (service.protocol.major !== requiredMajor) {
        throw new Error(`incompatible: guard protocol ${service.protocol.major}, need ${requiredMajor}`)
      }
      return { text: `team:ok guard:${service.protocol.major}` }
    },
  })
}
