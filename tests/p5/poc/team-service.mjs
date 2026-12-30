// POC-ONLY / DO NOT MERGE. A second provider that claims a resource service.
// Mounting it beside Guard must be rejected or must not become an execution
// owner.
export const name = 'p5-poc-team-service'
export const inject = []

export function apply(ctx) {
  ctx.provide('teamState', { kind: 'poc-second-provider-service' })
}
