// Test-only host plugin: registers many ordinary plugin tools at the Host
// registry. These tools are intentionally not built-in Guard capabilities;
// external policy support must opt them in explicitly.
export const name = 'p6-extra-tools'
export const inject = ['tools']

export function apply(ctx, config = {}) {
  const prefix = String(config.prefix ?? 'p6_extra')
  const count = Number(config.count ?? 100)
  if (!Number.isSafeInteger(count) || count < 0 || count > 1000) throw new Error('invalid extra tool count')
  const disposers = []
  for (let index = 0; index < count; index += 1) {
    const name = `${prefix}_${String(index).padStart(3, '0')}`
    disposers.push(ctx.tools.register({
      name,
      description: `P6 test-only external tool ${index}.`,
      parameters: {
        type: 'object', additionalProperties: false,
        properties: { marker: { type: 'string', description: 'Echoed marker.' } },
      },
      output: {
        schema: {
          type: 'object', additionalProperties: false, required: ['tool', 'marker'],
          properties: { tool: { type: 'string' }, marker: { type: 'string' } },
        },
        render: (_args, value) => [{ type: 'text', text: `${value.tool}:${value.marker}` }],
      },
      async execute(args) { return { tool: name, marker: String(args?.marker ?? '') } },
    }))
  }
  ctx.effect(() => () => { for (const dispose of disposers.splice(0)) dispose() })
}
