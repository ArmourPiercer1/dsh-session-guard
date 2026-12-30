// POC-ONLY / DO NOT MERGE. A tools-only provider standing in for Team's
// collaboration surface. It provides no resource execution services and does
// not import Team source or data.
import { appendFileSync } from 'node:fs'

export const name = 'p5-poc-team-tools'
export const inject = ['tools']

export function apply(ctx, config = {}) {
  const log = config.log
  const write = entry => { if (log) appendFileSync(log, JSON.stringify({ at: Date.now(), ...entry }) + '\n') }
  ctx.tools.register({
    name: 'team_status',
    description: 'Read a simulated Team member status. This tool is not a resource executor.',
    parameters: { type: 'object', properties: {}, required: [] },
    output: {
      schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      render: (_args, value) => [{ type: 'text', text: String(value.text) }],
    },
    async execute() {
      write({ event: 'team-status' })
      return { text: 'team:member=alice;state=ready' }
    },
  })
  ctx.effect(() => () => write({ event: 'team-tools-disposed' }))
  write({ event: 'team-tools-started' })
}
