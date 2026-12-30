// P6 test-only host-global tools used to exercise the real approval card and
// its execution/no-execution boundary.
import { appendFileSync } from 'node:fs'

export const name = 'p6-card-tools'
export const inject = ['tools']

export function apply(ctx, config = {}) {
  const logPath = config.log
  const log = entry => { if (logPath) appendFileSync(logPath, JSON.stringify({ at: Date.now(), ...entry }) + '\n') }
  const make = name => ({
    name,
    description: `P6 approval-card test tool ${name}.`,
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { marker: { type: 'string', description: 'Marker to record when the tool executes.' } },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false, required: ['tool', 'marker'],
        properties: { tool: { type: 'string' }, marker: { type: 'string' } },
      },
      render: (_args, value) => [{ type: 'text', text: `${value.tool}:${value.marker}` }],
    },
    async execute(args) {
      const marker = String(args?.marker ?? '')
      log({ event: 'execute', tool: name, marker })
      return { tool: name, marker }
    },
  })
  const disposers = []
  for (const name of ['card_allow', 'card_ask', 'card_ask_repeat', 'card_deny']) disposers.push(ctx.tools.register(make(name)))
  ctx.effect(() => () => { for (const dispose of disposers.splice(0)) dispose() })
}
