// Convert one controlled tool call into the exact Guard effects and a
// human-readable, control-character-safe summary. This is the only place that
// maps tool argument names to policy effects; its support is checked against
// the shared ASK_EFFECTS table.
import { askEffectsFor, type Effect } from '@dsh-session-guard/policy'

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

export function sanitizeApprovalText(value: unknown, limit = 1600): string {
  const text = String(value)
    .replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '?')
    .replace(/\p{Cf}/gu, char => `[U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}]`)
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
  return text.length <= limit ? text : `${text.slice(0, limit)}… [truncated; ${text.length} chars total]`
}

export function approvalEffectsFor(name: string, args: unknown): readonly Effect[] | undefined {
  const supported = askEffectsFor(name)
  if (supported === undefined) return undefined
  const value = object(args)
  const target = typeof value?.file_path === 'string' ? value.file_path : undefined
  if (name === 'read') return supported.includes('read') && target !== undefined ? [{ effect: 'read', target }] : undefined
  if (name === 'write') return supported.includes('write') && target !== undefined ? [{ effect: 'write', target }] : undefined
  if (name === 'edit') {
    if (!supported.includes('read') || !supported.includes('write') || target === undefined) return undefined
    return [{ effect: 'read', target }, { effect: 'write', target }]
  }
  if (name === 'bash' || name === 'grep' || name === 'glob') return supported.includes('execute') ? [{ effect: 'execute' }] : undefined
  if (name === 'web_search' || name === 'web_fetch') return supported.includes('web') ? [{ effect: 'web' }] : undefined
  return undefined
}

export function approvalSummaryFor(name: string, args: unknown): string {
  const value = object(args)
  const detail = (label: string, item: unknown): string | undefined => item === undefined ? undefined : `${label}: ${sanitizeApprovalText(item)}`
  if (name === 'bash') return detail('command', value?.command) ?? 'arguments unavailable'
  if (name === 'read' || name === 'write' || name === 'edit') return detail('file_path', value?.file_path) ?? 'arguments unavailable'
  if (name === 'grep' || name === 'glob') {
    const parts = [detail('pattern', value?.pattern), detail('path', value?.path)].filter((part): part is string => part !== undefined)
    return parts.length > 0 ? parts.join(' | ') : 'arguments unavailable'
  }
  if (name === 'web_fetch') return detail('url', value?.url) ?? 'arguments unavailable'
  if (name === 'web_search') {
    const queries = value?.queries
    if (Array.isArray(queries)) return `queries: ${sanitizeApprovalText(JSON.stringify(queries))}`
    return detail('queries', queries) ?? 'arguments unavailable'
  }
  if (value === undefined) return 'arguments unavailable'
  return sanitizeApprovalText(JSON.stringify(value))
}
