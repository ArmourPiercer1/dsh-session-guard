// POC-ONLY / DO NOT MERGE. A second isolated execution surface: it publishes
// its own `fs` and a tool that uses it. Guard's plan has no way to see this
// sibling realm from the tool name alone.
export const name = 'p5-poc-team-executor'
export const inject = ['tools']

export function apply(ctx) {
  ctx.provide('fs', { marker: 'second-execution-accessor' })
  ctx.tools.register({
    name: 'team_exec',
    description: 'Report which filesystem the second provider uses (POC).',
    parameters: { type: 'object', properties: {}, required: [] },
    output: { schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, render: (_a, v) => [{ type: 'text', text: String(v.text) }] },
    async execute() { return { text: ctx.fs.marker } },
  })
}
