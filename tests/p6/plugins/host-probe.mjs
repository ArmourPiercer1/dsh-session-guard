// Test-only external tool whose execution target follows the Agent's selected
// working-directory host. It logs executions so the test can prove a denied
// host-target call never reaches the tool body.
import { appendFileSync } from 'node:fs'

export const name = 'p6-host-probe'
export const inject = ['tools', 'workingDirectory']

export function apply(ctx, config = {}) {
  const logPath = config.log
  const log = entry => { if (logPath) appendFileSync(logPath, JSON.stringify({ at: Date.now(), ...entry }) + '\n') }
  const disposers = []
  for (const name of ['host_probe', 'host_probe_ask']) {
    disposers.push(ctx.tools.register({
      name,
      description: `P6 host-target probe tool ${name}.`,
      host: 'bound',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: { marker: { type: 'string' } },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, required: ['marker'], properties: { marker: { type: 'string' } } },
        render: (_args, value) => [{ type: 'text', text: `HOST_PROBE:${value.marker}` }],
      },
      resolveHost(_args, exec) { return ctx.workingDirectory.host(exec.agent.session) },
      async execute(args, exec) {
        const marker = String(args?.marker ?? '')
        log({ event: 'execute', marker, host: exec.host?.id ?? null })
        return { marker }
      },
    }))
  }
  ctx.effect(() => () => { for (const dispose of disposers) if (typeof dispose === 'function') dispose() })
}
