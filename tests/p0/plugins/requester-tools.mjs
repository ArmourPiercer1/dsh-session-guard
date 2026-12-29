// P0 test-only requester surface: one blocking request tool that hands the
// normalized request to the approval broker.
export const name = 'p0-requester-tools'
export const inject = ['p0Approval', 'tools']

export function apply(ctx) {
  ctx.tools.register({
    name: 'request_operation',
    description: 'Request review and execution of a guarded operation (P0 probe).',
    parameters: {
      type: 'object',
      properties: {
        operation: { type: 'string' },
        script: { type: 'string' },
      },
      required: ['operation'],
    },
    output: {
      schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      render: (_args, value) => [{ type: 'text', text: String(value.text) }],
    },
    async execute(args, exec) {
      const decision = await ctx.p0Approval.review(exec.agent, args, exec.signal)
      return { text: JSON.stringify(decision) }
    },
  })
}
