import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { registerGuardRoutes, type ReviewPort, type GuardWebHost } from './routes.ts'
export { registerGuardRoutes } from './routes.ts'
export { preparePrograms } from '@dsh-session-guard/dsh-adapter'
import {
  createManagedResolverHost, preparePrograms, registerPreset, MANAGED_PRESET_ID,
  type Installation, type Agent, type Binding, type Host, type HostScope, type Registration,
} from '@dsh-session-guard/dsh-adapter'
import { authorizeWeb, sandboxAvailability } from '@dsh-session-guard/execution'
import type { Capability, Context, ToolKey } from '@dsh-session-guard/policy'
import { externalToolFingerprint, readConfigCandidate, readPolicyProbe, readPolicySelection, readSelectedConfig, withExternalAvailability, type ExternalToolAvailability, type GuardConfig } from './config.ts'
import { previewConfig, type SandboxAvailability } from './preview.ts'
import { createGuardTrust, type Challenge, type GuardTrustDetails, type TrustMode, type TrustScope } from './trust.ts'
import { createGuardSessionService } from './service.ts'
import { createGuardOfficer } from '@dsh-session-guard/officer'
import { createOfficerHub, type OfficerHub } from './officer-hub.ts'
export type { GuardSessionService, GuardLeaseView, GuardServiceResult } from './service.ts'

export type TrustedWorkspace = Readonly<{ path: string; sessionIds: readonly string[] }>
export type GuardActivationDeps = Readonly<{
  home: string; user: string; hostId: string
  programs?: Installation
  sandbox?: () => SandboxAvailability
  askOfficer?: Host['askOfficer']
  officerCancel?: (sessionId: string) => void
  reportOfficer?: Host['reportOfficer']
  workspaces(): readonly TrustedWorkspace[]
}>
export type GuardBinding = Binding & Readonly<{ current?: () => boolean }>
export type ManagedRegistration = Registration & Readonly<{
  attach(agent: Agent, resolve: (agent: Agent) => GuardBinding): void
  revoke(agent: Agent): void
}>
export type GuardActivation = Readonly<{
  begin(): Challenge | undefined
  accept(challenge: Challenge, scope: TrustScope): void
  cancel(): void
  reload(): Challenge | undefined
  close(): void
  current(): boolean
  inspect(): Readonly<{ trusted: boolean; revision: number }>
  details(): GuardTrustDetails
  tools(): readonly string[]
  validatePolicy(content: string): Readonly<{ preview: string; previewDigest: string; configDigest: string; revision: number }>
  ready(): Promise<void>
}>
export type GuardHostActivation = ManagedRegistration & ReviewPort & Readonly<{
  close(): Promise<void>
  inspect(sessionId: string): Readonly<{ trusted: boolean; revision: number }>
  details(sessionId: string): GuardTrustDetails
  tools?(sessionId: string): readonly string[]
  validatePolicy(sessionId: string, content: string): Readonly<{ preview: string; previewDigest: string; configDigest: string; revision: number }>
  invalidateWorkspace(sessionId: string): void
  prepareManaged?(scope: HostScope, agent: Agent): void
}>

type WebName = 'web_search' | 'web_fetch'
type Release = () => unknown
type Entry = Readonly<{ agent: Agent; activation: GuardActivation }>
type Observed = Readonly<{ identity: string; generation: number; revision: number }>

const SERVICE = 'files'
const READ_KEY: ToolKey = Object.freeze({ source: 'native', owner: 'dsh-session-guard', name: 'read' })
const WEB_SEARCH_KEY: ToolKey = Object.freeze({ source: 'dsh-native', owner: 'dsh.web', name: 'web_search' })
const WEB_FETCH_KEY: ToolKey = Object.freeze({ source: 'dsh-native', owner: 'dsh.web', name: 'web_fetch' })
const WEB_KEYS: Readonly<Record<WebName, ToolKey>> = Object.freeze({
  web_search: WEB_SEARCH_KEY,
  web_fetch: WEB_FETCH_KEY,
})
const READ_CAPABILITY: Capability = Object.freeze({
  key: READ_KEY, service: SERVICE, executor: 'fs', effects: Object.freeze(['read'] as const),
})
const WRITE_CAPABILITY: Capability = Object.freeze({
  key: { ...READ_KEY, name: 'write' }, service: SERVICE, executor: 'fs', effects: Object.freeze(['write'] as const),
})
const EDIT_CAPABILITY: Capability = Object.freeze({
  key: { ...READ_KEY, name: 'edit' }, service: SERVICE, executor: 'fs', effects: Object.freeze(['read', 'write'] as const),
})
const WEB_SEARCH_CAPABILITY: Capability = Object.freeze({
  key: WEB_SEARCH_KEY, service: 'web', executor: 'web', effects: Object.freeze(['web'] as const),
})
const WEB_FETCH_CAPABILITY: Capability = Object.freeze({
  key: WEB_FETCH_KEY, service: 'web', executor: 'web', effects: Object.freeze(['web'] as const),
})
const CAPABILITIES: readonly Capability[] = Object.freeze([
  READ_CAPABILITY, WRITE_CAPABILITY, EDIT_CAPABILITY, WEB_SEARCH_CAPABILITY, WEB_FETCH_CAPABILITY,
])

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function supportedCapability(name: string, programs?: Installation): Capability | undefined {
  if (name === 'bash' || name === 'grep' || name === 'glob') return programs?.[name]?.capability
  if (name === 'read') return READ_CAPABILITY
  if (name === 'write') return WRITE_CAPABILITY
  if (name === 'edit') return EDIT_CAPABILITY
  if (name === 'web_search') return WEB_SEARCH_CAPABILITY
  if (name === 'web_fetch') return WEB_FETCH_CAPABILITY
  return undefined
}
function incrementCounter(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0 || value >= Number.MAX_SAFE_INTEGER) throw new Error(`${label} is exhausted`)
  return value + 1
}
function createGenerationAllocator(): () => number {
  let sequence = 0
  return () => {
    sequence = incrementCounter(sequence, 'guard activation generation')
    return sequence
  }
}
function presetMatches(host: Host, agent: Agent, id: string): boolean {
  return host.agentPresets.presetForSession(agent.session) === id &&
    host.agentPresets.composedPreset(agent.ctx) === id
}
function workspacePath(host: Host, agent: Agent, deps: GuardActivationDeps): string {
  if (typeof deps.home !== 'string' || !deps.home || typeof deps.user !== 'string' || !deps.user ||
      typeof deps.hostId !== 'string' || !deps.hostId || typeof deps.workspaces !== 'function') {
    throw new Error('guard activation identity is invalid')
  }
  const session = agent.session
  if (typeof session.id !== 'string' || !session.id || host.agents.get(session.id) !== agent ||
      typeof session.header.cwd !== 'string' || !session.header.cwd) {
    throw new Error('guard session is not registered by the host')
  }
  const roots: unknown = deps.workspaces()
  if (!Array.isArray(roots)) throw new Error('authoritative workspaces are unavailable')
  let found: string | undefined
  for (const root of roots as readonly unknown[]) {
    if (!record(root)) throw new Error('authoritative workspace registry is invalid')
    const path = root.path, ids = root.sessionIds
    if (typeof path !== 'string' || !path || !Array.isArray(ids) ||
        !ids.every((value: unknown) => typeof value === 'string' && value.length > 0)) {
      throw new Error('authoritative workspace registry is invalid')
    }
    if (!ids.includes(session.id)) continue
    if (found !== undefined) throw new Error('guard session belongs to more than one workspace')
    found = path
  }
  if (found === undefined || session.header.cwd !== found) throw new Error('guard session does not match its authoritative workspace')
  return found
}
function assertSafeWorkspaceHome(workspace: string, home: string): void {
  const current = resolve(workspace), store = resolve(home)
  if (current === '/' || store === '/' || current === store ||
      current.startsWith(store + '/') || store.startsWith(current + '/')) {
    throw new Error('trust store overlaps workspace')
  }
}
function sameCapability(actual: Capability, expected: Capability): boolean {
  return actual.key.source === expected.key.source && actual.key.owner === expected.key.owner &&
    actual.key.name === expected.key.name && actual.service === expected.service &&
    actual.executor === expected.executor && actual.effects.length === expected.effects.length &&
    actual.effects.every(effect => expected.effects.includes(effect))
}
function assertSupported(config: GuardConfig, programs?: Installation): void {
  if (!Array.isArray(config.tools) || config.tools.length !== config.snapshot.tools.length) {
    throw new Error('registered tools do not match the policy')
  }
  const names = new Set<string>()
  // The compiler sorts by the complete key, while the preview sorts by name.
  for (const name of config.tools) {
    if (typeof name !== 'string' || names.has(name)) throw new Error('registered tools do not match the policy')
    names.add(name)
    const expected = supportedCapability(name, programs)
    const tool = config.snapshot.tools.find(entry => entry.capability.key.name === name)
    if (!expected || !tool || !sameCapability(tool.capability, expected)) {
      throw new Error('registered tools do not match the policy')
    }
  }
}
function configIdentity(config: GuardConfig): string {
  const subject = config.context.subject
  const identity = JSON.stringify([
    subject.host, subject.session, subject.product, config.context.workspace,
    config.rootId, config.sourceId, config.digest, config.tools, config.externals.map(entry => [entry.name, entry.mode]), config.skills.map(entry => [entry.name, entry.mode]),
    config.officerAsk.map(entry => [entry.tool, entry.allowedPaths, entry.checkItems, entry.skills, entry.timeoutMs ?? null]),
  ])
  if (identity === undefined) throw new Error('guard configuration identity is invalid')
  return identity
}
function configuredCapabilities(deps: GuardActivationDeps): Capability[] {
  const configured = [...CAPABILITIES]
  if (deps.programs?.glob) configured.push(deps.programs.glob.capability)
  if (deps.programs?.grep) configured.push(deps.programs.grep.capability)
  if (deps.programs?.bash) configured.push(deps.programs.bash.capability)
  return configured
}
function observedExternalTools(host: Host, agent: Agent, config: GuardConfig): readonly ExternalToolAvailability[] {
  const observed: ExternalToolAvailability[] = []
  for (const entry of config.externals) {
    let definition: unknown
    try { definition = host.tools.get(entry.name, agent) } catch { definition = undefined }
    if (definition === undefined || definition === null) continue
    observed.push(Object.freeze({ name: entry.name, fingerprint: externalToolFingerprint(definition) }))
  }
  return Object.freeze(observed)
}
function readAuthoritative(
  host: Host, agent: Agent, id: string, deps: GuardActivationDeps, generation: number, revision: number,
  cache?: { key?: string; config?: GuardConfig },
): GuardConfig {
  const workspace = workspacePath(host, agent, deps)
  assertSafeWorkspaceHome(workspace, deps.home)
  if (!presetMatches(host, agent, id)) throw new Error('guard preset is not composed for this session')
  const subject = Object.freeze({ host: deps.hostId, session: agent.session.id, generation, product: 'guard' as const })
  const context: Context = Object.freeze({ workspace, revision, subject })
  const baseKey = `${generation}\0${revision}\0${readPolicyProbe(workspace)}`
  if (cache !== undefined && cache.config !== undefined && cache.key === baseKey) return cache.config
  const config = readSelectedConfig(context, configuredCapabilities(deps))
  if (id === MANAGED_PRESET_ID && config.externals.length > 0) throw new Error('external tools are not supported by the managed Guard preset')
    if (id === MANAGED_PRESET_ID && config.skills.length > 0) throw new Error('skills are not supported by the managed Guard preset')
  const prepared = withExternalAvailability(config, observedExternalTools(host, agent, config))
  assertSupported(prepared, deps.programs)
  if (cache !== undefined) {
    cache.key = baseKey
    cache.config = prepared
  }
  // The old lease can still mask tools. The new lease verifies live definitions after detach.
  return prepared
}

function makeEntry(
  host: Host, agent: Agent, registration: ManagedRegistration, deps: GuardActivationDeps, nextGeneration: () => number,
): GuardActivation {
  let closed = false, epoch = 0, acquired = false
  let confirmed: GuardConfig | undefined
  let observed: Observed | undefined
  const readCache: { key?: string; config?: GuardConfig } = {}
  const initialWorkspace = workspacePath(host, agent, deps)
  assertSafeWorkspaceHome(initialWorkspace, deps.home)
  const generation = nextGeneration()

  const authoritative = (): GuardConfig => {
    const base = observed
    const probe = readAuthoritative(
      host, agent, registration.id, deps, base?.generation ?? generation, base?.revision ?? 1, readCache,
    )
    const identity = configIdentity(probe)
    if (base === undefined) {
      observed = Object.freeze({ identity, generation, revision: 1 })
      return probe
    }
    if (base.identity === identity) return probe
    const revision = incrementCounter(base.revision, 'guard policy revision')
    const fresh = readAuthoritative(host, agent, registration.id, deps, base.generation, revision, readCache)
    observed = Object.freeze({ identity: configIdentity(fresh), generation: base.generation, revision })
    return fresh
  }

  const detach = (): void => {
    epoch += 1
    confirmed = undefined
    if (!acquired) return
    acquired = false
    registration.revoke(agent)
    try { deps.officerCancel?.(agent.session.id) } catch {}
  }

  const trust = createGuardTrust(deps.home, authoritative, detach, deps.user, deps.sandbox ?? sandboxAvailability)
  const current = (requireOwnership = true): boolean => {
    if (closed) return false
    try {
      const config = trust.current()
      if (config !== confirmed) return false
      return acquired && (!requireOwnership || registration.owns(agent))
    } catch { return false }
  }
  const acquire = (config: GuardConfig): void => {
    detach()
    const token = ++epoch
    const external = []
    for (const entry of config.externals) {
      let definition: unknown
      if (entry.available) {
        try { definition = host.tools.get(entry.name, agent) } catch { definition = undefined }
        if (definition !== undefined && definition !== null &&
            (entry.fingerprint === undefined || externalToolFingerprint(definition) !== entry.fingerprint)) definition = undefined
      }
      external.push(Object.freeze({ name: entry.name, mode: entry.mode, ...(definition === undefined || definition === null ? {} : { definition }) }))
    }
    confirmed = config
    const binding: GuardBinding = Object.freeze({
      context: config.context, snapshot: config.bodySnapshot, approvalSnapshot: config.snapshot, key: READ_KEY, service: SERVICE, web: WEB_KEYS,
      ...(external.length === 0 ? {} : { external: Object.freeze(external) }),
      ...(config.skills.length === 0 ? {} : { skills: Object.freeze(config.skills.map(entry => Object.freeze({ name: entry.name, mode: entry.mode }))) }),
      current: () => token === epoch && acquired && current(false),
    })
    let resolved = false
    acquired = true
    try {
      registration.attach(agent, requested => {
        if (requested !== agent || token !== epoch || confirmed !== config) throw new Error('guard binding request is stale')
        resolved = true
        return binding
      })
      if (!resolved || token !== epoch || !acquired || confirmed !== config) {
        throw new Error('guard registration did not bind the composed scope')
      }
    } catch (error) {
      if (epoch === token) {
        epoch += 1
        acquired = false
        confirmed = undefined
        try { registration.revoke(agent) } catch {}
      }
      throw error
    }
  }
  const settle = (): void => {
    const config = trust.current()
    if (confirmed !== config || !acquired || !registration.owns(agent)) acquire(config)
  }
  const abort = (): void => {
    try { trust.cancel() } catch {}
    try { detach() } catch {}
  }
  const begin = (): Challenge | undefined => {
    if (closed) throw new Error('guard activation is closed')
    try {
      const challenge = trust.begin()
      if (challenge !== undefined) {
        let stillTrusted = true
        try { trust.current() } catch { stillTrusted = false }
        if (!stillTrusted) detach()
        return challenge
      }
      settle()
      return undefined
    } catch (error) { abort(); throw error }
  }
  const accept = (challenge: Challenge, scope: TrustScope): void => {
    if (closed) throw new Error('guard activation is closed')
    try { trust.confirm(challenge, scope); settle() } catch (error) { abort(); throw error }
  }
  const cancel = (): void => {
    if (closed) return
    try { trust.cancelPending() } finally {
      let stillTrusted = true
      try { trust.current() } catch { stillTrusted = false }
      if (!stillTrusted) detach()
    }
  }
  const close = (): void => {
    if (closed) return
    closed = true
    try { trust.close() } finally { detach() }
  }
  const ready = async () => {
    const token = epoch
    try {
      await registration.ready?.(agent)
      if (epoch !== token || !current()) throw new Error('guard binding unavailable')
    } catch (error) {
      if (token === epoch) detach()
      throw error
    }
  }
  const validatePolicy = (content: string): Readonly<{ preview: string; previewDigest: string; configDigest: string; revision: number }> => {
    const workspace = workspacePath(host, agent, deps)
    assertSafeWorkspaceHome(workspace, deps.home)
    if (!presetMatches(host, agent, registration.id)) throw new Error('guard preset is not composed for this session')
    const base = observed
    const revision = base?.revision ?? 1
    const subject = Object.freeze({ host: deps.hostId, session: agent.session.id, generation: base?.generation ?? generation, product: 'guard' as const })
    const context: Context = Object.freeze({ workspace, revision, subject })
    const selection = readPolicySelection(workspace)
    const candidate = readConfigCandidate(context, configuredCapabilities(deps), content, selection.active)
    if (registration.id === MANAGED_PRESET_ID && candidate.externals.length > 0) throw new Error('external tools are not supported by the managed Guard preset')
    if (registration.id === MANAGED_PRESET_ID && candidate.skills.length > 0) throw new Error('skills are not supported by the managed Guard preset')
    const config = withExternalAvailability(candidate, observedExternalTools(host, agent, candidate))
    assertSupported(config, deps.programs)
    const preview = previewConfig(config, (deps.sandbox ?? sandboxAvailability)())
    return Object.freeze({ preview: preview.text, previewDigest: preview.digest, configDigest: config.digest, revision })
  }
  const inspect = (): Readonly<{ trusted: boolean; revision: number }> => {
    let revision = observed?.revision ?? 1
    let trusted = false
    try {
      const config = trust.current()
      revision = config.context.revision
      trusted = confirmed === config && acquired && registration.owns(agent) && config.fallback === undefined
    } catch { trusted = false }
    return Object.freeze({ trusted, revision })
  }
  const tools = (): readonly string[] => {
    try {
      const config = trust.current()
      if (confirmed !== config) return []
      return config.tools
    } catch { return [] }
  }
  return Object.freeze({
    begin, accept, cancel, close, reload: begin, ready, current: () => current(true), inspect,
    details: () => trust.details(), tools, validatePolicy,
  })
}

export function createGuardActivation(
  host: Host, agent: Agent, registration: ManagedRegistration, deps: GuardActivationDeps,
): GuardActivation {
  return makeEntry(host, agent, registration, deps, createGenerationAllocator())
}
function managedRegistration(value: Registration): ManagedRegistration {
  const candidate: unknown = value
  if (!record(candidate) || typeof candidate.id !== 'string' || !candidate.id ||
      ['setup', 'attach', 'revoke', 'owns', 'dispose'].some(key => typeof candidate[key] !== 'function')) {
    throw new Error('registration does not implement the managed guard interface')
  }
  return candidate as unknown as ManagedRegistration
}

export async function activateGuard(
  host: Host, deps: GuardActivationDeps, existing?: Registration,
  variant: 'guard' | 'managed' = 'guard', managedResolver?: Parameters<typeof registerPreset>[7],
): Promise<GuardHostActivation> {
  const raw = existing ?? await registerPreset(host, 'guard', authorizeWeb, deps.programs, deps.askOfficer, deps.reportOfficer, variant, variant === 'managed' ? managedResolver : undefined)
  let registration: ManagedRegistration
  try { registration = managedRegistration(raw) } catch (error) { try { await raw.dispose() } catch {}; throw error }
  const entries = new Map<string, Entry>(), releases: Release[] = []
  const nextGeneration = createGenerationAllocator()
  let open = true, closing: Promise<void> | undefined
  const retire = (sessionId: string): void => {
    const entry = entries.get(sessionId)
    if (!entry) return
    entries.delete(sessionId)
    entry.activation.close()
  }
  const ensure = (sessionId: string): GuardActivation => {
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('guard session id is invalid')
    const agent = host.agents.get(sessionId)
    if (!agent || agent.session.id !== sessionId) throw new Error('guard session is not registered by the host')
    const existingEntry = entries.get(sessionId)
    let matches = false
    try { matches = presetMatches(host, agent, registration.id) } catch { matches = false }
    if (existingEntry?.agent === agent && matches) return existingEntry.activation
    if (existingEntry) retire(sessionId)
    if (!matches) throw new Error('guard preset is not composed for this session')
    const activation = makeEntry(host, agent, registration, deps, nextGeneration)
    entries.set(sessionId, Object.freeze({ agent, activation }))
    return activation
  }
  function checkWorkspace(id: string) {
    const selected = ensure(id)
    const root = entries.get(id)?.agent.session.header.cwd
    for (const { activation, agent } of entries.values()) {
      if (activation !== selected && agent.session.header.cwd === root) activation.current()
    }
    return selected
  }
  const node = (sessionId: string): Entry => {
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('guard session id is invalid')
    const agent = host.agents.get(sessionId), entry = entries.get(sessionId)
    if (!agent || !entry || entry.agent !== agent) throw new Error('guard session is not an active selection')
    return entry
  }
  const requireOpen = (): void => { if (!open) throw new Error('guard activation is closed') }
  const close = (): Promise<void> => {
    if (closing) return closing
    open = false
    closing = (async () => {
      const errors: unknown[] = []
      for (const sessionId of [...entries.keys()]) { try { retire(sessionId) } catch (error) { errors.push(error) } }
      for (const release of releases.splice(0).reverse()) { try { await release() } catch (error) { errors.push(error) } }
      try { await registration.dispose() } catch (error) { errors.push(error) }
      if (errors.length > 0) throw errors[0]
    })()
    return closing
  }
  try {
    releases.push(host.on('agent-preset/selected', (sessionId: string, selection?: unknown) => {
      if (!open || typeof sessionId !== 'string' || !sessionId) return
      if (selection !== registration.id) { retire(sessionId); return }
      const entry = entries.get(sessionId), agent = host.agents.get(sessionId)
      if (entry && (!agent || entry.agent !== agent)) retire(sessionId)
    }))
    releases.push(host.on('dispose', () => close()))
  } catch (error) {
    await close().catch(() => undefined)
    throw error
  }
  return Object.freeze({
    id: registration.id, setup: registration.setup, attach: registration.attach,
    revoke(agent: Agent) {
      if (entries.get(agent.session.id)?.agent === agent) retire(agent.session.id)
      else registration.revoke(agent)
    },
    dispose: close,
    async retire(agent: Agent) {
      if (entries.get(agent.session.id)?.agent === agent) retire(agent.session.id)
      await registration.retire(agent)
    },
    async ready(agent: Agent) {
      requireOpen()
      const entry = entries.get(agent.session.id)
      if (!entry) return registration.ready?.(agent)
      if (entry.agent !== agent) throw new Error('guard agent changed')
      return entry.activation.ready()
    },
    owns(agent: Agent): boolean {
      if (!open) return false
      try {
        const entry = entries.get(agent.session.id)
        return entry?.agent === agent ? entry.activation.current() : registration.owns(agent)
      } catch { return false }
    },
    begin(sessionId: string) { requireOpen(); return checkWorkspace(sessionId).begin() },
    accept(sessionId: string, challenge: Challenge, scope: TrustScope) { requireOpen(); node(sessionId).activation.accept(challenge, scope) },
    cancel(sessionId: string) { requireOpen(); node(sessionId).activation.cancel() },
    reload(sessionId: string) { requireOpen(); return checkWorkspace(sessionId).reload() },
    inspect(sessionId: string) { requireOpen(); return ensure(sessionId).inspect() },
    details(sessionId: string) { requireOpen(); return ensure(sessionId).details() },
    tools(sessionId: string) {
      requireOpen()
      const entry = ensure(sessionId)
      return entry.tools()
    },
    validatePolicy(sessionId: string, content: string) { requireOpen(); return ensure(sessionId).validatePolicy(content) },
    invalidateWorkspace(sessionId: string) {
      requireOpen()
      const selected = ensure(sessionId)
      const root = entries.get(sessionId)?.agent.session.header.cwd
      for (const { activation, agent } of entries.values()) {
        if (activation === selected || agent.session.header.cwd !== root) continue
        try { activation.current() } catch {}
      }
    },
    ...(registration.prepareManaged === undefined ? {} : {
      prepareManaged(scope: HostScope, agent: Agent): void {
        requireOpen()
        registration.prepareManaged!(scope, agent)
      },
    }),
    close,
  })
}

function createActivationRouter(host: Host, ordinary: GuardHostActivation, managed: GuardHostActivation): GuardHostActivation {
  const presetIds = Object.freeze([ordinary.id, managed.id])
  const pick = (sessionId: string): GuardHostActivation => {
    const agent = host.agents.get(sessionId)
    if (agent === undefined || agent.session.id !== sessionId) throw new Error('guard session is not registered by the host')
    let selected: unknown
    try { selected = host.agentPresets.presetForSession(agent.session) } catch { selected = undefined }
    if (selected === managed.id) return managed
    if (selected === ordinary.id) return ordinary
    throw new Error('guard session does not select a registered Guard preset')
  }
  const pickAgent = (agent: Agent): GuardHostActivation => pick(agent.session.id)
  const forAgent = (agent: Agent): GuardHostActivation => {
    let selected: unknown
    try { selected = host.agentPresets.presetForSession(agent.session) } catch { selected = undefined }
    const header = agent.session.header?.agentPreset
    if (selected === managed.id || header === managed.id) return managed
    if (selected === ordinary.id || header === ordinary.id) return ordinary
    throw new Error('guard session does not select a registered Guard preset')
  }
  const close = async (): Promise<void> => {
    const results = await Promise.allSettled([ordinary.close(), managed.close()])
    const failed = results.find(result => result.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
  }
  return Object.freeze({
    id: ordinary.id,
    presetIds,
    setup(scope: HostScope, agent: Agent, resolve: (agent: Agent) => Binding) { return forAgent(agent).setup(scope, agent, resolve) },
    attach(agent: Agent, resolve: (agent: Agent) => Binding) { forAgent(agent).attach(agent, resolve) },
    revoke(agent: Agent) { pickAgent(agent).revoke(agent) },
    async retire(agent: Agent) { await pickAgent(agent).retire(agent) },
    async ready(agent: Agent) { await pickAgent(agent).ready?.(agent) },
    owns(agent: Agent) { try { return pickAgent(agent).owns(agent) } catch { return false } },
    begin(sessionId: string) { return pick(sessionId).begin(sessionId) },
    accept(sessionId: string, challenge: Challenge, scope: TrustScope) { pick(sessionId).accept(sessionId, challenge, scope) },
    cancel(sessionId: string) { pick(sessionId).cancel(sessionId) },
    reload(sessionId: string) { return pick(sessionId).reload(sessionId) },
    inspect(sessionId: string) { return pick(sessionId).inspect(sessionId) },
    details(sessionId: string) { return pick(sessionId).details(sessionId) },
    tools(sessionId: string) { return pick(sessionId).tools?.(sessionId) ?? [] },
    validatePolicy(sessionId: string, content: string) { return pick(sessionId).validatePolicy(sessionId, content) },
    invalidateWorkspace(sessionId: string) { pick(sessionId).invalidateWorkspace(sessionId) },
    prepareManaged(scope: HostScope, agent: Agent) {
      if (managed.prepareManaged === undefined) throw new Error('managed session assembly is unavailable')
      managed.prepareManaged(scope, agent)
    },
    close,
    dispose: close,
  })
}

export const inject = ['loader', 'fs', 'agentPresets', 'agents', 'tools', 'approval', 'subagents', 'workspaceRegistry', 'webServer', 'deviceHub', 'web']
type Lifecycle = { on(event: 'dispose', release: () => unknown): unknown }
const active = new WeakMap<Lifecycle, symbol>()

export function registerManaged(ctx: Host) {
  return registerPreset(ctx, 'guard')
}

export function apply(ctx: Lifecycle, pluginConfig?: unknown) {
  if (active.has(ctx)) throw new Error('plugin already active on this context')
  const incarnation = Symbol()
  active.set(ctx, incarnation)
  let activation: GuardHostActivation | undefined
  let service: { dispose(): void } | undefined
  let officer: { dispose(): Promise<void> } | undefined
  let officerHub: OfficerHub | undefined
  const release = async () => {
    if (active.get(ctx) === incarnation) active.delete(ctx)
    const hubRuntime = officerHub
    officerHub = undefined
    try { hubRuntime?.dispose() } catch {}
    const officerRuntime = officer
    officer = undefined
    try { await officerRuntime?.dispose() } catch {}
    service?.dispose()
    service = undefined
    return activation?.close()
  }
  try {
    if (!('effect' in ctx)) { ctx.on('dispose', release); return }
    if (typeof ctx.effect !== 'function') throw new Error('lifecycle effect unavailable')
    ctx.effect(() => release)
  } catch (error) { release(); throw error }
  return start(ctx as unknown as Host, pluginConfig).catch(async error => {
    await release()
    throw error
  })
  async function start(host: Host, pluginConfig: unknown) {
    const { resolveDshHome } = await import('@deepseek-ai/dsh-home-paths')
    if (active.get(ctx) !== incarnation) return
    const home = resolveDshHome()
    const uid = process.geteuid?.()
    if (typeof home !== 'string' || !home || uid === undefined || !host.workspaceRegistry) {
      throw new Error('DSH Home, user or workspace registry unavailable')
    }
    const registry = host.workspaceRegistry
    const programs = await preparePrograms(home)
    if (active.get(ctx) !== incarnation) return
    const askOfficer: Host['askOfficer'] = async input => {
      if (officerHub === undefined) return undefined
      // Resolve the delegation from the currently trusted activation instead
      // of plugin/profile state. A changed policy, trust revision, or detached
      // session fails closed before any Officer review starts.
      let details: GuardTrustDetails | undefined
      try { details = activation?.details(input.sessionId) } catch { return undefined }
      const delegate = details?.officerAsk.find(entry => entry.tool === input.tool)
      if (details === undefined || delegate === undefined) return undefined
      return officerHub.startAsk({ ...input, trustRevision: details.trustRevision }, delegate)
    }
    const officerCancel = (sessionId: string): void => { officerHub?.cancelSession(sessionId) }
    const reportOfficer: Host['reportOfficer'] = report => { officerHub?.reportAsk(report) }
    const deps = { ...(programs ? { programs } : {}), home, user: String(uid), hostId: randomUUID(), workspaces: () => registry.list(), askOfficer, officerCancel, reportOfficer }
    const managedResolver = createManagedResolverHost()
    const ordinaryRegistration = await registerPreset(host, 'guard', authorizeWeb, deps.programs, deps.askOfficer, deps.reportOfficer)
    let managedRegistration: Registration | undefined
    let ordinaryActivation: GuardHostActivation | undefined
    let managedActivation: GuardHostActivation | undefined
    try {
      managedRegistration = await registerPreset(
        host, 'guard', authorizeWeb, deps.programs, deps.askOfficer, deps.reportOfficer,
        'managed', managedResolver,
      )
      ordinaryActivation = await activateGuard(host, deps, ordinaryRegistration)
      managedActivation = await activateGuard(host, deps, managedRegistration, 'managed')
      activation = createActivationRouter(host, ordinaryActivation, managedActivation)
    } catch (error) {
      try { await managedActivation?.close() } catch {}
      try { await ordinaryActivation?.close() } catch {}
      if (managedActivation === undefined) { try { await managedRegistration?.dispose() } catch {} }
      if (ordinaryActivation === undefined) { try { await ordinaryRegistration.dispose() } catch {} }
      throw error
    }
    if (active.get(ctx) !== incarnation) { await activation.close(); return }
    const configured = pluginConfig === undefined ? undefined : (record(pluginConfig) ? pluginConfig.officer : undefined)
    const ignoredProfileOfficerAsk = pluginConfig !== undefined && record(pluginConfig) && Object.hasOwn(pluginConfig, 'officerAsk')
    let createdOfficer
    try { createdOfficer = await createGuardOfficer(host, configured) } catch { createdOfficer = undefined }
    if (active.get(ctx) !== incarnation) { if (createdOfficer) await createdOfficer.dispose(); await activation.close(); return }
    officer = createdOfficer
    officerHub = createdOfficer === undefined ? undefined : createOfficerHub(createdOfficer.service, { ignoredProfileOfficerAsk })
    const created = createGuardSessionService(host, activation, { presetId: MANAGED_PRESET_ID })
    managedResolver.attach(created.managed)
    service = created
    const provide = (ctx as unknown as { provide?: (name: string, value: unknown) => void }).provide
    if (typeof provide !== 'function') throw new Error('session guard service cannot be provided')
    provide.call(ctx, 'sessionGuard', created.service)
    if (createdOfficer !== undefined) provide.call(ctx, 'guardOfficer', createdOfficer.service)
    registerGuardRoutes(host as unknown as GuardWebHost, activation, officerHub)
  }
}

export function guardClient(load: (id: string) => unknown): {
  inject: ['slots', 'sidebarRightTabs']; apply: (ctx: {
    effect: (start: () => () => void) => unknown
    slots: { inject: (name: string, register: () => unknown) => void; register: (
      options: { name: string; id?: string; key?: string; order?: number }, component: (props: { sessionId?: string }) => unknown,
    ) => unknown }
    sidebarRightTabs: { register: (definition: {
      id: string; kind: string; title: () => string
      guide?: readonly { id: string; order: number; title: () => string; description?: () => string }[]
    }) => () => void }
  }) => void
} {
  type StatusState = 'hidden' | 'paused' | 'trusted' | 'needs-review' | 'changed'
  type TrustScopeView = 'session' | 'workspace' | 'readonly'
  type FallbackReason = 'missing' | 'multiple' | 'invalid-selection'
  type StatusReply = { state: StatusState; id: string; reason?: string }
  type DetailsReply = { trustRevision: number; preview: string; digest: string; scope: TrustScopeView; policyFile?: string; policyFiles: readonly string[]; fallback?: FallbackReason }
  type ActivePreview = { id: string; outcome: 'preview'; challenge: string; digest?: string | undefined; previous?: string | undefined; preview?: string | undefined; expires?: number | undefined; action: 'enable' | 'reload' }
  type PreviewReply = ActivePreview | { id: string; outcome: 'trusted' | 'unavailable'; reason?: string }
  type CommitOutcome = 'enabled' | 'reloaded' | 'cancelled' | 'changed' | 'expired' | 'invalid'
  type PolicyReply = { id: string; exists: boolean; content?: string | undefined; digest?: string | undefined; affectedSessions: readonly string[]; file?: string; files?: readonly string[]; fallback?: FallbackReason }
  type CandidateReply = { id: string; outcome: 'candidate'; challenge: string; preview: string; previewDigest: string; configDigest: string; revision: number; expires: number }
  type EditorCandidate = CandidateReply & { content: string; baseline: string }
  type SaveOutcome = 'saved' | 'stale' | 'invalid' | 'unavailable'
  type SaveReply = { outcome: SaveOutcome; reason?: string | undefined }
  type OfficerDecisionView = { decision: 'approve' | 'reject' | 'escalate'; reason: string; evidence: readonly string[]; uncertainties: readonly string[]; settledBy?: 'officer' | 'user' | 'timeout' | 'error' }
  type OfficerAskView = { askId: string; tool: string; summary: string; reason: string; effects: readonly string[]; policyRevision: number; trustRevision?: number; allowedPaths: readonly string[]; checkItems: readonly string[] }
  type OfficerEntry = { id: string; kind: 'manual' | 'ask'; title: string; state: 'running' | 'done' | 'error' | 'cancelled'; startedAt: number; decision?: OfficerDecisionView; error?: string; settledBy?: 'officer' | 'user' | 'system'; ask?: OfficerAskView; approval?: 'allowed' | 'denied' | 'fallback' | 'apply-failed' | 'expired' | 'cancelled'; execution?: 'executed' | 'failed' }
  type OfficerReply = { entries: readonly OfficerEntry[]; delegatedTools: readonly string[]; configError?: string }
  type ReactApi = { createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown; useEffect: (effect: () => void | (() => void), deps: readonly unknown[]) => void; useState: <T>(initial: T | (() => T)) => [T, (next: T | ((prev: T) => T)) => void]; useRef: <T>(initial: T) => { current: T } }
  const { createElement: h, useEffect, useRef, useState } = load('react') as ReactApi
  const POLICY_PATH = '.dsh-guard/policy.yaml'
  const POLICY_TEMPLATE = [
    'version: 1',
    'tools:',
    '  read:',
    '    read:',
    '      allow: [src]',
    '      default: deny',
  ].join('\n')
  let sequence = 0
  function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
  function parseStatus(value: unknown, id: string): StatusReply | null {
    if (!isRecord(value) || value.id !== id) return null
    const state = value.state
    if (state !== 'hidden' && state !== 'paused' && state !== 'trusted' && state !== 'needs-review' && state !== 'changed') return null
    return { state, id, ...(typeof value.reason === 'string' && value.reason ? { reason: value.reason } : {}) }
  }
  function parsePreview(value: unknown, id: string): PreviewReply | null {
    if (!isRecord(value) || value.id !== id) return null
    const outcome = value.outcome
    if (outcome === 'trusted' || outcome === 'unavailable') {
      return { id, outcome, ...(typeof value.reason === 'string' && value.reason ? { reason: value.reason } : {}) }
    }
    if (outcome !== 'preview') return null
    const challenge = value.challenge
    if (typeof challenge !== 'string' || !challenge) return null
    const rawAction = value.action
    if (rawAction !== undefined && rawAction !== 'enable' && rawAction !== 'reload') return null
    const previous = typeof value.previous === 'string' && value.previous ? value.previous : undefined
    const action: 'enable' | 'reload' = rawAction === 'enable' || rawAction === 'reload' ? rawAction : previous ? 'reload' : 'enable'
    return { id, outcome, challenge, previous, action, digest: typeof value.digest === 'string' && value.digest ? value.digest : undefined,
      preview: typeof value.preview === 'string' ? value.preview : undefined, expires: typeof value.expires === 'number' && Number.isFinite(value.expires) ? value.expires : undefined }
  }
  function parseDetails(value: unknown, id: string): DetailsReply | null {
    if (!isRecord(value) || value.id !== id || value.outcome !== 'details') return null
    const revision = value.trustRevision, preview = value.preview, digest = value.digest, scope = value.scope
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) return null
    if (typeof preview !== 'string' || typeof digest !== 'string' || digest.length === 0) return null
    if (scope !== 'session' && scope !== 'workspace' && scope !== 'readonly') return null
    const rawFiles = value.policyFiles
    if (rawFiles !== undefined && (!Array.isArray(rawFiles) || !rawFiles.every(item => typeof item === 'string' && item.length > 0))) return null
    const fallback = value.fallback
    if (fallback !== undefined && fallback !== 'missing' && fallback !== 'multiple' && fallback !== 'invalid-selection') return null
    return {
      trustRevision: revision, preview, digest, scope,
      ...(typeof value.policyFile === 'string' && value.policyFile ? { policyFile: value.policyFile } : {}),
      policyFiles: rawFiles === undefined ? [] : [...rawFiles],
      ...(fallback === undefined ? {} : { fallback }),
    }
  }
  function parsePolicy(value: unknown, id: string): PolicyReply | null {
    if (!isRecord(value) || value.id !== id || value.outcome !== 'policy') return null
    const rawAffected = value.affectedSessions
    if (!Array.isArray(rawAffected) || !rawAffected.every(item => typeof item === 'string' && item.length > 0)) return null
    const affectedSessions = [...rawAffected] as string[]
    const rawFiles = value.files
    if (rawFiles !== undefined && (!Array.isArray(rawFiles) || !rawFiles.every(item => typeof item === 'string' && item.length > 0))) return null
    const fallback = value.fallback
    if (fallback !== undefined && fallback !== 'missing' && fallback !== 'multiple' && fallback !== 'invalid-selection') return null
    const fallbackReason: FallbackReason | undefined = fallback === undefined ? undefined : fallback
    const metadata = {
      ...(typeof value.file === 'string' && value.file ? { file: value.file } : {}),
      ...(rawFiles === undefined ? {} : { files: [...rawFiles] }),
      ...(fallbackReason === undefined ? {} : { fallback: fallbackReason }),
    }
    if (value.exists === false) return { id, exists: false, affectedSessions, ...metadata }
    if (value.exists !== true || typeof value.content !== 'string' || typeof value.digest !== 'string' || value.digest.length === 0) return null
    return { id, exists: true, content: value.content, digest: value.digest, affectedSessions, ...metadata }
  }
  function parseCandidate(value: unknown, id: string): CandidateReply | null {
    if (!isRecord(value) || value.id !== id || value.outcome !== 'candidate') return null
    const challenge = value.challenge, preview = value.preview, previewDigest = value.previewDigest
    const configDigest = value.configDigest, revision = value.revision, expires = value.expires
    if (typeof challenge !== 'string' || challenge.length === 0 || typeof preview !== 'string' ||
        typeof previewDigest !== 'string' || typeof configDigest !== 'string' || configDigest.length === 0 ||
        typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 ||
        typeof expires !== 'number' || !Number.isFinite(expires)) return null
    return { id, outcome: 'candidate', challenge, preview, previewDigest, configDigest, revision, expires }
  }
  function parseSave(value: unknown): SaveReply | null {
    if (!isRecord(value)) return null
    const outcome = value.outcome
    if (outcome !== 'saved' && outcome !== 'stale' && outcome !== 'invalid' && outcome !== 'unavailable') return null
    return { outcome, ...(typeof value.reason === 'string' && value.reason ? { reason: value.reason } : {}) }
  }
  function parseOfficerState(value: unknown, id: string): OfficerReply | null {
    if (!isRecord(value) || value.id !== id || value.outcome !== 'officer' || !Array.isArray(value.entries) ||
        !Array.isArray(value.delegatedTools) || !value.delegatedTools.every(item => typeof item === 'string')) return null
    if (value.configError !== undefined && typeof value.configError !== 'string') return null
    const entries: OfficerEntry[] = []
    for (const raw of value.entries) {
      if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id.length === 0 || typeof raw.title !== 'string' ||
          (raw.kind !== 'manual' && raw.kind !== 'ask') ||
          (raw.state !== 'running' && raw.state !== 'done' && raw.state !== 'error' && raw.state !== 'cancelled') ||
          typeof raw.startedAt !== 'number' || !Number.isFinite(raw.startedAt)) return null
      const entry: OfficerEntry = { id: raw.id, kind: raw.kind, title: raw.title, state: raw.state, startedAt: raw.startedAt }
      if (raw.error !== undefined) { if (typeof raw.error !== 'string') return null; entry.error = raw.error }
      if (raw.settledBy !== undefined) {
        if (raw.settledBy !== 'officer' && raw.settledBy !== 'user' && raw.settledBy !== 'system') return null
        entry.settledBy = raw.settledBy
      }
      if (raw.approval !== undefined) {
        if (raw.approval !== 'allowed' && raw.approval !== 'denied' && raw.approval !== 'fallback' && raw.approval !== 'apply-failed' && raw.approval !== 'expired' && raw.approval !== 'cancelled') return null
        entry.approval = raw.approval
      }
      if (raw.execution !== undefined) {
        if (raw.execution !== 'executed' && raw.execution !== 'failed') return null
        entry.execution = raw.execution
      }
      if (raw.ask !== undefined) {
        const ask = raw.ask
        if (!isRecord(ask) || typeof ask.askId !== 'string' || typeof ask.tool !== 'string' || typeof ask.summary !== 'string' ||
            typeof ask.reason !== 'string' || typeof ask.policyRevision !== 'number' || !Number.isFinite(ask.policyRevision) ||
            !Array.isArray(ask.effects) || !ask.effects.every(item => typeof item === 'string') ||
            (ask.trustRevision !== undefined && (typeof ask.trustRevision !== 'number' || !Number.isFinite(ask.trustRevision))) ||
            !Array.isArray(ask.allowedPaths) || !ask.allowedPaths.every(item => typeof item === 'string') ||
            !Array.isArray(ask.checkItems) || !ask.checkItems.every(item => typeof item === 'string')) return null
        entry.ask = { askId: ask.askId, tool: ask.tool, summary: ask.summary, reason: ask.reason, effects: [...ask.effects] as string[],
          policyRevision: ask.policyRevision, ...(ask.trustRevision === undefined ? {} : { trustRevision: ask.trustRevision }),
          allowedPaths: [...ask.allowedPaths] as string[], checkItems: [...ask.checkItems] as string[] }
      }
      if (raw.decision !== undefined) {
        const decision = raw.decision
        if (!isRecord(decision) || (decision.decision !== 'approve' && decision.decision !== 'reject' && decision.decision !== 'escalate') ||
            typeof decision.reason !== 'string' || !Array.isArray(decision.evidence) || !decision.evidence.every(item => typeof item === 'string') ||
            !Array.isArray(decision.uncertainties) || !decision.uncertainties.every(item => typeof item === 'string') ||
            (decision.settledBy !== undefined && decision.settledBy !== 'officer' && decision.settledBy !== 'user' && decision.settledBy !== 'timeout' && decision.settledBy !== 'error')) return null
        entry.decision = { decision: decision.decision, reason: decision.reason, evidence: [...decision.evidence] as string[], uncertainties: [...decision.uncertainties] as string[],
          ...(decision.settledBy === undefined ? {} : { settledBy: decision.settledBy }) }
      }
      entries.push(entry)
    }
    return { entries, delegatedTools: [...value.delegatedTools] as string[], ...(value.configError === undefined ? {} : { configError: value.configError }) }
  }
  function splitLines(value: string): string[] {
    return value.split(/\r?\n/).map(item => item.trim()).filter(item => item.length > 0)
  }
  function splitSkills(value: string): string[] {
    return value.split(',').map(item => item.trim()).filter(item => item.length > 0)
  }
  function diffPolicy(before: string, after: string): readonly Readonly<{ sign: string; text: string }>[] {
    const a = before.split('\n'), b = after.split('\n'), rows = a.length, cols = b.length
    if (rows * cols > 250_000) {
      let prefix = 0, suffix = 0
      while (prefix < rows && prefix < cols && a[prefix] === b[prefix]) prefix += 1
      while (suffix < rows - prefix && suffix < cols - prefix && a[rows - 1 - suffix] === b[cols - 1 - suffix]) suffix += 1
      return [
        ...a.slice(0, prefix).map(text => ({ sign: ' ', text })),
        ...a.slice(prefix, rows - suffix).map(text => ({ sign: '-', text })),
        ...b.slice(prefix, cols - suffix).map(text => ({ sign: '+', text })),
        ...a.slice(rows - suffix).map(text => ({ sign: ' ', text })),
      ]
    }
    const dp = Array.from({ length: rows + 1 }, () => new Array<number>(cols + 1).fill(0))
    for (let row = 1; row <= rows; row += 1) {
      for (let col = 1; col <= cols; col += 1) {
        dp[row]![col] = a[row - 1]! === b[col - 1]! ? dp[row - 1]![col - 1]! + 1 : Math.max(dp[row - 1]![col]!, dp[row]![col - 1]!)
      }
    }
    const result: Array<Readonly<{ sign: string; text: string }>> = []
    let row = rows, col = cols
    while (row > 0 || col > 0) {
      if (row > 0 && col > 0 && a[row - 1]! === b[col - 1]!) {
        result.push({ sign: ' ', text: a[row - 1]! }); row -= 1; col -= 1
      } else if (col > 0 && (row === 0 || dp[row]![col - 1]! >= dp[row - 1]![col]!)) {
        result.push({ sign: '+', text: b[col - 1]! }); col -= 1
      } else {
        result.push({ sign: '-', text: a[row - 1]! }); row -= 1
      }
    }
    return result.reverse()
  }
  function parseCommit(value: unknown): { outcome: CommitOutcome; reason?: string } | null {
    const outcome = isRecord(value) ? value.outcome : undefined
    if (outcome !== 'enabled' && outcome !== 'reloaded' && outcome !== 'cancelled' && outcome !== 'changed' && outcome !== 'expired' && outcome !== 'invalid') return null
    return { outcome, ...(isRecord(value) && typeof value.reason === 'string' && value.reason ? { reason: value.reason } : {}) }
  }
  async function request(path: string, fields: [string, string][], signal: AbortSignal): Promise<unknown> {
    const body = new URLSearchParams(); for (const [name, value] of fields) body.append(name, value)
    const response = await fetch(path, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal })
    if (!response.ok) throw new Error('request failed'); return response.json()
  }
  const border = '1px solid rgba(127,127,127,.28)', mono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  const box = { font: 'inherit', fontSize: '12px', lineHeight: 1.45, color: 'inherit', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }
  const css = {
    section: { ...box, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 8px', padding: '6px 8px', border, borderRadius: '6px', background: 'transparent' },
    title: { fontWeight: 500, minWidth: 0 }, muted: { opacity: 0.68, minWidth: 0, overflowWrap: 'anywhere' },
    button: { ...box, minHeight: '26px', padding: '3px 8px', color: 'inherit', background: 'transparent', border, borderRadius: '5px', cursor: 'pointer', outlineOffset: '2px' },
    notice: { ...box, flex: '1 0 100%', opacity: 0.8, overflowWrap: 'anywhere' },
    panel: { ...box, flex: '1 0 100%', display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 },
    pre: { ...box, margin: 0, padding: '8px', maxHeight: 'min(42vh, 20rem)', overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', wordBreak: 'break-word', fontFamily: mono, fontSize: '11.5px', lineHeight: 1.5, border, borderRadius: '5px', background: 'transparent' },
    mono: { ...box, fontFamily: mono, fontSize: '11px', opacity: 0.68, overflowWrap: 'anywhere' },
    guide: { ...box, flex: '1 0 100%', display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0, padding: '8px', border, borderRadius: '5px', overflowWrap: 'anywhere' },
    guideTitle: { ...box, fontWeight: 500, minWidth: 0 },
    guideText: { ...box, margin: 0, opacity: 0.82, lineHeight: 1.5, overflowWrap: 'anywhere' },
    guidePath: { ...box, fontFamily: mono, fontSize: '11.5px', padding: '0 3px', border, borderRadius: '3px' },
    templateNote: { ...box, opacity: 0.68, overflowWrap: 'anywhere' },
    actions: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }, hidden: { display: 'none' },
    editor: { ...box, width: '100%', minHeight: '9rem', margin: 0, padding: '8px', resize: 'vertical', whiteSpace: 'pre', overflow: 'auto', fontFamily: mono, fontSize: '11.5px', lineHeight: 1.5, border, borderRadius: '5px', background: 'transparent', color: 'inherit' },
    input: { ...box, width: '100%', minHeight: '26px', padding: '3px 6px', border, borderRadius: '5px', background: 'transparent', color: 'inherit', fontFamily: mono, fontSize: '11.5px' },
    textareaShort: { ...box, width: '100%', minHeight: '3.6rem', margin: 0, padding: '5px 6px', resize: 'vertical', whiteSpace: 'pre', overflow: 'auto', fontFamily: mono, fontSize: '11.5px', lineHeight: 1.5, border, borderRadius: '5px', background: 'transparent', color: 'inherit' },
  }
  function Panel({ sessionId }: { sessionId?: string }): unknown {
    const id = typeof sessionId === 'string' ? sessionId : ''
    const zh = String(document.documentElement.lang || navigator.language || '').trim().toLowerCase().startsWith('zh')
    const t = zh ? {
      title: '会话权限', review: '查看权限', change: '更改权限', reviewing: '正在查看…', confirming: '正在确认…', confirm: '确认启用', reload: '重新加载更改', cancel: '取消', sessionEnable: '仅本会话启用', workspaceEnable: '保存到工作区并启用', sessionReload: '仅本会话重新加载', workspaceReload: '保存到工作区并重新加载', scopeNote: '仅本会话只在当前 Guard 激活内有效，不写入工作区信任；保存到工作区会让本工作区其他 Guard 会话在配置相同时自动信任。请明确选择。', trustScope: '信任范围：', scopeSession: '仅本会话（当前 Guard 激活）', scopeWorkspace: '保存到工作区', scopeReadonly: '仅可查看（未配置）', readonly: '仅可查看', readonlyTitle: '当前仅可查看', readonlyMissing: '未找到 .dsh-guard 下的权限配置文件。请在右侧栏创建或选择配置文件。', readonlyMultiple: '发现多个权限配置文件。请在右侧栏选择要使用的配置文件。', readonlyInvalid: '当前配置文件选择无效，请重新选择。', selectPolicy: '选择配置文件', selectPolicyLabel: '配置文件', policySelected: '已选择配置文件，请查看并确认权限。', policySelectError: '无法选择配置文件。',
      frame: '权限确认结果', preview: '权限更改预览', paused: '已暂停', trusted: '已信任', needs: '待确认', changed: '已更改', digest: 'SHA-256 ', previous: '此前 SHA-256 ',
      trustedNote: '当前权限已受信任。', effective: '当前生效权限', revision: '受信任修订 ', detailsError: '暂时无法读取当前权限，将自动重试。', unavailable: '权限暂不可用。请检查 .dsh-guard/policy.yaml 后重试。', loadError: '无法加载权限。请检查 .dsh-guard/policy.yaml 后重新查看。', commitError: '无法确认，请重新查看。',
      enabled: '已启用', reloaded: '已重新加载', cancelled: '已取消', cChanged: '已更改', expired: '已过期', invalid: '已失效',
      setupTitle: '检查会话权限配置', setupIntro: '请检查工作区中的权限文件 ', setupIntroAfter: '。再次确认权限前，会话保持暂停。',
      setupHow: '可在上方点击「编辑权限策略」在面板中创建或修改，也可在受限会话之外使用外部编辑器修正。本页会自动刷新。',
      templateNote: '下例仅允许读取 src 目录。', templateLabel: '最小权限模板',
      edit: '编辑权限策略', editTitle: '编辑权限策略', createPolicy: '创建初始策略', editHelp: '修改后先预览生效权限；保存需明确确认，配置或来源变化后仍需重新确认。', previewChanges: '预览更改', previewingEditor: '正在预览…', savePolicy: '保存策略', savingPolicy: '正在保存…', cancelEdit: '取消编辑', changes: '更改',
      policySaved: '策略已保存，请重新查看并确认权限。', policyStale: '策略文件已变化，请重新加载。', policySaveInvalid: '保存确认已失效，请重新预览。', policyLoadError: '无法读取策略文件。', policyCandidateError: '无法预览候选策略。', policyInvalid: '候选策略无效', policyUnavailable: '当前无法读取或写入策略。', policySaveError: '保存失败，请重试。', diff: '策略差异', officerTitle: 'Officer 审查', askOfficer: '交给 Officer 审查', officerTitleLabel: '审查标题', officerChecksLabel: '检查项（每行一项）', officerPathsLabel: '允许读取的路径（每行一项）', officerSkillsLabel: '允许技能（逗号分隔）', officerStart: '开始审查', officerCancelForm: '取消', officerReviewing: '审查中…', officerApproved: '已批准', officerRejected: '已拒绝', officerEscalated: '交还用户', officerFailed: '审查失败', officerApprove: '批准', officerReject: '拒绝', officerHandoff: '交还用户', officerCancelReview: '撤回审查', officerEvidence: '证据：', officerUncertainties: '不确定项：', officerError: 'Officer 不可用。', officerStartError: '无法开始审查。', officerTitleRequired: '请填写审查标题。', officerActiveError: '已有审查进行中。', officerClear: '清除结果', officerAdvisory: '所有 Officer 审查都是建议性的。手工审查不绑定审批；自动 ask 审查也只提供建议，实际批准/拒绝/执行仍由宿主审批卡片中的用户决定。决定理由和证据是不可信模型文本。', officerAskBound: '绑定 ask 的审查（建议）：', officerAskEffects: '效果：', officerPolicyRevision: '策略修订：', officerTrustRevision: '信任修订：', officerAllowedPaths: 'Officer 读取路径：', officerDelegated: '自动交给 Officer 的类型：', officerConfigError: '自动审查配置无效：', officerAdvisoryTag: '建议性', officerAskStillNeedsApproval: '这只设置 Officer 建议；仍需用户在宿主审批卡片中批准。', officerUntrustedReason: 'Officer 理由（不可信）：', officerUserApproved: '用户已批准', officerUserRejected: '用户已拒绝', officerUserEscalated: '用户已交还', officerGuardCancelled: '守卫：审批已取消', officerSettledBy: '处理方：', officerByOfficer: 'Officer', officerByUser: '用户', officerBySystem: '系统', officerGuardAllowed: '守卫：仅本次允许', officerGuardDenied: '守卫：拒绝', officerGuardFallback: '交回宿主审批', officerGuardApplyFailed: '批准未能生效', officerGuardExpired: '批准窗口过期', officerExecutionExecuted: '执行：已完成', officerExecutionFailed: '执行：失败', officerExecutionPending: '执行：等待或未报告', officerApprovedByOfficer: 'Officer 已批准', officerRejectedByOfficer: 'Officer 已拒绝', officerEscalatedByOfficer: 'Officer 转交用户', officerCancelled: '已撤回', officerExpired: '已过期', officerHuman: '用户已接管', workspaceScope: '保存策略会写入工作区策略文件，并影响本工作区的 Guard 会话；确认权限时再显式选择“仅本会话”或“保存到工作区”信任范围：', gestureError: '浏览器未确认用户手势，请直接点击按钮重试。',
    } : {
      title: 'Session permissions', review: 'Review permissions', change: 'Change permissions', reviewing: 'Reviewing…', confirming: 'Confirming…', confirm: 'Confirm enable', reload: 'Reload changes', cancel: 'Cancel', sessionEnable: 'This session only', workspaceEnable: 'Save to workspace and enable', sessionReload: 'This session only, reload', workspaceReload: 'Save to workspace and reload', scopeNote: 'This session only applies to the current Guard activation and is not written to workspace trust. Save to workspace lets other Guard sessions in this workspace trust the same configuration automatically. Choose explicitly.', trustScope: 'Trust scope: ', scopeSession: 'this session only (current Guard activation)', scopeWorkspace: 'saved to workspace', scopeReadonly: 'read-only (not configured)', readonly: 'Read-only', readonlyTitle: 'Read-only for now', readonlyMissing: 'No permission policy file was found under .dsh-guard. Use this panel to create or select a policy file.', readonlyMultiple: 'Multiple permission policy files were found. Choose the one to use from this panel.', readonlyInvalid: 'The policy file selection is invalid. Choose a policy file again.', selectPolicy: 'Select policy file', selectPolicyLabel: 'Policy file', policySelected: 'Policy file selected. Review and confirm permissions.', policySelectError: 'Could not select the policy file.',
      frame: 'Permission confirmation result', preview: 'Permission change preview', paused: 'Paused', trusted: 'Trusted', needs: 'Needs review', changed: 'Changed', digest: 'SHA-256 ', previous: 'Previous SHA-256 ',
      trustedNote: 'The current permissions are trusted.', effective: 'Effective permissions', revision: 'Trusted revision ', detailsError: 'The current permissions cannot be read right now; retrying automatically.', unavailable: 'Permissions are unavailable. Check .dsh-guard/policy.yaml and try again.', loadError: 'Could not load permissions. Check .dsh-guard/policy.yaml and review again.', commitError: 'Could not confirm. Review again.',
      enabled: 'enabled', reloaded: 'reloaded', cancelled: 'cancelled', cChanged: 'changed', expired: 'expired', invalid: 'invalid',
      setupTitle: 'Check session permissions', setupIntro: 'Check the workspace policy at ', setupIntroAfter: '. The session stays paused until permissions can be verified.',
      setupHow: 'Use "Edit policy" above to create or edit the policy from this panel, or edit it outside this restricted session. This page checks for changes automatically.',
      templateNote: 'This example allows reads under src only.', templateLabel: 'Minimal policy template',
      edit: 'Edit policy', editTitle: 'Edit policy', createPolicy: 'Create initial policy', editHelp: 'Preview the effective permissions before saving; saving is explicitly confirmed, and a changed configuration or source still requires a fresh trust confirmation.', previewChanges: 'Preview changes', previewingEditor: 'Previewing…', savePolicy: 'Save policy', savingPolicy: 'Saving…', cancelEdit: 'Cancel editing', changes: 'Changes',
      policySaved: 'Policy saved. Review and confirm permissions again.', policyStale: 'The policy file changed. Reload and review again.', policySaveInvalid: 'The save confirmation expired or is invalid. Preview again.', policyLoadError: 'Could not read the policy file.', policyCandidateError: 'Could not preview the candidate policy.', policyInvalid: 'Invalid candidate policy', policyUnavailable: 'The policy cannot be read or written right now.', policySaveError: 'Save failed. Try again.', diff: 'Policy diff', officerTitle: 'Officer review', askOfficer: 'Ask Officer', officerTitleLabel: 'Review title', officerChecksLabel: 'Check items (one per line)', officerPathsLabel: 'Allowed paths (one per line)', officerSkillsLabel: 'Allowed skills (comma-separated)', officerStart: 'Start review', officerCancelForm: 'Cancel', officerReviewing: 'Reviewing…', officerApproved: 'Approved', officerRejected: 'Rejected', officerEscalated: 'Returned to user', officerFailed: 'Review failed', officerApprove: 'Approve', officerReject: 'Reject', officerHandoff: 'Hand to me', officerCancelReview: 'Cancel review', officerEvidence: 'Evidence: ', officerUncertainties: 'Uncertainties: ', officerError: 'Officer is unavailable.', officerStartError: 'Could not start the review.', officerTitleRequired: 'Enter a review title.', officerActiveError: 'A review is already in progress.', officerClear: 'Clear results', officerAdvisory: 'All Officer reviews are advisory. Manual reviews are not bound to an approval, and automatic ask reviews only recommend; the host approval card still requires your decision before any grant. Decision text and evidence remain untrusted model output.', officerAskBound: 'Ask-bound review (advisory): ', officerAskEffects: 'Effects: ', officerPolicyRevision: 'Policy revision: ', officerTrustRevision: 'Trust revision: ', officerAllowedPaths: 'Officer allowed paths: ', officerDelegated: 'Ask-bound tools: ', officerConfigError: 'Automatic review configuration is invalid: ', officerAdvisoryTag: 'Advisory', officerAskStillNeedsApproval: 'This only sets the Officer recommendation; your approval in the host approval card is still required.', officerUntrustedReason: 'Officer reason (untrusted): ', officerUserApproved: 'User approved', officerUserRejected: 'User rejected', officerUserEscalated: 'User returned it', officerGuardCancelled: 'Guard: approval cancelled', officerSettledBy: 'Settled by: ', officerByOfficer: 'Officer', officerByUser: 'User', officerBySystem: 'System', officerGuardAllowed: 'Guard: allowed once', officerGuardDenied: 'Guard: denied', officerGuardFallback: 'Handed to host approval', officerGuardApplyFailed: 'Approval could not be applied', officerGuardExpired: 'Approval window expired', officerExecutionExecuted: 'Execution: completed', officerExecutionFailed: 'Execution: failed', officerExecutionPending: 'Execution: waiting or not reported', officerApprovedByOfficer: 'Officer approved', officerRejectedByOfficer: 'Officer rejected', officerEscalatedByOfficer: 'Officer escalated to user', officerCancelled: 'Cancelled', officerExpired: 'Expired', officerHuman: 'Taken over by user', workspaceScope: 'Saving writes the workspace policy and affects Guard sessions in this workspace; the trust confirmation separately asks you to choose this session only or save the trust to the workspace:', gestureError: 'The browser did not confirm a user gesture. Click the button directly and try again.',
    }
    const [status, setStatus] = useState<StatusReply | null>(null), [preview, setPreview] = useState<ActivePreview | null>(null), [details, setDetails] = useState<DetailsReply | null>(null), [detailsError, setDetailsError] = useState(false)
    const [notice, setNotice] = useState<string | null>(null), [reviewing, setReviewing] = useState(false), [submitting, setSubmitting] = useState(false)
    const [policyChoice, setPolicyChoice] = useState(''), [policyBusy, setPolicyBusy] = useState(false)
    const [editor, setEditor] = useState<{ content: string; baseline: string; exists: boolean; expectedDigest: string; affectedSessions: readonly string[] } | null>(null)
    const [candidate, setCandidate] = useState<EditorCandidate | null>(null)
    const [editorBusy, setEditorBusy] = useState(false), [editorError, setEditorError] = useState<string | null>(null), [saving, setSaving] = useState(false)
    const [officer, setOfficer] = useState<OfficerReply | null>(null), [officerBusy, setOfficerBusy] = useState(false), [officerError, setOfficerError] = useState<string | null>(null)
    const officerRef = useRef<OfficerReply | null>(null)
    const [officerForm, setOfficerForm] = useState<{ title: string; checkItems: string; allowedPaths: string; skills: string } | null>(null)
    const [frameName] = useState<string>(() => 'dsh-guard-result-' + (++sequence))
    const frameRef = useRef<HTMLIFrameElement | null>(null), pending = useRef<{ kind: 'commit' | 'save'; id: string; frame: HTMLIFrameElement } | null>(null)
    const frameTimer = useRef<ReturnType<typeof setTimeout> | null>(null), sessionRef = useRef<string>(id)
    sessionRef.current = id
    const previewAbort = useRef<AbortController | null>(null), lastState = useRef<StatusState | null>(null)
    const clearPreview = (): void => { previewAbort.current?.abort(); previewAbort.current = null; setPreview(null); setReviewing(false) }
    const clearFrameTimer = (): void => { if (frameTimer.current !== null) { clearTimeout(frameTimer.current); frameTimer.current = null } }
    const stateText: Record<StatusState, string> = { hidden: '', paused: t.paused, trusted: t.trusted, 'needs-review': t.needs, changed: t.changed }
    const commitText: Record<CommitOutcome, string> = { enabled: t.enabled, reloaded: t.reloaded, cancelled: t.cancelled, changed: t.cChanged, expired: t.expired, invalid: t.invalid }
    useEffect(() => {
      const files = details?.policyFiles ?? []
      if (files.length > 0 && files[0] !== undefined && !files.includes(policyChoice)) setPolicyChoice(files[0])
    }, [details, policyChoice])
    useEffect(() => {
      clearPreview(); pending.current = null; lastState.current = null; setStatus(null); setNotice(null); setSubmitting(false); setEditor(null); setCandidate(null); setEditorError(null); setSaving(false); setEditorBusy(false); setOfficer(null); officerRef.current = null; setOfficerBusy(false); setOfficerError(null); setOfficerForm(null); setPolicyChoice(''); setPolicyBusy(false)
      if (!id) return
      let alive = true, timer: ReturnType<typeof setTimeout> | undefined; const controller = new AbortController()
      async function poll(): Promise<void> {
        let verified = false
        try {
          const value = await request('/dsh-session-guard/status', [['id', id]], controller.signal)
          const next = alive ? parseStatus(value, id) : null
          if (next) { verified = true; if (lastState.current !== null && lastState.current !== next.state) clearPreview(); lastState.current = next.state; setStatus(next) }
        } catch {}
        if (!alive) return
        if (!verified) { lastState.current = null; clearPreview(); setStatus(null) }
        timer = setTimeout(poll, 1500)
      }
      void poll()
      return () => { alive = false; controller.abort(); if (timer !== undefined) clearTimeout(timer); previewAbort.current?.abort(); previewAbort.current = null; pending.current = null; clearFrameTimer() }
    }, [id])
    useEffect(() => {
      if (!id || status?.id !== id || status.state !== 'trusted') { setDetails(null); setDetailsError(false); return }
      let timer: ReturnType<typeof setInterval> | undefined
      let controller = new AbortController()
      let sequence = 0
      const load = (): void => {
        controller.abort()
        controller = new AbortController()
        const current = ++sequence, signal = controller.signal
        void request('/dsh-session-guard/details', [['id', id]], signal)
          .then(value => {
            if (signal.aborted || current !== sequence) return
            const next = parseDetails(value, id)
            setDetails(next); setDetailsError(next === null)
          })
          .catch(() => { if (!signal.aborted && current === sequence) { setDetails(null); setDetailsError(true) } })
      }
      load()
      timer = setInterval(load, 5000)
      return () => { controller.abort(); if (timer !== undefined) clearInterval(timer) }
    }, [id, status?.id, status?.state])
    useEffect(() => {
      if (!id || status?.id !== id || status.state === 'hidden') { officerRef.current = null; setOfficer(null); return }
      let alive = true, timer: ReturnType<typeof setInterval> | undefined
      const controller = new AbortController()
      const load = (): void => {
        void request('/dsh-session-guard/officer/state', [['id', id]], controller.signal)
          .then(value => {
            if (!alive) return
            const next = parseOfficerState(value, id), current = officerRef.current
            if (next === null) { if (current !== null) { officerRef.current = null; setOfficer(null) } }
            else if (JSON.stringify(next) !== JSON.stringify(current)) { officerRef.current = next; setOfficer(next) }
          })
          .catch(() => { if (alive && officerRef.current !== null) { officerRef.current = null; setOfficer(null) } })
      }
      load()
      timer = setInterval(load, 2000)
      return () => { alive = false; controller.abort(); if (timer !== undefined) clearInterval(timer) }
    }, [id, status?.id, status?.state])
    async function review(): Promise<void> {
      if (!id || !status || status.id !== id || reviewing || submitting || details?.scope === 'readonly') return
      previewAbort.current?.abort(); const controller = new AbortController(); previewAbort.current = controller; setReviewing(true); setNotice(null); setPreview(null)
      try {
        const next = parsePreview(await request('/dsh-session-guard/preview', [['id', id]], controller.signal), id)
        if (previewAbort.current !== controller || controller.signal.aborted) return
        if (!next) throw new Error('invalid')
        if (next.outcome === 'preview') setPreview(next)
        else setNotice(next.outcome === 'trusted' ? t.trustedNote : t.unavailable + (next.reason ? ' ' + next.reason : ''))
      } catch { if (previewAbort.current === controller && !controller.signal.aborted) { setPreview(null); setNotice(t.loadError) } }
      finally { if (previewAbort.current === controller) { previewAbort.current = null; setReviewing(false) } }
    }
    async function selectPolicyFile(): Promise<void> {
      if (!id || !policyChoice || policyBusy || submitting) return
      setPolicyBusy(true); setNotice(null)
      try {
        const value = await request('/dsh-session-guard/select-policy', [['id', id], ['file', policyChoice]], new AbortController().signal)
        if (isRecord(value) && value.id === id && value.outcome === 'selected' && value.file === policyChoice) {
          setNotice(t.policySelected)
        } else if (isRecord(value) && value.outcome === 'unavailable') {
          setNotice(t.policySelectError + (typeof value.reason === 'string' && value.reason ? ' ' + value.reason : ''))
        } else setNotice(t.policySelectError)
      } catch { setNotice(t.policySelectError) }
      finally { setPolicyBusy(false) }
    }
    function submit(event: unknown, action: 'enable' | 'reload' | 'cancel', scope?: TrustScopeView): void {
      const native = isRecord(event) && isRecord(event.nativeEvent) ? event.nativeEvent : undefined
      const userActivation = (navigator as Navigator & { userActivation?: { isActive?: boolean } }).userActivation
      if (!isRecord(event) || (event.isTrusted !== true && native?.isTrusted !== true) || window.top !== window) return
      if (userActivation !== undefined && typeof userActivation.isActive === 'boolean' && userActivation.isActive !== true) { setNotice(t.gestureError); return }
      if (!preview || preview.id !== id || submitting || (action !== 'cancel' && (action !== preview.action || (scope !== 'session' && scope !== 'workspace')))) return
      const frame = frameRef.current; if (!frame || !document.body) return
      pending.current = { kind: 'commit', id, frame }; setSubmitting(true); setNotice(null); setPreview(null)
      clearFrameTimer()
      frameTimer.current = setTimeout(() => { const ticket = pending.current; if (ticket === null || ticket.id !== id) return; pending.current = null; setSubmitting(false); setNotice(t.commitError) }, 15_000)
      const form = document.createElement('form'); form.method = 'POST'; form.target = frameName; form.action = '/dsh-session-guard/commit'
      const fields: [string, string][] = [['id', id], ['challenge', preview.challenge], ['action', action]]
      if (action !== 'cancel' && scope !== undefined) fields.push(['scope', scope])
      for (const [name, value] of fields) { const input = document.createElement('input'); input.type = 'hidden'; input.name = name; input.value = value; form.append(input) }
      try { document.body.append(form); form.submit() } catch { pending.current = null; clearFrameTimer(); setSubmitting(false); setNotice(t.commitError) } finally { form.remove() }
    }
    async function startOfficerReview(): Promise<void> {
      if (!id || officerForm === null || officerBusy) return
      const title = officerForm.title.trim()
      if (title.length === 0) { setOfficerError(t.officerTitleRequired); return }
      setOfficerBusy(true); setOfficerError(null)
      const requestValue = {
        title, checkItems: splitLines(officerForm.checkItems), allowedPaths: splitLines(officerForm.allowedPaths), skills: splitSkills(officerForm.skills),
      }
      try {
        const value = await request('/dsh-session-guard/officer/start', [['id', id], ['request', JSON.stringify(requestValue)]], new AbortController().signal)
        if (isRecord(value) && value.outcome === 'started') { setOfficerForm(null); setOfficerError(null) }
        else if (isRecord(value) && value.outcome === 'busy') setOfficerError(t.officerActiveError)
        else if (isRecord(value) && value.outcome === 'unavailable') setOfficerError(t.officerError + (typeof value.reason === 'string' && value.reason ? ' ' + value.reason : ''))
        else setOfficerError(t.officerStartError + (isRecord(value) && typeof value.reason === 'string' && value.reason ? ' ' + value.reason : ''))
      } catch { setOfficerError(t.officerStartError) }
      finally { setOfficerBusy(false) }
    }
    async function officerAction(path: string, reviewId: string, decision?: 'approve' | 'reject' | 'escalate'): Promise<void> {
      if (!id || officerBusy) return
      setOfficerBusy(true); setOfficerError(null)
      const fields: [string, string][] = [['id', id], ['reviewId', reviewId]]
      if (decision !== undefined) fields.push(['decision', decision])
      try {
        const value = await request(path, fields, new AbortController().signal)
        const ok = path.endsWith('/cancel') ? isRecord(value) && value.outcome === 'cancelled' && value.cancelled === true
          : isRecord(value) && value.outcome === 'taken' && value.taken === true
        if (!ok) setOfficerError(t.officerStartError)
      } catch { setOfficerError(t.officerStartError) }
      finally { setOfficerBusy(false) }
    }
    function officerStateLabel(entry: OfficerEntry): string {
      if (entry.state === 'running') return t.officerReviewing
      if (entry.state === 'cancelled') return t.officerCancelled
      if (entry.state === 'error') return t.officerFailed
      if (entry.decision?.settledBy === 'timeout') return t.officerExpired
      if (entry.settledBy === 'user') return entry.decision?.decision === 'approve' ? t.officerUserApproved : entry.decision?.decision === 'reject' ? t.officerUserRejected : t.officerUserEscalated
      return entry.decision?.decision === 'approve' ? t.officerApprovedByOfficer : entry.decision?.decision === 'reject' ? t.officerRejectedByOfficer : t.officerEscalatedByOfficer
    }
    function officerReason(entry: OfficerEntry): string {
      if (entry.state === 'cancelled') return t.officerCancelled
      if (entry.state === 'error') return entry.error ?? t.officerFailed
      if (entry.decision === undefined) return ''
      if (entry.decision.settledBy === 'timeout') return t.officerExpired
      if (entry.decision.settledBy === 'user') return t.officerHuman
      if (entry.decision.settledBy === 'error') return t.officerFailed
      return t.officerUntrustedReason + entry.decision.reason
    }
    async function openEditor(): Promise<void> {
      if (!id || editorBusy || saving || submitting || reviewing) return
      if (details?.scope === 'readonly' && details.fallback !== 'missing') return
      clearPreview(); setNotice(null); setEditorError(null); setCandidate(null); setEditorBusy(true)
      try {
        const value = await request('/dsh-session-guard/policy', [['id', id]], new AbortController().signal)
        if (sessionRef.current !== id) return
        const reply = parsePolicy(value, id)
        if (reply) {
          const baseline = reply.exists ? reply.content ?? '' : ''
          setEditor({ content: reply.exists ? baseline : POLICY_TEMPLATE, baseline, exists: reply.exists, expectedDigest: reply.exists ? reply.digest ?? '' : '', affectedSessions: reply.affectedSessions })
        } else if (isRecord(value) && typeof value.reason === 'string') setEditorError(t.policyUnavailable + ' ' + value.reason)
        else setEditorError(t.policyLoadError)
      } catch { setEditorError(t.policyLoadError) }
      finally { setEditorBusy(false) }
    }
    async function previewEditor(): Promise<void> {
      if (!id || !editor || editorBusy || saving || submitting) return
      const snapshot = editor
      setEditorBusy(true); setEditorError(null); setCandidate(null)
      try {
        const value = await request('/dsh-session-guard/policy-candidate', [
          ['id', id], ['content', snapshot.content], ['expectedDigest', snapshot.expectedDigest],
        ], new AbortController().signal)
        if (sessionRef.current !== id) return
        const reply = parseCandidate(value, id)
        if (reply) { setCandidate({ ...reply, content: snapshot.content, baseline: snapshot.baseline }); return }
        if (isRecord(value)) {
          if (value.outcome === 'stale') setEditorError(t.policyStale)
          else if (value.outcome === 'unavailable') setEditorError(t.policyUnavailable + (typeof value.reason === 'string' && value.reason ? ' ' + value.reason : ''))
          else if (value.outcome === 'invalid') setEditorError(t.policyInvalid + (typeof value.reason === 'string' && value.reason ? ' — ' + value.reason : ''))
          else setEditorError(t.policyCandidateError)
        } else setEditorError(t.policyCandidateError)
      } catch { setEditorError(t.policyCandidateError) }
      finally { setEditorBusy(false) }
    }
    function saveDraft(event: unknown): void {
      const native = isRecord(event) && isRecord(event.nativeEvent) ? event.nativeEvent : undefined
      const userActivation = (navigator as Navigator & { userActivation?: { isActive?: boolean } }).userActivation
      if (!isRecord(event) || (event.isTrusted !== true && native?.isTrusted !== true) || window.top !== window) return
      if (userActivation !== undefined && typeof userActivation.isActive === 'boolean' && userActivation.isActive !== true) { setEditorError(t.gestureError); return }
      if (!id || !editor || !candidate || candidate.id !== id || candidate.content !== editor.content || saving || submitting) return
      const frame = frameRef.current; if (!frame || !document.body) return
      pending.current = { kind: 'save', id, frame }; setSaving(true); setNotice(t.savingPolicy); setEditorError(null); setCandidate(null)
      clearFrameTimer()
      frameTimer.current = setTimeout(() => { const ticket = pending.current; if (ticket === null || ticket.id !== id) return; pending.current = null; setSaving(false); setNotice(null); setEditorError(t.policySaveError); setCandidate(null) }, 15_000)
      const form = document.createElement('form'); form.method = 'POST'; form.target = frameName; form.action = '/dsh-session-guard/policy-save'
      for (const [name, value] of [['id', id], ['challenge', candidate.challenge]] as [string, string][]) {
        const input = document.createElement('input'); input.type = 'hidden'; input.name = name; input.value = value; form.append(input)
      }
      try { document.body.append(form); form.submit() } catch { pending.current = null; clearFrameTimer(); setSaving(false); setEditorError(t.policySaveError) } finally { form.remove() }
    }
    function onFrameLoad(): void {
      const ticket = pending.current; if (!ticket || ticket.id !== id) return
      pending.current = null; clearFrameTimer()
      const text = (ticket.frame.contentDocument?.body?.textContent ?? '').trim()
      if (ticket.kind === 'save') {
        let parsed: SaveReply | null = null
        try { if (text) parsed = parseSave(JSON.parse(text)) } catch {}
        setSaving(false); setDetails(null); setDetailsError(false)
        if (!parsed) { setCandidate(null); setEditorError(t.policySaveError); return }
        if (parsed.outcome === 'saved') { setEditor(null); setCandidate(null); setEditorError(null); setDetails(null); setDetailsError(false); setNotice(t.policySaved) }
        else if (parsed.outcome === 'stale') { setEditor(null); setCandidate(null); setEditorError(null); setDetails(null); setDetailsError(false); setNotice(t.policyStale) }
        else if (parsed.outcome === 'invalid') { setCandidate(null); setNotice(t.policySaveInvalid) }
        else { setCandidate(null); setNotice(t.policyUnavailable + (parsed.reason ? ' ' + parsed.reason : '')) }
        return
      }
      let outcome: CommitOutcome | null = null, reason = ''
      try {
        if (text) {
          const parsed = parseCommit(JSON.parse(text))
          if (parsed) { outcome = parsed.outcome; reason = parsed.reason ?? '' }
        }
      } catch {}
      setSubmitting(false); setNotice(outcome ? commitText[outcome] + (outcome === 'invalid' && reason ? ' — ' + reason : '') : t.commitError)
    }
    if (!id) return null
    const shownStatus = status && status.id === id ? status : null
    const visible = shownStatus !== null && shownStatus.state !== 'hidden'
    const activePreview = preview && preview.id === id ? preview : null
    const showSetup = visible && shownStatus?.state === 'paused'
    const readOnly = details?.scope === 'readonly'
    const policyFiles = details?.policyFiles ?? []
    const isReload = activePreview?.action === 'reload', message = submitting ? t.confirming : notice
    const editorDiff = candidate ? diffPolicy(candidate.baseline, candidate.content) : []
    const button = (label: string, onClick: (event: unknown) => void, disabled = false): unknown =>
      h('button', { type: 'button', disabled, onClick, style: disabled ? { ...css.button, opacity: 0.55, cursor: 'default' } : css.button }, label)
    return h('section', { hidden: !visible, 'aria-label': t.title, 'aria-busy': reviewing || submitting || editorBusy || saving || policyBusy, style: visible ? css.section : css.hidden },
      h('iframe', { ref: (node: HTMLIFrameElement | null) => { frameRef.current = node }, name: frameName, title: t.frame, hidden: true, tabIndex: -1, style: css.hidden, onLoad: onFrameLoad }),
      visible ? h('span', { style: css.title }, t.title) : null,
      visible && shownStatus ? h('span', { style: css.muted }, readOnly ? t.readonly : stateText[shownStatus.state]) : null,
      visible && editor === null && !readOnly ? button(reviewing ? t.reviewing : shownStatus?.state === 'trusted' ? t.change : t.review, () => { void review() }, reviewing || submitting) : null,
      visible && editor === null && !activePreview && (!readOnly || details?.fallback === 'missing') ? button(t.edit, () => { void openEditor() }, editorBusy || submitting || saving) : null,
      visible && message ? h('div', { role: 'status', 'aria-live': 'polite', style: css.notice }, message) : null,
      showSetup && editor === null ? h('div', { role: 'note', 'aria-label': t.setupTitle, style: css.guide },
        h('div', { style: css.guideTitle }, t.setupTitle),
        h('div', { style: css.guideText }, t.setupIntro, h('code', { style: css.guidePath }, POLICY_PATH), t.setupIntroAfter),
        shownStatus?.reason ? h('div', { style: css.guideText }, shownStatus.reason) : null,
        h('div', { style: css.guideText }, t.setupHow),
        h('div', { style: css.templateNote }, t.templateNote),
        h('pre', { style: css.pre, tabIndex: 0, 'aria-label': t.templateLabel }, h('code', null, POLICY_TEMPLATE)),
      ) : null,
      visible && readOnly && editor === null && !activePreview ? h('div', { role: 'note', 'aria-label': t.readonlyTitle, style: css.guide },
        h('div', { style: css.guideTitle }, t.readonlyTitle),
        h('div', { style: css.guideText }, details?.fallback === 'multiple' ? t.readonlyMultiple : details?.fallback === 'invalid-selection' ? t.readonlyInvalid : t.readonlyMissing),
        policyFiles.length > 0 ? h('div', { style: css.actions },
          h('select', { style: { ...css.input, width: 'auto', flex: '1 1 160px' }, value: policyChoice, 'aria-label': t.selectPolicyLabel,
            onChange: (event: { target?: { value?: string } }) => setPolicyChoice(event.target?.value ?? '') },
            policyFiles.map(file => h('option', { key: file, value: file }, file))),
          button(t.selectPolicy, () => { void selectPolicyFile() }, policyBusy || submitting),
        ) : null,
      ) : null,
      visible && editor ? h('div', { style: css.panel },
        h('div', { style: css.title }, editor.exists ? t.editTitle : t.createPolicy),
        h('div', { style: css.muted }, t.editHelp),
        h('div', { style: css.muted }, t.workspaceScope),
        h('div', { style: css.mono }, editor.affectedSessions.join(', ')),
        h('textarea', { style: css.editor, value: editor.content, readOnly: editorBusy || saving || submitting, spellCheck: false, 'aria-label': t.editTitle, rows: 14,
          onChange: (event: { target?: { value?: string } }) => {
            const content = event.target?.value ?? ''
            setEditor(current => current === null ? current : { ...current, content })
            setCandidate(null); setEditorError(null)
          } }),
        h('div', { style: css.actions },
          button(editorBusy ? t.previewingEditor : t.previewChanges, () => { void previewEditor() }, editorBusy || saving || submitting),
          candidate ? button(t.savePolicy, event => saveDraft(event), editorBusy || saving || submitting) : null,
          button(t.cancelEdit, () => { setEditor(null); setCandidate(null); setEditorError(null) }, editorBusy || saving || submitting),
        ),
        editorError ? h('div', { role: 'status', style: css.notice }, editorError) : null,
        candidate ? h('div', { style: css.panel },
          h('div', { style: css.title }, t.preview),
          h('pre', { style: css.pre, tabIndex: 0, 'aria-label': t.preview }, candidate.preview),
          h('div', { style: css.title }, t.changes),
          h('pre', { style: css.pre, tabIndex: 0, 'aria-label': t.diff }, editorDiff.map(line => line.sign + ' ' + line.text).join('\n')),
        ) : null,
      ) : null,
      visible && shownStatus?.state === 'trusted' && !activePreview && detailsError ? h('div', { style: css.notice, role: 'status' }, t.detailsError) : null,
      visible && shownStatus?.state === 'trusted' && !activePreview && details ? h('div', { style: css.panel },
        h('div', { style: css.title }, t.effective),
        readOnly ? null : h('div', { style: css.mono }, t.revision + String(details.trustRevision)),
        readOnly ? null : h('div', { style: css.mono }, t.trustScope + (details.scope === 'session' ? t.scopeSession : t.scopeWorkspace)),
        h('pre', { style: css.pre, tabIndex: 0, 'aria-label': t.effective }, details.preview),
      ) : null,
      visible && officer !== null && editor === null ? h('div', { style: css.panel, 'aria-label': t.officerTitle },
        h('div', { style: css.title }, t.officerTitle),
        h('div', { style: css.muted }, t.officerAdvisory),
        officer.delegatedTools.length > 0 ? h('div', { style: css.mono }, t.officerDelegated + officer.delegatedTools.join(', ')) : null,
        officer.configError ? h('div', { role: 'status', style: css.notice }, t.officerConfigError + officer.configError) : null,
        officer.entries.map(entry => h('div', { key: entry.id, style: css.panel, role: 'group', 'aria-label': entry.title + ' ' + officerStateLabel(entry) },
          h('div', { style: css.title }, entry.title),
          h('div', { style: css.muted }, officerStateLabel(entry)),
          h('div', { style: css.mono }, t.officerAdvisoryTag),
          entry.kind === 'ask' ? h('div', { style: css.muted }, t.officerAskStillNeedsApproval) : null,
          entry.ask !== undefined ? h('div', { style: css.panel },
            h('div', { style: css.mono }, t.officerAskBound + entry.ask.tool),
            h('div', { style: css.muted }, entry.ask.summary),
            h('div', { style: css.mono }, t.officerAskEffects + entry.ask.effects.join(', ')),
            h('div', { style: css.mono }, t.officerPolicyRevision + String(entry.ask.policyRevision) +
              (entry.ask.trustRevision === undefined ? '' : ' · ' + t.officerTrustRevision + String(entry.ask.trustRevision))),
            entry.ask.allowedPaths.length > 0 ? h('div', { style: css.mono }, t.officerAllowedPaths + entry.ask.allowedPaths.join(', ')) : null,
          ) : null,
          entry.settledBy !== undefined ? h('div', { style: css.mono }, t.officerSettledBy +
            (entry.settledBy === 'user' ? t.officerByUser : entry.settledBy === 'officer' ? t.officerByOfficer : t.officerBySystem)) : null,
          entry.kind === 'ask' && entry.approval !== undefined ? h('div', { style: css.mono },
            entry.approval === 'allowed' ? t.officerGuardAllowed : entry.approval === 'denied' ? t.officerGuardDenied
              : entry.approval === 'fallback' ? t.officerGuardFallback : entry.approval === 'expired' ? t.officerGuardExpired
                : entry.approval === 'cancelled' ? t.officerGuardCancelled : t.officerGuardApplyFailed) : null,
          entry.kind === 'ask' && entry.approval === 'allowed' ? h('div', { style: css.mono },
            entry.execution === 'executed' ? t.officerExecutionExecuted : entry.execution === 'failed' ? t.officerExecutionFailed : t.officerExecutionPending) : null,
          entry.state === 'running' ? h('div', { style: css.actions },
            button(t.officerApprove, () => { void officerAction('/dsh-session-guard/officer/takeover', entry.id, 'approve') }, officerBusy || editorBusy || saving || submitting),
            button(t.officerReject, () => { void officerAction('/dsh-session-guard/officer/takeover', entry.id, 'reject') }, officerBusy || editorBusy || saving || submitting),
            button(t.officerHandoff, () => { void officerAction('/dsh-session-guard/officer/takeover', entry.id, 'escalate') }, officerBusy || editorBusy || saving || submitting),
            button(t.officerCancelReview, () => { void officerAction('/dsh-session-guard/officer/cancel', entry.id) }, officerBusy || editorBusy || saving || submitting),
          ) : null,
          entry.state === 'done' && entry.decision ? h('div', { style: css.panel },
            h('div', { style: css.muted }, officerReason(entry)),
            entry.decision.evidence.length > 0 ? h('div', { style: css.mono }, t.officerEvidence + entry.decision.evidence.join(', ')) : null,
            entry.decision.uncertainties.length > 0 ? h('div', { style: css.mono }, t.officerUncertainties + entry.decision.uncertainties.join(', ')) : null,
          ) : null,
          entry.state === 'error' ? h('div', { style: css.notice }, officerReason(entry)) : null,
        )),
        visible && officerError ? h('div', { role: 'status', style: css.notice }, officerError) : null,
        officerForm ? h('div', { style: css.panel },
          h('input', { style: css.input, type: 'text', value: officerForm.title, 'aria-label': t.officerTitleLabel, spellCheck: false,
            onChange: (event: { target?: { value?: string } }) => setOfficerForm(current => current === null ? current : { ...current, title: event.target?.value ?? '' }) }),
          h('textarea', { style: css.textareaShort, rows: 3, value: officerForm.checkItems, 'aria-label': t.officerChecksLabel, spellCheck: false,
            onChange: (event: { target?: { value?: string } }) => setOfficerForm(current => current === null ? current : { ...current, checkItems: event.target?.value ?? '' }) }),
          h('textarea', { style: css.textareaShort, rows: 3, value: officerForm.allowedPaths, 'aria-label': t.officerPathsLabel, spellCheck: false,
            onChange: (event: { target?: { value?: string } }) => setOfficerForm(current => current === null ? current : { ...current, allowedPaths: event.target?.value ?? '' }) }),
          h('input', { style: css.input, type: 'text', value: officerForm.skills, 'aria-label': t.officerSkillsLabel, spellCheck: false,
            onChange: (event: { target?: { value?: string } }) => setOfficerForm(current => current === null ? current : { ...current, skills: event.target?.value ?? '' }) }),
          h('div', { style: css.actions },
            button(officerBusy ? t.officerReviewing : t.officerStart, () => { void startOfficerReview() }, officerBusy || editorBusy || saving || submitting || officerForm.title.trim().length === 0),
            button(t.officerCancelForm, () => { setOfficerForm(null); setOfficerError(null) }, officerBusy || editorBusy || saving || submitting),
          ),
        ) : null,
        officerForm === null && !officer.entries.some(entry => entry.state === 'running') ? h('div', { style: css.actions },
          button(t.askOfficer, () => setOfficerForm({ title: '', checkItems: '', allowedPaths: '', skills: '' }), officerBusy || editorBusy || saving || submitting),
        ) : null,
      ) : null,
      visible && activePreview ? h('div', { style: css.panel },
        activePreview.preview ? h('pre', { style: css.pre, tabIndex: 0, 'aria-label': t.preview }, activePreview.preview) : null,
        activePreview.digest ? h('div', { style: css.mono }, t.digest + activePreview.digest) : null,
        isReload && activePreview.previous ? h('div', { style: css.mono }, t.previous + activePreview.previous) : null,
        h('div', { style: css.muted }, t.scopeNote),
        h('div', { style: css.actions },
          button(isReload ? t.sessionReload : t.sessionEnable, event => submit(event, isReload ? 'reload' : 'enable', 'session'), submitting),
          button(isReload ? t.workspaceReload : t.workspaceEnable, event => submit(event, isReload ? 'reload' : 'enable', 'workspace'), submitting),
          button(t.cancel, event => submit(event, 'cancel'), submitting)),
      ) : null,
    )
  }
  return { inject: ['slots', 'sidebarRightTabs'], apply(ctx) {
    const name = 'conversation.input.dock'
    ctx.slots.inject(name, () => ctx.slots.register({ name, id: 'session-guard', order: 10 }, ({ sessionId }) => h(Panel, { sessionId, key: sessionId ?? '' })))
    const sidebarId = 'dsh-session-guard-permissions', kind = 'dsh-session-guard'
    const labels = () => String(document.documentElement.lang || navigator.language || '').trim().toLowerCase().startsWith('zh')
      ? { title: '会话权限控制', description: '权限、配置与 Officer 审查' }
      : { title: 'Session permission control', description: 'Permissions, configuration and Officer reviews' }
    ctx.effect(() => ctx.sidebarRightTabs.register({
      id: sidebarId, kind, title: () => labels().title,
      guide: [{ id: 'dsh-session-guard-guide', order: 40, title: () => labels().title, description: () => labels().description }],
    }))
    ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({ name: 'sidebar.right.pane.tab', key: sidebarId },
      ({ sessionId }) => h('div', { 'data-dsh-session-guard-sidebar': '' }, h(Panel, { sessionId, key: sessionId ?? '' }))))
    ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: sidebarId },
      () => h('span', null, labels().title)))
  } }
}
