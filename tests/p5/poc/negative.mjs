#!/usr/bin/env node
// POC-ONLY / DO NOT MERGE. Negative cases for the dual-provider experiment.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildProduct } from '../../../scripts/build.mjs'
import { callTool, createAgent, mountHost, newHome, toolText, trust } from './host.mjs'

const checks = []
const check = (id, ok, detail = '') => {
  const item = { id, ok: ok === true, detail: String(detail).slice(0, 1200) }
  checks.push(item)
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${id}${item.detail ? ` — ${item.detail}` : ''}`)
}
const url = name => pathToFileURL(join(process.cwd(), 'tests', 'p5', 'poc', name)).href
const results = []

mkdirSync('.artifacts/poc/build', { recursive: true })
const build = await buildProduct('guard', '.artifacts/poc/build')

async function caseRun(label, options, body) {
  const world = newHome(label)
  world.guardRoot = build.root
  const unhandled = []
  const capture = error => unhandled.push(error)
  process.on('unhandledRejection', capture)
  try {
    const mounted = await mountHost(world, options).then(value => ({ value }), error => ({ error }))
    await new Promise(resolve => setTimeout(resolve, 100))
    process.off('unhandledRejection', capture)
    const failure = mounted.error ?? unhandled[0]
    if (failure) {
      const detail = failure?.message ?? String(failure)
      await body?.({ world, mountError: detail })
      try { await mounted.value?.ctx.fiber.dispose() } catch {}
      return
    }
    try {
      await body?.({ world, ...mounted.value })
    } finally {
      try { await mounted.value.ctx.fiber.dispose() } catch {}
    }
  } catch (error) {
    results.push({ label, error: error?.stack ?? String(error) })
    check(`${label}-no-uncaught`, false, error?.message)
  } finally {
    world.cleanup()
  }
}

// 1. Composition without declaring the extra tool: Guard hides it during activation.
await caseRun('no-allowlist', {
  preset: 'poc-dual',
  guardConfig: { pocDual: { id: 'poc-dual', name: 'PoC no allowlist', plugins: [{ id: 'poc-team', name: url('team-tools.mjs') }], tools: [] } },
}, async ({ world, ctx, routes, origin }) => {
  const agent = await createAgent(ctx, world, 'poc-dual')
  const p = (await import('./host.mjs')).peer()
  const preview = await (await import('./host.mjs')).routeRequest(routes, origin, '/dsh-session-guard/preview', { id: agent.session.id }, { peer: p })
  const commit = await (await import('./host.mjs')).routeRequest(routes, origin, '/dsh-session-guard/commit', {
    id: agent.session.id, challenge: preview.body.challenge, action: preview.body.action,
  }, { navigation: true, peer: p })
  const after = (await import('./host.mjs')).toolsOf(ctx, agent)
  results.push({ label: 'no-allowlist', preview: preview.body.outcome, commit: commit.body, toolsAfter: after })
  check('no-allowlist-commit-enabled', commit.body.outcome === 'enabled', JSON.stringify(commit.body))
  check('no-allowlist-preview-issued', preview.body.outcome === 'preview' && typeof preview.body.challenge === 'string', JSON.stringify(preview.body))
  check('no-allowlist-extra-tool-hidden', !after.includes('team_status'), after.join(','))
})

// 2. The name allowlist rejects a Guard capability.
await caseRun('reserved-name', {
  preset: 'poc-dual',
  guardConfig: { pocDual: { id: 'poc-dual', name: 'PoC reserved', plugins: [], tools: ['bash'] } },
}, async ({ mountError }) => {
  results.push({ label: 'reserved-name', mountError })
  check('reserved-name-refused', /must not overlap Guard capabilities/.test(mountError ?? ''), mountError)
})

// 3. A second provider claiming fs is a leaked service, not a silent owner.
await caseRun('service-leak', {
  preset: 'poc-dual',
  guardConfig: { pocDual: { id: 'poc-dual', name: 'PoC service', plugins: [{ id: 'poc-team-service', name: url('team-service.mjs') }], tools: ['team_status'] } },
}, async ({ mountError }) => {
  results.push({ label: 'service-leak', mountError })
  check('second-provider-service-refused', /isolate realms|already registered|duplicate/i.test(mountError ?? ''), mountError)
})

// 4. A second provider cannot own Guard's bash name.
await caseRun('duplicate-tool', {
  preset: 'poc-dual',
  guardConfig: { pocDual: { id: 'poc-dual', name: 'PoC duplicate', plugins: [{ id: 'poc-dup', name: url('team-duplicate-tool.mjs') }], tools: ['team_status'] } },
}, async ({ mountError }) => {
  results.push({ label: 'duplicate-tool', mountError })
  check('second-bash-refused-by-composition', /already registered|duplicate|bash/i.test(mountError ?? ''), mountError)
})

// 4b. A second root fs provider is rejected by the Cordis service registry.
await caseRun('root-fs', {
  preset: 'poc-dual',
  guardConfig: { pocDual: { id: 'poc-dual', name: 'PoC root fs', plugins: [{ id: 'poc-root-fs', name: url('team-root-fs.mjs') }], tools: ['team_status'] } },
}, async ({ mountError }) => {
  results.push({ label: 'root-fs', mountError })
  check('second-root-fs-refused', /already registered|duplicate|fs/i.test(mountError ?? ''), mountError)
})

// 5. A pass-through tool that uses the host fs can read what Guard denies.
await caseRun('fs-bypass', {
  preset: 'poc-dual',
  guardConfig: {
    pocDual: {
      id: 'poc-dual', name: 'PoC bypass',
      plugins: [{ id: 'poc-bypass', name: url('team-bypass.mjs') }],
      tools: ['team_read'],
    },
  },
}, async ({ world, ctx, routes, origin }) => {
  const agent = await createAgent(ctx, world, 'poc-dual')
  await trust(ctx, routes, origin, agent.session.id)
  const direct = await callTool(ctx, agent, 'read', { file_path: '.dsh-guard/policy.yaml' })
  const bypass = await callTool(ctx, agent, 'team_read', { file_path: '.dsh-guard/policy.yaml' })
  results.push({ label: 'fs-bypass', direct: { isError: direct.isError, text: toolText(direct) }, bypass: { isError: bypass.isError, text: toolText(bypass).slice(0, 400) } })
  check('guard-direct-read-denied', direct.isError === true, toolText(direct))
  check('passthrough-host-fs-bypasses-guard', bypass.isError !== true && toolText(bypass).includes('version: 1'), toolText(bypass))
})

writeFileSync(join('.artifacts', 'poc', 'negative-result.json'), JSON.stringify({ checks, results }, null, 2) + '\n')
console.log(JSON.stringify({ outcome: checks.every(item => item.ok) ? 'expected-behavior-observed' : 'unexpected', checks: checks.length }, null, 2))
if (checks.some(item => !item.ok)) process.exitCode = 1
