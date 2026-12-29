// P0 test-only controlled execution surface, mounted inside the managed agent
// preset. The tool bodies use real filesystem reads and real short processes;
// their policy check goes through the Guard service so an unloaded Guard
// leaves these tools unregistered (the preset exposes no native tools).
import { execFile } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

export const name = 'p0-guard-preset-tools'
export const inject = ['p0Guard', 'tools']

function filesUnder(root, path) {
  const entries = readdirSync(path, { withFileTypes: true })
  const out = []
  for (const entry of entries) {
    const full = join(path, entry.name)
    if (entry.isDirectory()) out.push(...filesUnder(root, full))
    else if (entry.isFile()) out.push(full)
  }
  return out
}

export function apply(ctx, config) {
  const allowedRoot = config.allowedRoot
  const delayMs = Number(config.delayMs ?? 0)
  const output = () => ({
    schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    render: (_args, value) => [{ type: 'text', text: String(value.text) }],
  })
  const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
  const definition = (name, description, parameters, body) => ({
    name, description, parameters,
    output: output(),
    execute: async (args, exec) => {
      const verdict = ctx.p0Guard.authorize(exec.agent, name, args)
      if (!verdict.allowed) throw new Error('denied: ' + verdict.reason)
      if (delayMs > 0) await sleep(delayMs)
      try {
        if (ctx.p0Guard.closed) throw new Error('denied: guard-closed')
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('denied:')) throw error
        throw new Error('denied: guard-closed')
      }
      return { text: await body(args, exec) }
    },
  })
  ctx.tools.register(definition(
    'grep',
    'Search one allowed test directory.',
    { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } }, required: ['pattern'] },
    async (args) => {
      const target = resolve(process.cwd(), args.path ?? '.')
      const rel = relative(allowedRoot, target)
      if (rel.startsWith('..') || rel.includes('..')) throw new Error('denied: grep-scope')
      if (!statSync(target).isDirectory()) throw new Error('grep target must be a directory')
      const pattern = new RegExp(String(args.pattern))
      const lines = []
      for (const file of filesUnder(allowedRoot, target)) {
        const content = readFileSync(file, 'utf8').split('\n')
        content.forEach((line, index) => {
          if (pattern.test(line)) lines.push(`${relative(process.cwd(), file)}:${index + 1}: ${line}`)
        })
      }
      return lines.join('\n') || 'no matches'
    },
  ))
  ctx.tools.register(definition(
    'bash',
    'Run one short command outside the protected read scope.',
    { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    (args) => new Promise((resolvePromise, reject) => {
      execFile('bash', ['-c', args.command], { cwd: process.cwd(), timeout: 5000 }, (error, stdout, stderr) => {
        if (error) reject(new Error('bash failed: ' + (stderr || error.message)))
        else resolvePromise(stdout)
      })
    }),
  ))
}
