// P0 test-only officer tools. The read tool is confined to the registered
// script roots; escalation is exposed only in the negative probe scenario.
import { readFileSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'

export const name = 'p0-officer-tools'
export const inject = ['p0Approval', 'tools']

const textOutput = {
  schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  render: (_args, value) => [{ type: 'text', text: String(value.text) }],
}

export function apply(ctx, config) {
  const allowedRoots = (config.allowedRoots ?? []).map(root => resolve(root))
  const readTool = {
    name: 'read_script',
    description: 'Read one registered review script under the allowed roots.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    },
    output: textOutput,
    async execute(args, exec) {
      const verdict = ctx.p0Approval.authorizeOfficer(exec.agent, 'read_script', args)
      if (!verdict.allowed) throw new Error('denied: ' + verdict.reason)
      const requested = String(args.path ?? '')
      if (requested === '' || isAbsolute(requested)) throw new Error('denied: read-scope')
      const target = resolve(process.cwd(), requested)
      const inside = allowedRoots.some(root => {
        const rel = relative(root, target)
        return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
      })
      if (!inside) throw new Error('denied: read-scope')
      if (!statSync(target).isFile()) throw new Error('read target must be a regular file')
      return { text: readFileSync(target, 'utf8') }
    },
  }
  ctx.tools.register(readTool)
  if (config.exposeEscalation === true) {
    ctx.tools.register({
      name: 'officer_escalate',
      description: 'Ask the host approval channel for another decision (P0 negative probe).',
      parameters: { type: 'object', properties: {}, required: [] },
      output: textOutput,
      async execute(_args, exec) {
        const approval = ctx.get('approval')
        if (approval === undefined) throw new Error('approval service unavailable')
        const outcome = await approval.request({
          agent: exec.agent, toolName: 'officer_escalate', reason: 'recursive approval probe', signal: exec.signal,
        })
        return { text: String(outcome) }
      },
    })
  }
}
