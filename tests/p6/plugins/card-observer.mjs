// P6 test-only observer for tool results involved in approval-card checks.
import { appendFileSync } from 'node:fs'

export const name = 'p6-card-observer'
export const inject = ['tools']

export function apply(ctx, config = {}) {
  const watched = new Set(config.watch ?? [])
  const logPath = config.log
  const log = entry => { if (logPath) appendFileSync(logPath, JSON.stringify({ at: Date.now(), ...entry }) + '\n') }
  ctx.on('tools/result', (exec, result) => {
    if (!watched.has(exec.name)) return
    const text = (result.content ?? []).filter(block => block?.type === 'text').map(block => block.text).join('\n')
    log({ event: 'tool-result', tool: exec.name, isError: result.isError === true, text: text.slice(0, 2000), arguments: exec.arguments })
  })
}
