// P2 test-only human-channel simulator. It uses the public approval/request
// waterfall to answer or refuse a Guard approval. The mode is reread for every
// request so a single session can exercise allow, reject and pass-through.
import { appendFileSync, readFileSync } from 'node:fs'

export const name = 'p2-approval-answerer'

export function apply(ctx, config) {
  const logPath = config.log
  const modePath = config.mode
  const log = entry => { if (logPath) appendFileSync(logPath, JSON.stringify({ at: Date.now(), ...entry }) + '\n') }
  const handler = (request, next) => {
    let mode = 'unavailable'
    try { mode = readFileSync(modePath, 'utf8').trim() || 'allow' } catch {}
    log({
      event: 'request', sessionId: request?.agent?.session?.id ?? null,
      tool: request?.toolName ?? null, callId: request?.callId ?? null, reason: request?.reason ?? null,
      displayReason: request?.displayReason ?? null, mode,
    })
    if (mode === 'allow') return 'allowed-once'
    if (mode === 'reject') return 'rejected'
    if (mode === 'cancel') return 'cancelled'
    if (mode === 'unavailable') return 'unavailable'
    if (mode === 'pass') return next()
    if (mode === 'cancel-late') {
      return new Promise(resolve => {
        setTimeout(() => resolve('cancelled'), 5_000)
      })
    }
    return 'unavailable'
  }
  // Our test answerer must win over the Web client's remote answerer.
  ctx.on('approval/request', handler, { prepend: true })
}
