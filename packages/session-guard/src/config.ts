import { createHash, randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { parseDocument } from 'yaml'
import { canonicalPath, compilePolicy, coversPath, decide, supportsAsk } from '@dsh-session-guard/policy'
import type { Backend, Capability, Context, PathRule, Rules, Snapshot, ToolPolicy, Verdict } from '@dsh-session-guard/policy'

export const MAX_POLICY_BYTES = 1_048_576
const POLICY_DIR = '.dsh-guard'
const POLICY_FILE = 'policy.yaml'
const POLICY_SELECTION_FILE = 'policy.active'
const POLICY_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:yaml|yml)$/
const LAUNCH_TOOLS = new Set(['grep', 'glob', 'bash'])
const TOP_KEYS = new Set(['version', 'sandboxBackend', 'tools', 'externalTools', 'skills', 'officerAsk'])
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MAX_SKILLS = 64
const EXTERNAL_NAME = /^[A-Za-z0-9_-]{1,64}$/
const MAX_EXTERNAL_TOOLS = 256
const MAX_EXTERNAL_PER_MCP_SERVER = 16
const MCP_TOOL_SERVER = /^mcp__([A-Za-z0-9_-]{1,32})__/
const FIXED_TOOL_NAMES = new Set(['read', 'write', 'edit', 'bash', 'grep', 'glob', 'web_search', 'web_fetch', 'read_script', 'structured_output', 'skill'])
const MANAGED_COLLABORATION_NAME = /^(team_[a-z0-9_]+|wait_agent)$/
const TOOL_KEYS = new Set(['read', 'write', 'web', 'execute'])
const PATH_KEYS = new Set(['allow', 'deny', 'ask', 'default'])
const OFFICER_ASK_KEYS = new Set(['allowedPaths', 'checkItems', 'skills', 'timeoutMs'])
const MAX_OFFICER_DELEGATES = 64
const MAX_OFFICER_PATHS = 64
const MAX_OFFICER_CHECK_ITEMS = 32
const MAX_OFFICER_SKILLS = 64
const PROTECTED: PathRule = { allow: ['.'], deny: [POLICY_DIR], default: 'deny' }
const DENY_PATHS: PathRule = { default: 'deny' }

export type PolicyFallbackReason = 'missing' | 'multiple' | 'invalid-selection'
export type PolicySelection = Readonly<{
  state: 'missing' | 'single' | 'multiple' | 'selected' | 'invalid'
  files: readonly string[]
  active?: string
  reason?: PolicyFallbackReason
}>
export type ExternalToolMode = 'allow' | 'ask' | 'deny'
export type GuardSkillMode = ExternalToolMode
export type ExternalToolPolicy = Readonly<{
  name: string
  mode: ExternalToolMode
  available: boolean
  /** Digest of the model-facing definition observed at config read; not code provenance. */
  fingerprint?: string
}>
export type ExternalToolAvailability = Readonly<{ name: string; fingerprint: string }>
const EXTERNAL_MODES = new Set<ExternalToolMode>(['allow', 'ask', 'deny'])
export type OfficerDelegation = Readonly<{
  allowedPaths: readonly string[]
  checkItems: readonly string[]
  skills: readonly string[]
  timeoutMs?: number
}>
export type OfficerAskPolicy = OfficerDelegation & Readonly<{ tool: string }>

/** Fingerprint a host tool's model-facing definition. Execution code is outside this digest. */
export function externalToolFingerprint(definition: unknown): string {
  if (definition === null || typeof definition !== 'object' || Array.isArray(definition)) fail('externalTools', 'external tool definition is invalid')
  const value = definition as { name?: unknown; description?: unknown; parameters?: unknown; output?: { schema?: unknown } }
  if (typeof value.name !== 'string' || !EXTERNAL_NAME.test(value.name)) fail('externalTools', 'external tool definition has an invalid name')
  let payload: string | undefined
  try {
    payload = JSON.stringify([value.name, typeof value.description === 'string' ? value.description : '', value.parameters ?? null, value.output?.schema ?? null])
  } catch { fail('externalTools', 'external tool definition is not serializable') }
  if (payload === undefined) fail('externalTools', 'external tool definition is not serializable')
  return createHash('sha256').update(payload).digest('hex')
}

/** Attach observed availability/fingerprints to the configured external tool map. */
export function withExternalAvailability(config: GuardConfig, observed: readonly ExternalToolAvailability[]): GuardConfig {
  if (config.externals.length === 0) return config
  const byName = new Map<string, string>()
  for (const item of observed) {
    if (typeof item.name !== 'string' || typeof item.fingerprint !== 'string' || !item.name.length || !item.fingerprint.length) fail('externalTools', 'invalid external tool observation')
    if (byName.has(item.name)) fail('externalTools', 'duplicate external tool observation')
    byName.set(item.name, item.fingerprint)
  }
  const externals = config.externals.map(entry => {
    const fingerprint = byName.get(entry.name)
    return fingerprint === undefined
      ? Object.freeze({ name: entry.name, mode: entry.mode, available: false })
      : Object.freeze({ name: entry.name, mode: entry.mode, available: true, fingerprint })
  })
  return Object.freeze({ ...config, externals: Object.freeze(externals) })
}

export type GuardConfig = Readonly<{
  context: Context; rootId: string; sourceId: string; digest: string
  /** Policy with ask rules; used for preview and approval evaluation. */
  snapshot: Snapshot
  /** The same policy with ask paths/effects relaxed to allow for controlled execution. */
  bodySnapshot: Snapshot
  source: string; tools: readonly string[]
  controlDir: string
  policyFile?: string
  policyFiles: readonly string[]
  fallback?: PolicyFallbackReason
  /** Explicit whole-tool modes for host tools that Guard does not implement or analyze. */
  externals: readonly ExternalToolPolicy[]
  /** Explicit per-skill modes for the Guard-owned workspace skill tool. */
  skills: readonly Readonly<{ name: string; mode: GuardSkillMode }>[]
  /** Policy-scoped advisory Officer delegations for exact ask-capable tools. */
  officerAsk: readonly OfficerAskPolicy[]
}>

type RuleDraft = { read?: PathRule; write?: PathRule; execute?: Verdict; web?: Verdict }

// Ask support is a shared policy-level table, so the config parser and the
// adapter's pre-execute mapping cannot drift into a silent allow.
function askSupported(tool: string, effect: 'read' | 'write' | 'execute' | 'web'): boolean {
  return supportsAsk(tool, effect)
}
type SelectedRule = Readonly<{ name: string; capability: Capability; rules: RuleDraft }>
type StatIdentity = Readonly<{ dev: bigint; ino: bigint; mode: bigint; nlink: bigint; size: bigint; ctimeNs: bigint; mtimeNs: bigint }>
type SourceRead = Readonly<{ rootId: string; sourceId: string; digest: string; source: string; text: string; policyFile?: string; policyFiles?: readonly string[]; fallback?: PolicyFallbackReason }>

function fail(field: string, remedy: string): never {
  throw new Error(`field ${field}: ${remedy}`)
}

function io<T>(field: string, remedy: string, action: () => T): T {
  try { return action() } catch { return fail(field, remedy) }
}

const compareText = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0

function closeQuietly(fd: number): void {
  if (fd >= 0) try { closeSync(fd) } catch {}
}

function sameStat(left: StatIdentity, right: StatIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.mode === right.mode && left.nlink === right.nlink &&
    left.size === right.size && left.ctimeNs === right.ctimeNs && left.mtimeNs === right.mtimeNs
}

function onlyKeys(map: ReadonlyMap<unknown, unknown>, allowed: ReadonlySet<string>, field: string, remedy: string): void {
  for (const key of map.keys()) if (typeof key !== 'string' || !allowed.has(key)) fail(field, remedy)
}

function freezeContext(context: Context): Context {
  if (!context || typeof context !== 'object') fail('context', 'provide a guard Context')
  if (!context.subject || context.subject.product !== 'guard') fail('context.subject.product', 'use readConfig only for an explicit guard session')
  const workspace = context.workspace
  if (typeof workspace !== 'string' || io('context.workspace', 'provide one canonical absolute workspace directory', () => canonicalPath('.', workspace)) !== workspace) {
    fail('context.workspace', 'provide one canonical absolute workspace directory')
  }
  const subject: Context['subject'] = Object.freeze({ ...context.subject })
  const copy: Context = Object.freeze({ ...context, subject })
  return copy
}

function readSource(workspace: string, policyFile: string = POLICY_FILE): SourceRead {
  if (!POLICY_FILE_NAME.test(policyFile) || policyFile === POLICY_SELECTION_FILE) fail('policy.source', 'use a safe policy file name directly inside .dsh-guard')
  const control = workspace === '/' ? '/' + POLICY_DIR : workspace + '/' + POLICY_DIR
  const source = control + '/' + policyFile
  const dirFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const fileFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  let rootFd = -1, dirFd = -1, fileFd = -1
  try {
    rootFd = io('context.workspace', 'provide an existing real workspace directory', () => openSync(workspace, dirFlags))
    const rootStat = io('context.workspace', 'provide an existing real workspace directory', () => fstatSync(rootFd, { bigint: true }))
    const realRoot = io('context.workspace', 'provide a real workspace directory without symlinks', () => realpathSync('/proc/self/fd/' + rootFd))
    if (realRoot !== workspace) fail('context.workspace', 'provide a real workspace directory without symlinks or aliases')
    const rootId = `${rootStat.dev}:${rootStat.ino}`
    dirFd = io('policy.source', 'create a real .dsh-guard directory in the workspace', () => openSync(`/proc/self/fd/${rootFd}/${POLICY_DIR}`, dirFlags))
    const parent = io('policy.source', 'create a real .dsh-guard directory in the workspace', () => fstatSync(dirFd, { bigint: true }))
    const realParent = io('policy.source', 'remove symlinks or aliases from .dsh-guard', () => realpathSync('/proc/self/fd/' + dirFd))
    if (realParent !== control) fail('policy.source', 'remove symlinks or aliases from .dsh-guard')
    fileFd = io('policy.source', 'create a real regular .dsh-guard/policy.yaml', () => openSync(`/proc/self/fd/${dirFd}/${policyFile}`, fileFlags))
    const file = io('policy.source', 'make .dsh-guard/policy.yaml readable', () => fstatSync(fileFd, { bigint: true }))
    if (!file.isFile() || file.nlink !== 1n) fail('policy.source', 'use a regular policy.yaml with exactly one name')
    const size = Number(file.size)
    if (!Number.isSafeInteger(size) || size < 1 || size > MAX_POLICY_BYTES) fail('policy.source', `use policy.yaml between 1 and ${MAX_POLICY_BYTES} bytes`)
    const realFile = io('policy.source', 'remove symlinks or aliases from policy.yaml', () => realpathSync('/proc/self/fd/' + fileFd))
    if (realFile !== source) fail('policy.source', 'remove symlinks or aliases from policy.yaml')
    const buffer = Buffer.alloc(MAX_POLICY_BYTES + 1)
    let length = 0
    while (length < buffer.length) {
      const count = io('policy.source', 'make policy.yaml readable', () => readSync(fileFd, buffer, length, buffer.length - length, null))
      if (count === 0) break
      length += count
    }
    if (length !== size) fail('policy.source', 'keep policy.yaml unchanged while it is read')
    const fileAfter = io('policy.source', 'keep policy.yaml stable while it is read', () => fstatSync(fileFd, { bigint: true }))
    const parentAfter = io('policy.source', 'keep .dsh-guard stable while policy.yaml is read', () => fstatSync(dirFd, { bigint: true }))
    if (!sameStat(file, fileAfter) || !sameStat(parent, parentAfter)) fail('policy.source', 'keep policy.yaml and .dsh-guard unchanged while they are read')
    const finalRoot = io('policy.source', 'keep the workspace in place while policy.yaml is read', () => realpathSync('/proc/self/fd/' + rootFd))
    const finalParent = io('policy.source', 'keep .dsh-guard in place while policy.yaml is read', () => realpathSync('/proc/self/fd/' + dirFd))
    const finalFile = io('policy.source', 'keep policy.yaml in place while it is read', () => realpathSync('/proc/self/fd/' + fileFd))
    if (finalRoot !== workspace || finalParent !== control || finalFile !== source) fail('policy.source', 'keep the workspace, .dsh-guard, and policy.yaml in place while reading')
    const bytes = buffer.subarray(0, length)
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return fail('policy.source', 'encode policy.yaml as valid UTF-8') }
    const digest = createHash('sha256').update(bytes).digest('hex')
    const sourceId = `p:${parent.dev}:${parent.ino}:${parent.ctimeNs}|f:${file.dev}:${file.ino}:${file.ctimeNs}:${file.size}`
    return { rootId, sourceId, digest, source, text, policyFile }
  } finally {
    closeQuietly(fileFd)
    closeQuietly(dirFd)
    closeQuietly(rootFd)
  }
}

function parseSkills(value: unknown): readonly Readonly<{ name: string; mode: GuardSkillMode }>[] {
  if (value === undefined) return Object.freeze([])
  if (!(value instanceof Map)) fail('policy.skills', 'use a mapping of skill names to allow, ask, or deny')
  if (value.size > MAX_SKILLS) fail('policy.skills', `use at most ${MAX_SKILLS} skills`)
  const entries: { name: string; mode: GuardSkillMode }[] = []
  for (const [rawName, rawMode] of value) {
    if (typeof rawName !== 'string' || rawName.length > 64 || !SKILL_NAME.test(rawName)) fail('policy.skills', 'use lower-kebab skill names of at most 64 characters')
    if (rawMode !== 'allow' && rawMode !== 'ask' && rawMode !== 'deny') fail(`policy.skills.${rawName}`, 'use allow, ask, or deny')
    entries.push({ name: rawName, mode: rawMode as GuardSkillMode })
  }
  entries.sort((left, right) => compareText(left.name, right.name))
  return Object.freeze(entries)
}

function parseExternalTools(value: unknown): readonly { name: string; mode: ExternalToolMode; available: boolean }[] {
  if (value === undefined) return Object.freeze([])
  if (!(value instanceof Map)) fail('policy.externalTools', 'use a mapping of external tool names to allow, ask, or deny')
  const entries: { name: string; mode: ExternalToolMode; available: boolean }[] = []
  const perServer = new Map<string, number>()
  if (value.size > MAX_EXTERNAL_TOOLS) fail('policy.externalTools', `use at most ${MAX_EXTERNAL_TOOLS} external tools`)
  for (const [rawName, rawMode] of value) {
    if (typeof rawName !== 'string' || !EXTERNAL_NAME.test(rawName)) fail('policy.externalTools', 'use tool names matching [A-Za-z0-9_-]{1,64}')
    if (FIXED_TOOL_NAMES.has(rawName) || MANAGED_COLLABORATION_NAME.test(rawName)) fail(`policy.externalTools.${rawName}`, 'use a native Guard tool section or a Guard-owned skill/Officer/managed tool instead of an external override')
    if (rawMode !== 'allow' && rawMode !== 'ask' && rawMode !== 'deny') fail(`policy.externalTools.${rawName}`, 'use allow, ask, or deny')
    const server = MCP_TOOL_SERVER.exec(rawName)?.[1]
    if (server !== undefined) {
      const count = (perServer.get(server) ?? 0) + 1
      if (count > MAX_EXTERNAL_PER_MCP_SERVER) fail('policy.externalTools', `use at most ${MAX_EXTERNAL_PER_MCP_SERVER} tools per MCP server (${server})`)
      perServer.set(server, count)
    }
    entries.push({ name: rawName, mode: rawMode as ExternalToolMode, available: false })
  }
  entries.sort((left, right) => compareText(left.name, right.name))
  return Object.freeze(entries)
}

function hasAskRule(entry: SelectedRule): boolean {
  return (entry.rules.read?.ask?.length ?? 0) > 0 || (entry.rules.write?.ask?.length ?? 0) > 0 ||
    entry.rules.execute === 'ask' || entry.rules.web === 'ask'
}

function officerText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength || /[\u0000-\u001f\u007f]/.test(value)) {
    fail(field, `use a nonempty string without control characters of at most ${maxLength} characters`)
  }
  return value
}

function officerList(value: unknown, field: string, maxItems: number, maxLength: number, minItems: number): readonly string[] {
  if (!Array.isArray(value) || value.length < minItems || value.length > maxItems) {
    fail(field, `use a list of between ${minItems} and ${maxItems} bounded strings`)
  }
  const sorted: string[] = []
  for (let index = 0; index < value.length; index += 1) {
    const item = officerText(value[index], `${field}[${index}]`, maxLength)
    if (item.trim().length === 0) fail(`${field}[${index}]`, 'use a nonblank string')
    sorted.push(item)
  }
  if (new Set(sorted).size !== sorted.length) fail(field, 'remove duplicate entries')
  return Object.freeze(sorted)
}

// The policy is the only source of automatic Officer delegation. allowedPaths
// are concrete workspace paths, never patterns, and must be readable without
// approval under this same policy. A delegated tool that can read bounds the
// paths to its own read allow; other delegated tools (write-only, skill, or
// external asks) may use paths readable through another selected tool in the
// same session policy. The Officer never gains a path the session cannot read.
function parseOfficerAsk(
  value: unknown,
  selected: readonly SelectedRule[],
  snapshot: Snapshot,
  workspace: string,
  controlDir: string,
  externals: readonly { name: string; mode: ExternalToolMode }[],
  skills: readonly Readonly<{ name: string; mode: GuardSkillMode }>[],
): readonly OfficerAskPolicy[] {
  if (value === undefined) return Object.freeze([])
  if (!(value instanceof Map)) fail('policy.officerAsk', 'use a mapping of exact ask-capable tool names to Officer delegates')
  if (value.size > MAX_OFFICER_DELEGATES) fail('policy.officerAsk', `use at most ${MAX_OFFICER_DELEGATES} Officer delegates`)
  const byName = new Map(selected.map(entry => [entry.name, entry]))
  const readTools = selected.filter(entry => entry.capability.effects.includes('read'))
  const askable = new Set<string>()
  for (const entry of selected) if (hasAskRule(entry)) askable.add(entry.name)
  if (skills.some(entry => entry.mode === 'ask')) askable.add('skill')
  for (const entry of externals) if (entry.mode === 'ask') askable.add(entry.name)
  const allowedRead = (tool: string, target: string): boolean => {
    const own = byName.get(tool)
    const candidates = own?.capability.effects.includes('read') ? [own] : readTools
    return candidates.some(entry => {
      try {
        return decide(snapshot, {
          context: snapshot.context, key: entry.capability.key, effects: [{ effect: 'read', target }],
        }).verdict === 'allow'
      } catch { return false }
    })
  }
  const entries: OfficerAskPolicy[] = []
  for (const [rawTool, rawDelegate] of value) {
    if (typeof rawTool !== 'string' || rawTool.length === 0 || rawTool.length > 128 || /[\u0000-\u001f\u007f]/.test(rawTool)) {
      fail('policy.officerAsk', 'use exact tool names matching the configured Guard tools')
    }
    if (/[*?\[\]]/.test(rawTool)) fail(`policy.officerAsk.${rawTool}`, 'wildcards are not supported; use one exact ask-capable tool name')
    if (!askable.has(rawTool)) {
      fail(`policy.officerAsk.${rawTool}`, 'use an exact tool that has an ask rule in this policy; unknown tools, wildcards, and tools without ask are not delegated')
    }
    const field = `policy.officerAsk.${rawTool}`
    if (!(rawDelegate instanceof Map)) fail(field, 'use a mapping with allowedPaths, checkItems, skills, and timeoutMs')
    onlyKeys(rawDelegate, OFFICER_ASK_KEYS, field, 'use only allowedPaths, checkItems, skills, and timeoutMs')
    const rawPaths = rawDelegate.get('allowedPaths')
    if (!Array.isArray(rawPaths)) fail(`${field}.allowedPaths`, 'provide a list of workspace paths')
    if (rawPaths.length < 1 || rawPaths.length > MAX_OFFICER_PATHS) fail(`${field}.allowedPaths`, `use between 1 and ${MAX_OFFICER_PATHS} paths`)
    const allowedPaths: string[] = []
    for (let index = 0; index < rawPaths.length; index += 1) {
      const itemField = `${field}.allowedPaths[${index}]`
      const rawPath = officerText(rawPaths[index], itemField, 4096)
      if (/[*?\[\]]/.test(rawPath)) fail(itemField, 'use one concrete path, not a wildcard pattern')
      const canonical = io(itemField, 'use a canonical workspace path', () => canonicalPath(rawPath, workspace))
      if (!coversPath(workspace, canonical)) fail(itemField, 'use a path inside the bound workspace')
      if (within(controlDir, canonical)) fail(itemField, 'do not include the Guard policy directory')
      if (allowedPaths.includes(canonical)) fail(itemField, 'remove duplicate paths')
      if (!allowedRead(rawTool, canonical)) {
        fail(itemField, 'use a path that this policy allows for reading without approval')
      }
      allowedPaths.push(canonical)
    }
    const checkItems = officerList(rawDelegate.get('checkItems'), `${field}.checkItems`, MAX_OFFICER_CHECK_ITEMS, 1000, 1)
    const skillsList = rawDelegate.has('skills')
      ? officerList(rawDelegate.get('skills'), `${field}.skills`, MAX_OFFICER_SKILLS, 128, 0)
      : Object.freeze([])
    let timeoutMs: number | undefined
    if (rawDelegate.has('timeoutMs')) {
      const rawTimeout = rawDelegate.get('timeoutMs')
      if (typeof rawTimeout !== 'number' || !Number.isSafeInteger(rawTimeout) || rawTimeout < 1 || rawTimeout > 1_800_000) {
        fail(`${field}.timeoutMs`, 'use an integer in [1, 1800000]')
      }
      timeoutMs = rawTimeout
    }
    entries.push(Object.freeze({
      tool: rawTool,
      allowedPaths: Object.freeze(allowedPaths),
      checkItems,
      skills: skillsList,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    }))
  }
  entries.sort((left, right) => compareText(left.tool, right.tool))
  return Object.freeze(entries)
}

function parsePolicy(text: string): ReadonlyMap<unknown, unknown> {
  let raw: unknown
  try {
    const doc = parseDocument(text, { strict: true, uniqueKeys: true, version: '1.2', prettyErrors: false })
    if (doc.errors.length > 0 || doc.warnings.length > 0) fail('policy', 'provide one valid YAML mapping without duplicate keys or aliases')
    raw = doc.toJS({ mapAsMap: true, maxAliasCount: 0 })
  } catch {
    fail('policy', 'provide one valid YAML mapping without duplicate keys or aliases')
  }
  if (!(raw instanceof Map)) fail('policy', 'provide one valid YAML mapping without duplicate keys or aliases')
  return raw
}

function parseRule(value: unknown, tool: string, effect: 'read' | 'write', workspace: string): PathRule {
  const field = `policy.tools.${tool}.${effect}`
  if (!(value instanceof Map)) fail(field, 'use a mapping with allow, ask, and deny path lists')
  onlyKeys(value, PATH_KEYS, field, 'use only allow, ask, deny, and default: deny')
  if (value.has('default') && value.get('default') !== 'deny') fail(`${field}.default`, 'use deny, ask paths, or approval is not supported as a default')
  const parsed: { allow?: readonly string[]; ask?: readonly string[]; deny?: readonly string[]; default: 'deny' } = { default: 'deny' }
  const seen = { allow: new Set<string>(), ask: new Set<string>(), deny: new Set<string>() }
  for (const key of ['allow', 'ask', 'deny'] as const) {
    if (!value.has(key)) continue
    const input = value.get(key)
    if (!Array.isArray(input)) fail(`${field}.${key}`, 'provide a list of workspace paths')
    const list: readonly unknown[] = input
    const paths: string[] = []
    for (let index = 0; index < list.length; index += 1) {
      const itemField = `${field}.${key}[${index}]`
      const raw = list[index]
      if (typeof raw !== 'string') fail(itemField, 'provide a workspace path string')
      const canonical = io(itemField, 'use a canonical workspace path', () => canonicalPath(raw, workspace))
      if (!coversPath(workspace, canonical)) fail(itemField, 'use a path inside the bound workspace')
      if (seen[key].has(canonical)) fail(itemField, 'remove duplicate paths from this list')
      seen[key].add(canonical)
      paths.push(canonical)
    }
    parsed[key] = paths
  }
  for (const first of ['allow', 'ask'] as const) for (const second of ['allow', 'ask', 'deny'] as const) {
    if (first === second || second === 'allow' && first === 'ask') continue
    for (const path of seen[first]) if (seen[second].has(path)) fail(`${field}.${second}`, `do not list one path as both ${first} and ${second}`)
  }
  if (seen.deny.size > 0) for (const path of seen.ask) if (seen.deny.has(path)) fail(`${field}.deny`, 'do not list one path as both deny and ask')
  return parsed
}

function parseSwitch(value: unknown, field: string, allowAsk: boolean): Verdict {
  if (value !== 'allow' && value !== 'ask' && value !== 'deny') fail(field, 'use allow, ask, or deny')
  if (value === 'ask' && !allowAsk) fail(field, 'approval is not supported for this tool effect')
  return value
}

function rulesFor(value: unknown, tool: string, capability: Capability, workspace: string): RuleDraft {
  const field = `policy.tools.${tool}`
  if (!(value instanceof Map)) fail(field, 'use a mapping of read, write, execute, and web rules')
  onlyKeys(value, TOOL_KEYS, field, 'use only read, write, execute, and web; execution is derived from launch tools')
  const rules: RuleDraft = {}
  for (const effect of ['read', 'write'] as const) {
    if (!capability.effects.includes(effect)) {
      if (value.has(effect)) fail(`${field}.${effect}`, 'use only effects declared by the registered capability')
      continue
    }
    const parsed = value.has(effect) ? parseRule(value.get(effect), tool, effect, workspace) : DENY_PATHS
    if ((parsed.ask?.length ?? 0) > 0 && !askSupported(tool, effect)) fail(`${field}.${effect}.ask`, 'approval is not supported for this tool effect')
    rules[effect] = parsed
  }
  if (value.has('web') && !capability.effects.includes('web')) fail(`${field}.web`, 'use web only on a registered web capability')
  if (capability.effects.includes('web')) {
    const web = value.has('web') ? parseSwitch(value.get('web'), `${field}.web`, askSupported(tool, 'web')) : 'deny'
    rules.web = web
  }
  if (value.has('execute') && !capability.effects.includes('execute')) fail(`${field}.execute`, 'use execute only on a registered executable capability')
  if (capability.effects.includes('execute')) {
    if (LAUNCH_TOOLS.has(tool)) {
      rules.execute = value.has('execute') ? parseSwitch(value.get('execute'), `${field}.execute`, askSupported(tool, 'execute')) : 'allow'
    } else {
      if (value.has('execute') && value.get('execute') !== 'deny') fail(`${field}.execute`, 'execution is not launchable for this tool')
      rules.execute = 'deny'
    }
  }
  return rules
}

function hardFor(capability: Capability): Rules {
  const hard: RuleDraft = {}
  if (capability.effects.includes('read')) hard.read = PROTECTED
  if (capability.effects.includes('write')) hard.write = PROTECTED
  if (capability.effects.includes('execute')) hard.execute = 'allow'
  if (capability.effects.includes('web')) hard.web = 'allow'
  return hard
}

function registryByName(registry: readonly Capability[]): ReadonlyMap<string, readonly Capability[]> {
  if (!Array.isArray(registry)) fail('registry', 'provide the verified capability registry')
  const byName = new Map<string, Capability[]>()
  for (const capability of registry) {
    const name = capability?.key?.name
    if (typeof name !== 'string' || name.length === 0) fail('registry', 'provide verified capabilities with nonempty names')
    const current = byName.get(name)
    if (current) current.push(capability)
    else byName.set(name, [capability])
  }
  return byName
}

function within(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent === '/' ? '/' : parent + '/')
}

function strictlyWithin(parent: string, child: string): boolean {
  return child !== parent && within(parent, child)
}

// Keep policy acceptance tied to what the selected backend can actually
// enforce before a preview, challenge, or trust record can be created.
function assertRepresentable(backend: Backend, snapshot: Snapshot, selected: readonly SelectedRule[]): void {
  for (const tool of snapshot.tools) {
    if (tool.capability.executor !== 'process' && tool.capability.executor !== 'terminal') continue
    const entry = selected.find(item =>
      item.capability.key.source === tool.capability.key.source &&
      item.capability.key.owner === tool.capability.key.owner &&
      item.capability.key.name === tool.capability.key.name)
    const name = entry?.name ?? tool.capability.key.name
    if (backend === 'landlock') {
      for (const effect of ['read', 'write'] as const) {
        for (const region of tool[effect]) {
          if (region.except.length === 0) continue
          const denied = entry?.rules[effect]?.deny ?? []
          const field = `policy.tools.${name}.${effect}` +
            (region.except.some(path => denied.includes(path)) ? '.deny' : '.allow')
          fail(field, `landlock cannot exclude ${[...new Set(region.except)].join(', ')} from ${region.root}; narrow the allow list to a data subdirectory or set sandboxBackend to bwrap`)
        }
      }
      continue
    }
    const hidden = [...new Set(tool.read.flatMap(region => region.except))]
    const readonly = [...new Set(tool.write.flatMap(region => region.except))].filter(path => !hidden.includes(path))
    const hiddenMaskFor = (root: string): string | undefined => hidden.find(mask => strictlyWithin(mask, root))
    const readonlyMaskFor = (root: string): string | undefined => readonly.find(mask => strictlyWithin(mask, root))
    for (const region of tool.read) {
      const mask = hiddenMaskFor(region.root)
      if (mask !== undefined) {
        fail(`policy.tools.${name}.read`, `bwrap cannot grant read inside excluded ${mask}; move the read grant outside it or remove the exclusion`)
      }
    }
    for (const region of tool.write) {
      const mask = hiddenMaskFor(region.root) ?? readonlyMaskFor(region.root)
      if (mask !== undefined) {
        fail(`policy.tools.${name}.write`, `bwrap cannot grant write inside excluded ${mask}; move the write grant outside it or remove the exclusion`)
      }
    }
    const exposes = (region: Readonly<{ root: string; except: readonly string[] }>, target: string): boolean =>
      within(region.root, target) && !region.except.some(path => within(path, target))
    for (const mask of hidden) {
      for (const region of tool.read) {
        if (exposes(region, mask)) {
          fail(`policy.tools.${name}.read`, `bwrap read exclusion ${mask} is undone by a wider read grant ${region.root}; remove the overlapping read allow or narrow it`)
        }
      }
      for (const region of tool.write) {
        if (exposes(region, mask)) {
          fail(`policy.tools.${name}.write`, `bwrap cannot grant write under read-excluded ${mask} at ${region.root}; move the write grant outside the exclusion`)
        }
      }
    }
    for (const mask of readonly) {
      for (const region of tool.write) {
        if (exposes(region, mask)) {
          fail(`policy.tools.${name}.write`, `bwrap write exclusion ${mask} is undone by a wider write grant ${region.root}; remove the overlapping write allow or narrow it`)
        }
      }
    }
  }
}

function relaxRules(rules: Rules): Rules {
  const path = (rule: PathRule | undefined): PathRule | undefined => rule === undefined ? undefined : {
    ...rule, allow: [...(rule.allow ?? []), ...(rule.ask ?? [])], ask: [],
  }
  return {
    ...(rules.read === undefined ? {} : { read: path(rules.read) }),
    ...(rules.write === undefined ? {} : { write: path(rules.write) }),
    ...(rules.execute === undefined ? {} : { execute: rules.execute === 'ask' ? 'allow' : rules.execute }),
    ...(rules.web === undefined ? {} : { web: rules.web === 'ask' ? 'allow' : rules.web }),
  }
}

function relaxedTools(tools: readonly ToolPolicy[]): readonly ToolPolicy[] {
  return tools.map(tool => Object.freeze({ ...tool, template: Object.freeze(relaxRules(tool.template)) }))
}

function readWorkspaceRootId(workspace: string): string {
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  let rootFd = -1
  try {
    rootFd = io('context.workspace', 'provide an existing real workspace directory', () => openSync(workspace, flags))
    const rootStat = io('context.workspace', 'provide an existing real workspace directory', () => fstatSync(rootFd, { bigint: true }))
    const real = io('context.workspace', 'provide a real workspace directory without symlinks', () => realpathSync('/proc/self/fd/' + rootFd))
    if (real !== workspace) fail('context.workspace', 'provide a real workspace directory without symlinks or aliases')
    return `${rootStat.dev}:${rootStat.ino}`
  } finally {
    closeQuietly(rootFd)
  }
}

export function readConfigCandidate(context: Context, registry: readonly Capability[], text: string, file: string = POLICY_FILE): GuardConfig {
  const frozenContext = freezeContext(context)
  if (typeof text !== 'string') fail('policy.source', 'provide the policy text as a UTF-8 string')
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length < 1 || bytes.length > MAX_POLICY_BYTES) fail('policy.source', `use policy.yaml between 1 and ${MAX_POLICY_BYTES} bytes`)
  const workspace = frozenContext.workspace
  const control = workspace === '/' ? '/' + POLICY_DIR : workspace + '/' + POLICY_DIR
  if (!POLICY_FILE_NAME.test(file) || file === POLICY_SELECTION_FILE) fail('policy.source', 'use a safe policy file name directly inside .dsh-guard')
  const source = control + '/' + file
  const rootId = readWorkspaceRootId(workspace)
  const digest = createHash('sha256').update(bytes).digest('hex')
  return compileConfigFromSource(frozenContext, registry, { rootId, sourceId: `pending:${digest}`, digest, source, text, policyFile: file })
}

function isPolicyFileName(name: string): boolean {
  return POLICY_FILE_NAME.test(name) && name !== POLICY_SELECTION_FILE
}

function readPointerName(path: string): string | 'invalid' {
  let fd = -1
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = fstatSync(fd, { bigint: true })
    if (!info.isFile() || info.nlink !== 1n) fail('policy.source', 'use one regular policy.active selection file')
    if (info.size < 1n || info.size > 255n) return 'invalid'
    const real = realpathSync('/proc/self/fd/' + fd)
    if (real !== path) fail('policy.source', 'remove symlinks or aliases from policy.active')
    const buffer = Buffer.alloc(256)
    let length = 0
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null)
      if (count === 0) break
      length += count
    }
    if (length !== Number(info.size)) fail('policy.source', 'keep policy.active unchanged while it is read')
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)) } catch { return 'invalid' }
    const name = text.trim()
    return isPolicyFileName(name) ? name : 'invalid'
  } catch (error) {
    if ((error as { code?: string })?.code === 'ENOENT') return 'invalid'
    throw error
  } finally { closeQuietly(fd) }
}

export function readPolicySelection(workspace: string): PolicySelection {
  if (typeof workspace !== 'string' || canonicalPath('.', workspace) !== workspace) fail('context.workspace', 'provide one canonical absolute workspace directory')
  readWorkspaceRootId(workspace)
  const control = policyControlPath(workspace)
  let directory: ReturnType<typeof lstatSync>
  try { directory = lstatSync(control) } catch (error) {
    if ((error as { code?: string })?.code === 'ENOENT') return Object.freeze({ state: 'missing', files: Object.freeze([]), reason: 'missing' })
    return fail('policy.source', 'read the policy directory')
  }
  if (!directory.isDirectory() || directory.isSymbolicLink()) fail('policy.source', 'remove symlinks or aliases from .dsh-guard')
  if (io('policy.source', 'read the policy directory', () => realpathSync(control)) !== control) fail('policy.source', 'remove symlinks or aliases from .dsh-guard')
  let entries: readonly string[]
  try { entries = readdirSync(control) } catch { return fail('policy.source', 'read the policy directory') }
  const files: string[] = []
  for (const name of entries) {
    if (!isPolicyFileName(name)) continue
    const path = control + '/' + name
    let item: ReturnType<typeof lstatSync>
    try { item = lstatSync(path) } catch { return fail('policy.source', `read ${name}`) }
    if (!item.isFile() || item.isSymbolicLink() || item.nlink !== 1) fail('policy.source', `use only regular policy files directly inside .dsh-guard (${name})`)
    if (io('policy.source', `remove symlinks or aliases from ${name}`, () => realpathSync(path)) !== path) fail('policy.source', `remove symlinks or aliases from ${name}`)
    files.push(name)
  }
  files.sort(compareText)
  const frozenFiles = Object.freeze(files)
  const pointer = control + '/' + POLICY_SELECTION_FILE
  let pointerInfo: ReturnType<typeof lstatSync> | undefined
  try { pointerInfo = lstatSync(pointer) } catch (error) {
    if ((error as { code?: string })?.code !== 'ENOENT') return fail('policy.source', 'read policy.active')
  }
  if (pointerInfo !== undefined) {
    if (!pointerInfo.isFile() || pointerInfo.isSymbolicLink() || pointerInfo.nlink !== 1) fail('policy.source', 'use a regular policy.active selection file')
    const name = (() => { try { return readPointerName(pointer) } catch { return fail('policy.source', 'read policy.active') } })()
    if (name === 'invalid' || !files.includes(name)) return Object.freeze({ state: 'invalid', files: frozenFiles, reason: 'invalid-selection' })
    return Object.freeze({ state: 'selected', files: frozenFiles, active: name })
  }
  if (files.length === 0) return Object.freeze({ state: 'missing', files: frozenFiles, reason: 'missing' })
  if (files.length === 1) return Object.freeze({ state: 'single', files: frozenFiles, active: files[0] })
  return Object.freeze({ state: 'multiple', files: frozenFiles, reason: 'multiple' })
}

export function writePolicySelection(workspace: string, file: string): PolicySelection {
  if (!isPolicyFileName(file)) fail('policy.source', 'select one existing policy file')
  const selection = readPolicySelection(workspace)
  if (!selection.files.includes(file)) fail('policy.source', 'select an existing policy file from the listed candidates')
  const control = policyControlPath(workspace)
  const source = control + '/' + POLICY_SELECTION_FILE
  const temporary = control + '/.' + POLICY_SELECTION_FILE + '.' + randomBytes(8).toString('hex') + '.tmp'
  const bytes = Buffer.from(file + '\n', 'utf8')
  let fd = -1
  try {
    fd = io('policy.source', 'create a temporary policy selection file', () => openSync(temporary, 'wx', 0o600))
    let offset = 0
    while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset)
    fsyncSync(fd)
    closeSync(fd); fd = -1
    io('policy.source', 'replace policy.active', () => renameSync(temporary, source))
  } catch (error) {
    closeQuietly(fd)
    try { unlinkSync(temporary) } catch {}
    throw error
  }
  const verified = readPolicySelection(workspace)
  if (verified.active !== file) throw new Error('policy selection changed while it was written')
  return verified
}

function readPolicyFile(workspace: string, file: string): PolicyDocument {
  if (typeof workspace !== 'string' || canonicalPath('.', workspace) !== workspace) fail('context.workspace', 'provide one canonical absolute workspace directory')
  if (!isPolicyFileName(file)) fail('policy.source', 'use a safe policy file name directly inside .dsh-guard')
  readWorkspaceRootId(workspace)
  const control = policyControlPath(workspace), source = control + '/' + file
  let directory: ReturnType<typeof lstatSync>
  try { directory = lstatSync(control) } catch (error) {
    if ((error as { code?: string })?.code === 'ENOENT') return Object.freeze({ exists: false, file })
    return fail('policy.source', 'read the policy directory')
  }
  if (!directory.isDirectory() || directory.isSymbolicLink()) fail('policy.source', 'remove symlinks or aliases from .dsh-guard')
  if (io('policy.source', 'read the policy directory', () => realpathSync(control)) !== control) fail('policy.source', 'remove symlinks or aliases from .dsh-guard')
  let entry: ReturnType<typeof lstatSync>
  try { entry = lstatSync(source) } catch (error) {
    if ((error as { code?: string })?.code === 'ENOENT') return Object.freeze({ exists: false, file })
    return fail('policy.source', `read ${file}`)
  }
  if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) fail('policy.source', `use a regular ${file} with exactly one name`)
  const read = readSource(workspace, file)
  return Object.freeze({ exists: true, content: read.text, digest: read.digest, source: read.source, file })
}

export type PolicyDocument = Readonly<{ exists: boolean; content?: string; digest?: string; source?: string; file?: string; files?: readonly string[]; fallback?: PolicyFallbackReason }>
export type PolicyVersion = Readonly<{ exists: boolean; digest?: string }>
export class PolicyConflict extends Error {}

function policyControlPath(workspace: string): string {
  return workspace === '/' ? '/' + POLICY_DIR : workspace + '/' + POLICY_DIR
}

/** Cheap change token for the current policy selection. It never parses policy YAML. */
export function readPolicyProbe(workspace: string): string {
  if (typeof workspace !== 'string' || canonicalPath('.', workspace) !== workspace) fail('context.workspace', 'provide one canonical absolute workspace directory')
  const selection = readPolicySelection(workspace)
  if (selection.active === undefined) return JSON.stringify(selection)
  const control = policyControlPath(workspace)
  try {
    const parent = lstatSync(control, { bigint: true })
    const file = lstatSync(control + '/' + selection.active, { bigint: true })
    const safe = parent.isDirectory() && !parent.isSymbolicLink() && file.isFile() && !file.isSymbolicLink() && file.nlink === 1n
    return JSON.stringify([selection, safe, String(parent.dev), String(parent.ino), String(parent.ctimeNs), String(file.dev), String(file.ino), String(file.ctimeNs), String(file.size), String(file.mtimeNs)])
  } catch {
    return JSON.stringify([selection, 'unreadable'])
  }
}

export function readPolicyDocument(workspace: string, file?: string): PolicyDocument {
  if (file !== undefined) return readPolicyFile(workspace, file)
  if (typeof workspace !== 'string' || canonicalPath('.', workspace) !== workspace) fail('context.workspace', 'provide one canonical absolute workspace directory')
  const selection = readPolicySelection(workspace)
  if (selection.active !== undefined) return readPolicyFile(workspace, selection.active)
  return Object.freeze({ exists: false, files: selection.files, ...(selection.reason === undefined ? {} : { fallback: selection.reason }) })
}

export function writePolicyDocument(workspace: string, expected: PolicyVersion, content: string, file?: string): PolicyDocument {
  if (typeof workspace !== 'string' || canonicalPath('.', workspace) !== workspace) fail('context.workspace', 'provide one canonical absolute workspace directory')
  readWorkspaceRootId(workspace)
  if (typeof content !== 'string') fail('policy.source', 'provide the policy text as a UTF-8 string')
  const bytes = Buffer.from(content, 'utf8')
  if (bytes.length < 1 || bytes.length > MAX_POLICY_BYTES) fail('policy.source', `use policy.yaml between 1 and ${MAX_POLICY_BYTES} bytes`)
  let target = file
  if (target === undefined) {
    const selection = readPolicySelection(workspace)
    if (selection.active !== undefined) target = selection.active
    else if (selection.state === 'missing') target = POLICY_FILE
    else throw new Error('policy selection required: choose one configuration file first')
  }
  if (!isPolicyFileName(target)) fail('policy.source', 'use a safe policy file name directly inside .dsh-guard')
  const control = policyControlPath(workspace), source = control + '/' + target
  let directory: ReturnType<typeof lstatSync>
  try { directory = lstatSync(control) } catch (error) {
    if ((error as { code?: string })?.code !== 'ENOENT') return fail('policy.source', 'inspect the policy directory')
    io('policy.source', 'create a real .dsh-guard directory in the workspace', () => mkdirSync(control, { mode: 0o700 }))
    directory = lstatSync(control)
  }
  if (!directory.isDirectory() || directory.isSymbolicLink()) fail('policy.source', 'remove symlinks or aliases from .dsh-guard')
  if (io('policy.source', 'create the policy directory', () => realpathSync(control)) !== control) fail('policy.source', 'remove symlinks or aliases from .dsh-guard')
  const current = readPolicyFile(workspace, target)
  if (current.exists !== expected.exists || (expected.exists && current.digest !== expected.digest)) throw new PolicyConflict('policy source changed before save')
  const digest = createHash('sha256').update(bytes).digest('hex')
  const temporary = control + '/.' + target + '.' + randomBytes(8).toString('hex') + '.tmp'
  let fd = -1
  try {
    fd = io('policy.source', 'create a temporary policy file', () => openSync(temporary, 'wx', 0o600))
    let offset = 0
    while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset)
    fsyncSync(fd)
    closeSync(fd); fd = -1
    io('policy.source', `replace ${target}`, () => renameSync(temporary, source))
  } catch (error) {
    closeQuietly(fd)
    try { unlinkSync(temporary) } catch {}
    throw error
  }
  const written = readPolicyFile(workspace, target)
  if (!written.exists || written.digest !== digest || written.content !== content) throw new Error('policy source changed while it was written')
  return written
}

function compileConfigFromSource(frozenContext: Context, registry: readonly Capability[], source: SourceRead): GuardConfig {
  const workspace = frozenContext.workspace
  const doc = parsePolicy(source.text)
  onlyKeys(doc, TOP_KEYS, 'policy', 'use only version, sandboxBackend, tools, externalTools, skills, and officerAsk')
  const externals = parseExternalTools(doc.get('externalTools'))
  const skills = parseSkills(doc.get('skills'))
  if (doc.get('version') !== 1) fail('policy.version', 'set version to the integer 1')
  let backend: Backend = 'landlock'
  if (doc.has('sandboxBackend')) {
    const value = doc.get('sandboxBackend')
    if (value !== 'landlock' && value !== 'bwrap') fail('policy.sandboxBackend', 'use landlock or bwrap')
    backend = value
  }
  const rawTools = doc.get('tools')
  if (!(rawTools instanceof Map)) fail('policy.tools', 'provide a tools mapping of registered tool names')
  const byName = registryByName(registry)
  const selected: SelectedRule[] = []
  for (const [rawName, rawRules] of rawTools) {
    if (typeof rawName !== 'string' || rawName.length === 0) fail('policy.tools', 'use nonempty registered tool names as keys')
    const matches = byName.get(rawName)
    const capability = matches?.length === 1 ? matches[0] : undefined
    if (!capability) fail('policy.tools', 'select each tool by its exact unambiguous registered name')
    selected.push({ name: rawName, capability, rules: rulesFor(rawRules, rawName, capability, workspace) })
  }
  selected.sort((left, right) => compareText(left.name, right.name))
  const names = selected.map(item => item.name)
  const tools: ToolPolicy[] = selected.map(item => ({
    key: item.capability.key, hard: [{ source: 'guard-protection', rules: hardFor(item.capability) }], template: item.rules,
  }))
  const compiled = compilePolicy({ context: frozenContext, backend, capabilities: selected.map(item => item.capability), tools })
  if (!compiled.ok) fail('policy', 'use only supported effects and valid static rules for registered tools')
  assertRepresentable(backend, compiled.value, selected)
  const body = compilePolicy({ context: frozenContext, backend, capabilities: selected.map(item => item.capability), tools: relaxedTools(tools) })
  if (!body.ok) fail('policy', 'use only supported effects and valid static rules for registered tools')
  assertRepresentable(backend, body.value, selected)
  const officerAsk = parseOfficerAsk(doc.get('officerAsk'), selected, compiled.value, workspace, policyControlPath(workspace), externals, skills)
  return Object.freeze({
    context: frozenContext, rootId: source.rootId, sourceId: source.sourceId, digest: source.digest,
    snapshot: compiled.value, bodySnapshot: body.value, source: source.source, tools: Object.freeze([...names]),
    controlDir: policyControlPath(workspace),
    ...(source.policyFile === undefined ? {} : { policyFile: source.policyFile }),
    policyFiles: Object.freeze(source.policyFiles ?? (source.policyFile === undefined ? [] : [source.policyFile])),
    ...(source.fallback === undefined ? {} : { fallback: source.fallback }),
    externals,
    skills,
    officerAsk,
  })
}

export function readConfig(context: Context, registry: readonly Capability[], file: string = POLICY_FILE): GuardConfig {
  const frozenContext = freezeContext(context)
  const workspace = frozenContext.workspace
  const source = readSource(workspace, file)
  return compileConfigFromSource(frozenContext, registry, source)
}

function fallbackPolicyText(registry: readonly Capability[]): string {
  const read = registry.some(item => item.key.name === 'read')
  return read ? "version: 1\ntools:\n  read:\n    read:\n      allow: ['.']\n" : "version: 1\ntools: {}\n"
}

export function readReadonlyFallbackConfig(context: Context, registry: readonly Capability[], selection: PolicySelection): GuardConfig {
  if (selection.active !== undefined) fail('policy.source', 'a readonly fallback cannot select a policy file')
  const frozenContext = freezeContext(context)
  const workspace = frozenContext.workspace
  const text = fallbackPolicyText(registry)
  const bytes = Buffer.from(text, 'utf8')
  const digest = createHash('sha256').update(bytes).digest('hex')
  const filesDigest = createHash('sha256').update(selection.files.join('\0')).digest('hex')
  const reason = selection.reason ?? (selection.state === 'multiple' ? 'multiple' : 'missing')
  const sourceId = `builtin:readonly:${reason}:${filesDigest}:${digest}`
  return compileConfigFromSource(frozenContext, registry, {
    rootId: readWorkspaceRootId(workspace),
    sourceId,
    digest,
    source: '<builtin:readonly>',
    text,
    policyFiles: selection.files,
    fallback: reason,
  })
}

export function readSelectedConfig(context: Context, registry: readonly Capability[]): GuardConfig {
  const frozenContext = freezeContext(context)
  const selection = readPolicySelection(frozenContext.workspace)
  if (selection.active !== undefined) {
    const config = readConfig(frozenContext, registry, selection.active)
    return Object.freeze({ ...config, policyFiles: selection.files })
  }
  return readReadonlyFallbackConfig(frozenContext, registry, selection)
}
