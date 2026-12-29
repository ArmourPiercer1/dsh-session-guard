// One table decides which tool effects may be configured as ask. The policy
// config parser and the adapter's argument-to-effect mapping both consume it,
// so a future tool cannot be accepted as ask-capable on only one side.
import type { Action } from './types.ts'

export const ASK_EFFECTS: Readonly<Record<string, readonly Action[]>> = Object.freeze({
  read: ['read'], write: ['write'], edit: ['read', 'write'],
  grep: ['execute'], glob: ['execute'], bash: ['execute'],
  web_search: ['web'], web_fetch: ['web'],
})

export function askEffectsFor(tool: string): readonly Action[] | undefined { return ASK_EFFECTS[tool] }
export function supportsAsk(tool: string, effect: Action): boolean { return ASK_EFFECTS[tool]?.includes(effect) === true }
