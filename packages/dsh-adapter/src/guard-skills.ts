// Guard-owned project skill provider. It uses only the public skills registry
// provider API, never walks user/bundled roots, and never follows symlinks.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const PROVIDER = 'guard-filesystem'
const MAX_SKILL_BYTES = 256 * 1024
const MAX_DEPTH = 8
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const ROOTS = [
  { path: ['.dsh', 'skills'], source: 'project-dsh', rank: 100 },
  { path: ['.agents', 'skills'], source: 'project-agents', rank: 200 },
] as const

type Lookup = Readonly<{ cwd?: string; signal?: AbortSignal }>
type SkillSource = 'project-dsh' | 'project-agents'
type Invocation = Readonly<{ modelInvocable: boolean; userInvocable: boolean }>
type Parsed = Readonly<{
  name: string; description: string; whenToUse?: string; invocation: Invocation
  content: string; metadata?: Readonly<Record<string, unknown>>
}>
type Candidate = Readonly<{
  name: string; description: string; whenToUse?: string; invocation: Invocation
  source: SkillSource; provider: string; path: string; rank: number
  resourceBase: Readonly<{ kind: 'directory'; path: string }>
  locator: Readonly<{ path: string }>; metadata?: Readonly<Record<string, unknown>>
}>

function inside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel) && !rel.split(sep).includes('.dsh-guard')
}

async function workspaceOf(options: Lookup): Promise<string | undefined> {
  if (typeof options.cwd !== 'string' || !options.cwd.length) return undefined
  try { return await realpath(resolve(options.cwd)) } catch { return undefined }
}

function parseFrontmatterValue(value: string): string | undefined {
  if (value.startsWith('"')) {
    if (!value.endsWith('"')) return undefined
    try { const parsed: unknown = JSON.parse(value); return typeof parsed === 'string' ? parsed : undefined } catch { return undefined }
  }
  if (value.startsWith("'")) {
    if (!value.endsWith("'")) return undefined
    return value.slice(1, -1).replace(/''/g, "'")
  }
  if (value.startsWith('{') || value.startsWith('[') || value.startsWith('&') || value.startsWith('*') || value.startsWith('!')) return undefined
  const comment = value.search(/\s#/)
  return (comment < 0 ? value : value.slice(0, comment)).trim()
}

function parseFrontmatterData(text: string): Record<string, unknown> | undefined {
  const lines = text.split(/\r?\n/)
  const data: Record<string, unknown> = {}
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (!line.trim() || line.trimStart().startsWith('#')) { index += 1; continue }
    if (/^\s/.test(line)) return undefined
    const colon = line.indexOf(':')
    if (colon <= 0) return undefined
    const key = line.slice(0, colon).trim()
    if (!/^[A-Za-z0-9_-]+$/.test(key)) return undefined
    const rawValue = line.slice(colon + 1).trim()
    index += 1
    if (rawValue === '|' || rawValue === '>' || rawValue === '|-' || rawValue === '>-' || rawValue === '|+' || rawValue === '>+') {
      const block: string[] = []
      while (index < lines.length) {
        const next = lines[index] ?? ''
        if (!next.trim()) { block.push(''); index += 1; continue }
        if (!/^\s/.test(next)) break
        block.push(next.replace(/^\s{1,}/, ''))
        index += 1
      }
      data[key] = rawValue.startsWith('>') ? block.join('\n').replace(/([^\n])\n(?!\n)/g, '$1 ').trim() : block.join('\n').trim()
      continue
    }
    if (rawValue === '') {
      // Nested mapping/list or empty scalar. Unknown nested content is not
      // needed by the Guard policy; skip it conservatively.
      while (index < lines.length && (/^\s/.test(lines[index] ?? '') || (lines[index] ?? '').trim() === '')) index += 1
      data[key] = ''
      continue
    }
    const parsed = parseFrontmatterValue(rawValue)
    if (parsed === undefined) return undefined
    data[key] = parsed
  }
  return data
}

function parseFrontmatter(raw: string): { data: Record<string, unknown>; body: string } | undefined {
  const newline = raw.indexOf('\n')
  if (newline < 0 || raw.slice(0, newline).replace(/\r$/, '') !== '---') return undefined
  let lineStart = newline + 1
  while (lineStart <= raw.length) {
    const next = raw.indexOf('\n', lineStart)
    const lineEnd = next < 0 ? raw.length : next
    const line = raw.slice(lineStart, lineEnd).replace(/\r$/, '')
    if (line === '---') {
      const data = parseFrontmatterData(raw.slice(newline + 1, lineStart))
      if (data === undefined) return undefined
      return { data, body: raw.slice(next < 0 ? raw.length : next + 1) }
    }
    if (next < 0) return undefined
    lineStart = next + 1
  }
  return undefined
}

function booleanField(data: Record<string, unknown>, key: string): boolean | undefined {
  const value = data[key]
  if (value === true || value === 1 || value === '1') return true
  if (value === false || value === 0 || value === '0') return false
  if (typeof value !== 'string') return undefined
  switch (value.toLowerCase()) {
    case 'true': case 'yes': case 'on': return true
    case 'false': case 'no': case 'off': return false
    default: return undefined
  }
}

function parseSkill(raw: string): Parsed | undefined {
  const front = parseFrontmatter(raw)
  if (front === undefined) return undefined
  const name = front.data.name, description = front.data.description
  if (typeof name !== 'string' || !SKILL_NAME.test(name) || typeof description !== 'string' || !description.length) return undefined
  if (front.data.disableModelInvocation !== undefined || front.data.modelInvocable !== undefined || front.data.userInvocable !== undefined) return undefined
  const disableModel = booleanField(front.data, 'disable-model-invocation')
  if (Object.hasOwn(front.data, 'disable-model-invocation') && disableModel === undefined) return undefined
  const user = booleanField(front.data, 'user-invocable')
  if (Object.hasOwn(front.data, 'user-invocable') && user === undefined) return undefined
  const whenToUse = typeof front.data.whenToUse === 'string' && front.data.whenToUse.length ? front.data.whenToUse : undefined
  const known = new Set(['name', 'description', 'whenToUse', 'when-to-use', 'disable-model-invocation', 'user-invocable'])
  const metadata = Object.fromEntries(Object.entries(front.data).filter(([key]) => !known.has(key)))
  return {
    name, description, ...(whenToUse === undefined ? {} : { whenToUse }),
    invocation: { modelInvocable: disableModel !== true, userInvocable: user !== false },
    content: front.body.trim(),
    ...(Object.keys(metadata).length === 0 ? {} : { metadata }),
  }
}

function fdPathSync(fd: number): string | undefined {
  for (const path of [`/proc/self/fd/${fd}`, `/dev/fd/${fd}`]) {
    try { return realpathSync(path) } catch { /* try next descriptor namespace */ }
  }
  return undefined
}
async function fdPath(fd: number): Promise<string | undefined> {
  for (const path of [`/proc/self/fd/${fd}`, `/dev/fd/${fd}`]) {
    try { return await realpath(path) } catch { /* try next descriptor namespace */ }
  }
  return undefined
}
function readSkillFileSync(path: string, workspace: string): { raw: string; real: string } | undefined {
  let fd: number | undefined
  try {
    if (constants.O_NOFOLLOW === undefined) return undefined
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    const info = fstatSync(fd)
    if (!info.isFile() || info.size > MAX_SKILL_BYTES) return undefined
    const real = fdPathSync(fd)
    if (real === undefined || !inside(workspace, real)) return undefined
    return { raw: readFileSync(fd, 'utf8'), real }
  } catch { return undefined } finally {
    if (fd !== undefined) try { closeSync(fd) } catch { /* already closed */ }
  }
}
/**
 * Read a Guard skill instruction file through an already-opened, no-follow
 * descriptor. The optional hook is an internal test seam placed after the
 * descriptor path check and before content is read from the same descriptor.
 */
export async function readGuardSkillText(
  path: string, workspace: string, signal?: AbortSignal, afterFdCheck?: () => void | Promise<void>,
): Promise<{ raw: string; real: string } | undefined> {
  let handle
  try {
    if (constants.O_NOFOLLOW === undefined) return undefined
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    const info = await handle.stat()
    if (!info.isFile() || info.size > MAX_SKILL_BYTES) return undefined
    const real = await fdPath(handle.fd)
    if (real === undefined || !inside(workspace, real)) return undefined
    await afterFdCheck?.()
    return { raw: await handle.readFile({ encoding: 'utf8', signal }), real }
  } catch { return undefined }
  finally { if (handle !== undefined) await handle.close().catch(() => undefined) }
}

async function readCandidate(path: string, workspace: string, source: SkillSource, rank: number, signal: AbortSignal | undefined): Promise<Candidate | undefined> {
  const file = await readGuardSkillText(path, workspace, signal)
  if (file === undefined) return undefined
  const parsed = parseSkill(file.raw)
  if (parsed === undefined) return undefined
  return Object.freeze({
    ...parsed, source, provider: PROVIDER, path: file.real, rank,
    resourceBase: Object.freeze({ kind: 'directory' as const, path: dirname(file.real) }),
    locator: Object.freeze({ path: file.real }),
  })
}

async function walk(root: string, workspace: string, source: SkillSource, rank: number, signal: AbortSignal | undefined, depth = 0): Promise<Candidate[]> {
  if (depth > MAX_DEPTH) return []
  signal?.throwIfAborted()
  let entries
  try {
    if (!(await lstat(root)).isDirectory()) return []
    const realRoot = await realpath(root)
    if (!inside(workspace, realRoot)) return []
    entries = await readdir(root, { withFileTypes: true })
  } catch { return [] }
  const found: Candidate[] = []
  for (const entry of entries) {
    signal?.throwIfAborted()
    const path = join(root, entry.name)
    let info
    try { info = await lstat(path) } catch { continue }
    if (info.isSymbolicLink()) continue
    if (info.isDirectory()) { found.push(...await walk(path, workspace, source, rank, signal, depth + 1)); continue }
    if (!info.isFile() || entry.name !== 'SKILL.md') continue
    const candidate = await readCandidate(path, workspace, source, rank, signal)
    if (candidate !== undefined) found.push(candidate)
  }
  return found
}

async function list(options: Lookup): Promise<readonly Candidate[]> {
  const workspace = await workspaceOf(options)
  if (workspace === undefined) return []
  const all: Candidate[] = []
  for (const root of ROOTS) {
    all.push(...await walk(join(workspace, ...root.path), workspace, root.source, root.rank, options.signal))
  }
  const chosen = new Map<string, Candidate>()
  for (const candidate of all.sort((left, right) => left.rank - right.rank || left.name.localeCompare(right.name))) {
    if (!chosen.has(candidate.name)) chosen.set(candidate.name, candidate)
  }
  return [...chosen.values()]
}

async function get(candidate: Candidate, options: Lookup): Promise<Readonly<Record<string, unknown>> | undefined> {
  const workspace = await workspaceOf(options)
  if (workspace === undefined) return undefined
  if (candidate.provider !== PROVIDER) return undefined
  const path = candidate.locator.path
  const rawCandidate = await readCandidate(path, workspace, candidate.source, candidate.rank, options.signal)
  if (rawCandidate === undefined || rawCandidate.name !== candidate.name) return undefined
  return rawCandidate as unknown as Record<string, unknown>
}

function walkCatalog(root: string, workspace: string, rank: number, depth: number, chosen: Map<string, { name: string; description: string; rank: number; modelInvocable: boolean }>): void {
  if (depth > MAX_DEPTH) return
  try {
    if (!lstatSync(root).isDirectory()) return
    if (!inside(workspace, realpathSync(root))) return
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const path = join(root, entry.name)
      let info
      try { info = lstatSync(path) } catch { continue }
      if (info.isSymbolicLink()) continue
      if (info.isDirectory()) { walkCatalog(path, workspace, rank, depth + 1, chosen); continue }
      if (!info.isFile() || entry.name !== 'SKILL.md' || info.size > MAX_SKILL_BYTES) continue
      const read = readSkillFileSync(path, workspace)
      if (read === undefined) continue
      const parsed = parseSkill(read.raw)
      if (parsed === undefined) continue
      const prior = chosen.get(parsed.name)
      if (prior === undefined || rank < prior.rank) chosen.set(parsed.name, { name: parsed.name, description: parsed.description, rank, modelInvocable: parsed.invocation.modelInvocable })
    }
  } catch { /* unreadable roots are unavailable, not fatal */ }
}

/** Synchronous, workspace-confined projection used to build the Guard skill tool description. */
export function guardSkillDescriptions(workspace: string | undefined): readonly { name: string; description: string }[] {
  if (typeof workspace !== 'string' || !workspace.length) return []
  let base: string
  try { base = realpathSync(workspace) } catch { return [] }
  const chosen = new Map<string, { name: string; description: string; rank: number; modelInvocable: boolean }>()
  for (const root of ROOTS) walkCatalog(join(base, ...root.path), base, root.rank, 0, chosen)
  return [...chosen.values()].filter(entry => entry.modelInvocable).map(({ name, description }) => Object.freeze({ name, description }))
}

class GuardFileSystemSkillProvider {
  readonly name = PROVIDER
  async list(options: Lookup): Promise<readonly Candidate[]> { return list(options) }
  async get(candidate: Candidate, options: Lookup): Promise<unknown> { return get(candidate, options) }
  dispose(): void {}
}

export const guardSkillProvider = Object.freeze({
  name: 'guard-skills',
  apply(ctx: { inject?: (services: string[], callback: (scope: { skills?: { registerProvider?: (create: () => unknown) => unknown } }) => void) => unknown }) {
    if (typeof ctx.inject !== 'function') return
    ctx.inject(['skills'], scope => {
      const skills = scope.skills
      if (!skills || typeof skills.registerProvider !== 'function') return
      skills.registerProvider(() => new GuardFileSystemSkillProvider())
    })
  },
})
