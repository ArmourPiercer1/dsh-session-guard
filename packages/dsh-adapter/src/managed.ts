// Managed Team session support. The only collaboration input is a fixed,
// versioned set of definitions. The root registry filters by definition object
// identity, so a same-name registration from any other source is not visible.
import type { Agent } from './services.ts'

export type ManagedToolSource = Readonly<{
  get(name: string, viewer?: object): unknown
  getAll(viewer?: object): readonly { name?: unknown }[]
}>

export const MANAGED_PRESET_ID = 'dsh-guard-managed-v040'
export const MANAGED_PRESET_NAME = '受管团队会话'
export const COLLABORATION_PROTOCOL = 'dsh-agent-team/guard-collaboration'
export const COLLABORATION_VERSION = 1

export type ManagedPublication = Readonly<{
  collaboration: ReadonlyMap<string, object>
  resources: ReadonlySet<string>
}>

export type ManagedResolver = Readonly<{
  active(sessionId: string): boolean
  collaboration(sessionId: string): ReadonlyMap<string, object> | undefined
  resources(sessionId: string): readonly string[] | undefined
}>

export type ManagedResolverHost = ManagedResolver & Readonly<{
  attach(resolver: ManagedResolver): void
  attachSource(sessionId: string, source: ManagedToolSource | undefined): void
  attachSharedSource(source: ManagedToolSource | undefined): void
  rawSharedSource(): ManagedToolSource | undefined
  rawSource(sessionId: string): ManagedToolSource | undefined
}>

/**
 * A resolver holder read by the preset-scoped root. Before the service is
 * created it resolves nothing, which is the required default-closed state.
 */
export function createManagedResolverHost(): ManagedResolverHost {
  let resolver: ManagedResolver | undefined
  const sources = new Map<string, ManagedToolSource>()
  let shared: ManagedToolSource | undefined
  return Object.freeze({
    attach(next: ManagedResolver) {
      if (resolver !== undefined) throw new Error('managed resolver already attached')
      resolver = next
    },
    attachSource(sessionId: string, source: ManagedToolSource | undefined) {
      if (source === undefined) sources.delete(sessionId)
      else sources.set(sessionId, source)
    },
    attachSharedSource(source: ManagedToolSource | undefined) { shared = source },
    rawSharedSource: () => shared,
    rawSource: (sessionId: string) => sources.get(sessionId) ?? shared,
    active: (sessionId: string) => {
      try { return resolver?.active(sessionId) === true } catch { return false }
    },
    collaboration: (sessionId: string) => {
      try { return resolver?.collaboration(sessionId) } catch { return undefined }
    },
    resources: (sessionId: string) => {
      try { return resolver?.resources(sessionId) } catch { return undefined }
    },
  })
}

export type ManagedToolCatalog = Readonly<{
  get(name: string, viewer?: object): unknown
  getAll(viewer?: object): readonly { name?: unknown }[]
}>

export type ManagedReaderPolicy = Readonly<{
  active(agent: Agent): boolean
  collaboration(agent: Agent): ReadonlyMap<string, object>
  rawSource(agent: Agent): ManagedToolCatalog | undefined
}>

const EMPTY = Object.freeze(new Map<string, object>())

export function managedReaderPolicy(host: ManagedResolverHost): ManagedReaderPolicy {
  return Object.freeze({
    active: (agent: Agent) => host.active(agent.session.id),
    collaboration: (agent: Agent) => host.collaboration(agent.session.id) ?? EMPTY,
    rawSource: (agent: Agent) => host.rawSource(agent.session.id),
  })
}


/**
 * A root registry owned by the managed preset. It reads the registrations the
 * scope sees, but publishes only definitions whose object identity is in the
 * currently registered collaboration set or the native resource map, and only
 * while the binding and (for resources) the resource lease publish them.
 */
export function createManagedRoot(
  resolver: ManagedResolverHost,
  nativeDefinitions: () => ReadonlyMap<string, object>,
  sessionId?: string,
): object {
  let source: ManagedToolSource | undefined
  const fail = (): never => { throw new Error('managed root does not accept direct registration') }
  const published = (viewer: object | undefined): ReadonlyMap<string, object> => {
    if (viewer === undefined) return EMPTY
    const sessionId = (viewer as Agent).session?.id
    if (typeof sessionId !== 'string' || !sessionId || !resolver.active(sessionId)) return EMPTY
    if (source === undefined) return EMPTY
    let entries: readonly { name?: unknown }[]
    try { entries = source.getAll(viewer) } catch { return EMPTY }
    const byName = new Map<string, object | undefined>()
    for (const entry of entries) {
      const name = entry.name
      if (typeof name !== 'string' || !name) continue
      if (byName.has(name)) byName.set(name, undefined)
      else byName.set(name, entry as object)
    }
    const collaboration = resolver.collaboration(sessionId)
    const resources = resolver.resources(sessionId)
    const resourceNames = new Set(resources ?? [])
    const native = nativeDefinitions()
    const result = new Map<string, object>()
    for (const [name, definition] of byName) {
      if (definition === undefined) continue
      if (collaboration?.get(name) === definition) result.set(name, definition)
      else if (resourceNames.has(name) && native.get(name) === definition) result.set(name, definition)
    }
    return result
  }
  return Object.freeze({
    register: fail,
    include(value: ManagedToolSource) {
      if (source !== undefined) throw new Error('managed root accepts exactly one registration source')
      source = value
      if (sessionId === undefined) resolver.attachSharedSource(value)
      else resolver.attachSource(sessionId, value)
      return () => {
        if (source !== value) return
        source = undefined
        // A root is replaced by identity, never by reviving an older source.
        if (sessionId === undefined) {
          if (resolver.rawSharedSource() === value) resolver.attachSharedSource(undefined)
        } else if (resolver.rawSource(sessionId) === value) resolver.attachSource(sessionId, undefined)
      }
    },
    get: (name: string, viewer?: object) => published(viewer).get(name),
    getAll: (viewer?: object) => [...published(viewer).values()],
  })
}
