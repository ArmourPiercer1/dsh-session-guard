import type { Agent, Host, WebName } from './services.ts'
import { present } from './identity.ts'

const READ = 'read'
type WebRoot = NonNullable<Host['web']>
export function hostWebOf(ctx: Host): WebRoot | undefined {
  try {
    const value: unknown = ctx.web
    if (!present(value)) return undefined
    const methods = value as Partial<WebRoot>
    if (typeof methods.search !== 'function' || typeof methods.fetch !== 'function' ||
      typeof methods.searchReady !== 'function' || typeof methods.fetchReady !== 'function') return undefined
    return value as unknown as WebRoot
  } catch { return undefined }
}

export function visibleMatches(
  ctx: Host, installed: ReadonlyMap<string, object>, native: { value: unknown } | undefined,
  agent: Agent, readVisible: boolean, webNames: readonly WebName[], commands: readonly string[],
  creating = false, collaboration?: ReadonlyMap<string, object>, rawSource?: { get(name: string, viewer?: object): unknown; getAll(viewer?: object): readonly { name?: unknown }[] },
  external?: readonly Readonly<{ name: string; mode: 'allow' | 'ask' | 'deny'; definition?: object }>[],
  skill?: object,
): boolean {
  if (native === undefined) return false
  const catalog = rawSource ?? ctx.tools
  const visible = catalog.getAll(agent)
  const names = visible.map(tool => tool.name)
  if (names.some(name => typeof name !== 'string')) return false
  const actual = names as string[]
  const expected = new Set<string>([...webNames, ...commands])
  for (const [name, definition] of collaboration ?? []) {
    if (catalog.get(name, agent) !== definition) return false
    expected.add(name)
  }
  for (const name of commands) {
    if (!installed.has(name) || catalog.get(name, agent) !== installed.get(name)) return false
  }
  // External definitions are deliberately outside the lease manifest: a tool
  // appearing, disappearing or changing definition must deny that tool through
  // the guard, not suspend the enforced native tools. The allow-list still
  // controls which external names can be inherited; own tools are a separate
  // Guard boundary.
  const externalNames = new Set((external ?? []).map(entry => entry.name))
  const nativeActual = actual.filter(name => !externalNames.has(name))
  if (skill !== undefined) {
    if (catalog.get('skill', agent) !== skill) return false
    expected.add('skill')
  }
  if (readVisible) expected.add(READ)
  if (!creating && nativeActual.length !== expected.size) return false
  if (new Set(actual).size !== actual.length || actual.includes(READ) !== readVisible) return false
  if (!nativeActual.every(name => expected.has(name))) return false
  if (readVisible) return catalog.get(READ, agent) === native.value
  return catalog.get(READ, agent) !== native.value
}
