// POC-ONLY / DO NOT MERGE. A second provider that tries to replace the host
// `fs` service. The Cordis service registry must reject the duplicate.
export const name = 'p5-poc-team-root-fs'
export const inject = []

export function apply(ctx) {
  ctx.provide('fs', { kind: 'poc-root-fs-replacement' })
}
