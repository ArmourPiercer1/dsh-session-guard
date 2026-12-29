// P0 test-only managed-session model tool. Its single call is a guarded
// request; the human decision arrives through the panel's owner endpoint.
export const name = 'p0-webguard-tools'
export const inject = ['p0GuardWeb', 'tools']

export function apply(ctx) {
  ctx.tools.register({
    name: 'guard_request',
    description: 'Request human approval for a guarded operation in this managed session.',
    parameters: {
      type: 'object',
      properties: { operation: { type: 'string' } },
      required: ['operation'],
    },
    output: {
      schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      render: (_args, value) => [{ type: 'text', text: String(value.text) }],
    },
    async execute(args, exec) {
      const decision = await ctx.p0GuardWeb.request(exec.agent, args, exec.signal)
      return { text: JSON.stringify(decision) }
    },
  })
}
