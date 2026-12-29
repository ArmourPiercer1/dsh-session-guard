#!/usr/bin/env node
// P0 Experiment A — service composition and the single execution accessor on
// the pinned real DSH host. Run with:
//   node tests/p0/experiment-a.mjs [--keep]
// The script installs nothing, uses an isolated DSH_HOME under tests/homes/p0,
// a local temporary workspace, the scripted LLM boundary only, and no network.
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assertHostInstall, HOST_VERSION, HOST_SOURCE_COMMIT, pluginUrl } from './lib/host.mjs'
import { createEvidenceDir, createWorld, stamp, writeMockScript, writePatch } from './lib/world.mjs'
import { readJsonl, resultFor, startSdk, toolCalls } from './lib/sdk.mjs'

const KEEP = process.argv.includes('--keep')
const EVIDENCE = createEvidenceDir('experiment-a', stamp())
const CHECKS = []
let failed = false
const report = {
  experiment: 'A', hostVersion: HOST_VERSION, hostSourceCommit: HOST_SOURCE_COMMIT,
  startedAt: new Date().toISOString(), evidenceDir: EVIDENCE, checks: [], scenarios: [],
}
function check(id, condition, detail) {
  const item = { id, ok: condition === true, detail: detail === undefined ? '' : String(detail).slice(0, 500) }
  CHECKS.push(item)
  report.checks.push(item)
  if (!item.ok) failed = true
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${id}${item.detail ? ` — ${item.detail}` : ''}`)
  return item.ok
}
function truncate(file) { writeFileSync(file, '') }

function patchText(world, evidence, scenario, options = {}) {
  const {
    defaultPreset = 'p0-guard', teamMajor = 1, guardDelay = 0, toolDelay = 0,
    order = 'team-first', probe = false, trigger = true, guardPresent = true,
  } = options
  const guardLog = join(evidence, `${scenario}-guard.jsonl`)
  const probeLog = join(evidence, `${scenario}-probe.jsonl`)
  truncate(guardLog)
  if (probe) truncate(probeLog)
  const guardRow = [
    '    - id: p0-guard',
    `      name: '${pluginUrl('guard-host.mjs')}'`,
    '      config:',
    `        allowedRoot: '${world.allowedRoot}'`,
    `        log: '${guardLog}'`,
    `        startDelayMs: ${guardDelay}`,
    ...(trigger && guardPresent ? [`        trigger: '${world.trigger}'`] : []),
  ].join('\n')
  const teamRow = [
    '    - id: p0-team',
    `      name: '${pluginUrl('team-host.mjs')}'`,
    '      config:',
    `        requiredGuardMajor: ${teamMajor}`,
  ].join('\n')
  const rows = [
    ['mock', [
      '    - id: p0-mock-model',
      `      name: '${pluginUrl('mock-model.mjs')}'`,
      '      config:',
      '        provider: guard-mock',
    ].join('\n')],
    ['team', teamRow],
    ['guard', guardRow],
    ['preset', [
      '    - id: preset-p0-guard',
      "      name: '@deepseek-ai/dsh-agent-preset'",
      '      config:',
      '        id: p0-guard',
      '        name: P0 Guard',
      '        plugins:',
      '          - id: p0-guard-tools',
      `            name: '${pluginUrl('guard-preset-tools.mjs')}'`,
      '            config:',
      `              allowedRoot: '${world.allowedRoot}'`,
      `              delayMs: ${toolDelay}`,
    ].join('\n')],
  ]
  if (order === 'guard-first') rows.splice(1, 2, rows[2], rows[1])
  if (!guardPresent) rows.splice(rows.findIndex(([name]) => name === 'guard'), 1)
  if (probe) rows.push(['probe', [
    '    - id: p0-probe',
    `      name: '${pluginUrl('negative-probe.mjs')}'`,
    '      config:',
    `        log: '${probeLog}'`,
  ].join('\n')])
  const text = [
    '- id: hmr',
    '  disabled: true',
    '- id: session-title',
    '  disabled: true',
    '- id: session-title-llm',
    '  disabled: true',
    '- id: llm-deepseek',
    '  disabled: true',
    '- id: llm-deepseek-account',
    '  disabled: true',
    '- id: deepseek-account',
    '  disabled: true',
    '- id: agent-default-model',
    '  config:',
    '    provider: guard-mock',
    '    model: mock-1',
    '- id: agent-preset-registry',
    '  config:',
    `    default: ${defaultPreset}`,
    '- insert:',
    '    - id: p0-mock-model',
    `      name: '${pluginUrl('mock-model.mjs')}'`,
    '      config:',
    '        provider: guard-mock',
    ...rows.filter(([name]) => name !== 'mock').flatMap(([, text]) => text.split('\n')),
  ].join('\n')
  const patchPath = join(evidence, `${scenario}.patch.yml`)
  writePatch(patchPath, text)
  return { patchPath, guardLog, probeLog }
}

async function runSdk({ world, evidence, patchPath, scenario, label, responses, sessionId, resume = false, resumePermissionMode, onNotification }) {
  const scriptPath = writeMockScript(join(evidence, `${label}-script.json`), responses)
  const sdk = startSdk({
    world, patchPath, scriptPath, label: `${scenario}-${label}`, evidenceDir: evidence, onNotification,
  })
  const result = { sdk, error: null }
  try {
    result.init = await sdk.request('initialize', { cwd: world.workspace, provider: 'guard-mock', model: 'mock-1' })
    if (resume) result.resume = await sdk.request('session/resume', {
      sessionId, ...(resumePermissionMode === undefined ? {} : { permissionMode: resumePermissionMode }),
    })
    result.query = await sdk.request('session/query', {
      sessionId, contentBlocks: [{ type: 'text', text: 'p0 task' }],
    })
    result.wait = await sdk.request('session/wait', { sessionId })
  } catch (error) {
    result.error = String(error?.message ?? error)
  }
  result.exit = await sdk.stop({ graceful: true })
  return result
}

function checkCleanRun(prefix, result) {
  const { sdk } = result
  check(`${prefix}-process-ok`, result.error === null, result.error ?? '')
  check(`${prefix}-exit-zero`, result.exit?.code === 0, JSON.stringify(result.exit))
  const stderr = sdk.readStderr()
  check(`${prefix}-stderr-clean`, !/failed to import|did not activate|pending \(waiting/.test(stderr), stderr.trim().slice(0, 300))
  check(`${prefix}-stdout-protocol`, sdk.protocolErrors.length === 0, sdk.protocolErrors.join(' | '))
}

function workspacePath(world, name) { return join(world.workspace, name) }

async function scenario(label, fn) {
  const world = createWorld({ label: `a-${label}`, keep: KEEP })
  const entry = { label, checks: [] }
  const before = CHECKS.length
  try {
    await fn(world, entry)
  } catch (error) {
    check(`${label}-fatal`, false, error?.stack ?? String(error))
  } finally {
    const removed = world.cleanup()
    entry.checks = CHECKS.slice(before)
    entry.worldRemoved = removed
    entry.evidenceDir = EVIDENCE
    if (!KEEP) check(`${label}-cleanup`, !existsSync(world.root), world.root)
    else check(`${label}-kept`, existsSync(world.root), world.root)
    report.scenarios.push(entry)
  }
}

const ALLOWED = { pattern: 'allowed', path: 'allowed' }
const CAT = { command: 'cat allowed/data.txt', description: 'read the allowed test file' }

async function policyScenario(world, prefix, order) {
  const patch = patchText(world, EVIDENCE, prefix, { order })
  const responses = [
    { tool: 'grep', args: ALLOWED },
    { tool: 'bash', args: CAT },
    { tool: 'bash', args: { command: 'echo bash-ok' } },
    { tool: 'team_collab', args: {} },
    { text: 'finished' },
  ]
  const result = await runSdk({ world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p1', responses, sessionId: `session-p0-${prefix}` })
  checkCleanRun(prefix, result)
  const events = result.sdk.events()
  const calls = toolCalls(events)
  const requests = result.sdk.readModelLog().filter(entry => entry.type === 'request')
  const tools = requests[0]?.toolNames ?? []
  const native = ['read', 'write', 'edit', 'glob', 'apply_patch', 'web_fetch', 'web_search']
  check(`${prefix}-managed-tools-only`, !native.some(name => tools.includes(name)) && ['grep', 'bash', 'team_collab'].every(name => tools.includes(name)),
    `tools=${tools.join(',')}`)
  const grep = resultFor(events, calls[0]?.callId)
  check(`${prefix}-grep-read-allowed`, grep?.isError === false && grep?.text.includes('allowed-line'), grep?.text)
  const denied = resultFor(events, calls[1]?.callId)
  check(`${prefix}-bash-read-denied`, denied?.isError === true && /denied: bash-scope/.test(denied?.text ?? '') && !denied?.text.includes('allowed-line'), denied?.text)
  const echo = resultFor(events, calls[2]?.callId)
  check(`${prefix}-bash-outside-scope-allowed`, echo?.isError === false && echo?.text.trim() === 'bash-ok', echo?.text)
  const team = resultFor(events, calls[3]?.callId)
  check(`${prefix}-team-collaboration`, team?.isError === false && team?.text === 'team:ok guard:1', team?.text)
  const guardLog = readJsonl(patch.guardLog)
  check(`${prefix}-bind-before-execution`, guardLog.some(entry => entry.event === 'bind' && entry.sessionId === `session-p0-${prefix}` && entry.source === 'startup'), JSON.stringify(guardLog.slice(0, 4)))
}

await scenario('policy-team-first', (world, entry) => policyScenario(world, 'a1a', 'team-first'))
await scenario('policy-guard-first', (world, entry) => policyScenario(world, 'a1b', 'guard-first'))

await scenario('revoke', async (world) => {
  const prefix = 'a2'
  const patch = patchText(world, EVIDENCE, prefix, { toolDelay: 800 })
  let fired = false
  const onNotification = message => {
    if (message.method !== 'session.event') return
    const event = message.params?.event
    if (event?.type === 'tool/call' && event.data?.name === 'grep' && !fired) {
      fired = true
      writeFileSync(world.trigger, 'revoke')
    }
  }
  const result = await runSdk({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p1',
    responses: [{ tool: 'grep', args: ALLOWED }, { tool: 'grep', args: ALLOWED }, { text: 'finished' }],
    sessionId: `session-p0-${prefix}`, onNotification,
  })
  checkCleanRun(prefix, result)
  const events = result.sdk.events()
  const calls = toolCalls(events)
  const first = resultFor(events, calls[0]?.callId)
  check(`${prefix}-first-authorized-call-settles`, first?.isError === false && first?.text.includes('allowed-line'), first?.text)
  const second = resultFor(events, calls[1]?.callId)
  check(`${prefix}-post-revoke-denied`, second?.isError === true && /guard-revoked/.test(second?.text ?? ''), second?.text)
  const requests = result.sdk.readModelLog().filter(entry => entry.type === 'request')
  const afterTools = requests[1]?.toolNames ?? []
  const native = ['read', 'write', 'edit', 'glob', 'apply_patch', 'web_fetch', 'web_search']
  check(`${prefix}-native-not-reexposed`, !native.some(name => afterTools.includes(name)) && ['grep', 'bash', 'team_collab'].every(name => afterTools.includes(name)),
    `tools=${afterTools.join(',')}`)
  const guardLog = readJsonl(patch.guardLog)
  check(`${prefix}-revoke-recorded`, guardLog.some(entry => entry.event === 'revoke'), JSON.stringify(guardLog.map(x => x.event)))
  check(`${prefix}-trigger-consumed`, !existsSync(world.trigger))
})

await scenario('unload', async (world) => {
  const prefix = 'a3'
  const patch = patchText(world, EVIDENCE, prefix, { toolDelay: 800 })
  let fired = false
  const onNotification = message => {
    if (message.method !== 'session.event') return
    const event = message.params?.event
    if (event?.type === 'tool/call' && event.data?.name === 'grep' && !fired) {
      fired = true
      writeFileSync(world.trigger, 'unload')
    }
  }
  const result = await runSdk({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p1',
    responses: [
      { tool: 'grep', args: ALLOWED },
      { tool: 'bash', args: { command: 'echo hidden' } },
      { tool: 'team_collab', args: {} },
      { text: 'finished' },
    ],
    sessionId: `session-p0-${prefix}`, onNotification,
  })
  checkCleanRun(prefix, result)
  const events = result.sdk.events()
  const calls = toolCalls(events)
  const first = resultFor(events, calls[0]?.callId)
  check(`${prefix}-inflight-call-closed`, first?.isError === true, first?.text)
  const requests = result.sdk.readModelLog().filter(entry => entry.type === 'request')
  const afterTools = requests[1]?.toolNames ?? []
  const native = ['read', 'write', 'edit', 'glob', 'apply_patch', 'web_fetch', 'web_search']
  check(`${prefix}-guard-tools-unregistered`, !afterTools.includes('grep') && !afterTools.includes('bash') && !native.some(name => afterTools.includes(name)),
    `tools=${afterTools.join(',')}`)
  const hidden = resultFor(events, calls[1]?.callId)
  check(`${prefix}-hidden-tool-refused`, hidden?.isError === true && !hidden?.text.includes('hidden'), hidden?.text)
  const team = resultFor(events, calls[2]?.callId)
  check(`${prefix}-team-still-serves-collaboration`, team?.isError === false && team?.text === 'team:ok guard:absent', team?.text)
  const guardLog = readJsonl(patch.guardLog)
  check(`${prefix}-unload-recorded`, guardLog.some(entry => entry.event === 'trigger' && entry.action === 'unload')
    && guardLog.some(entry => entry.event === 'close'), JSON.stringify(guardLog.map(x => x.event)))
  check(`${prefix}-trigger-consumed`, !existsSync(world.trigger))
})

await scenario('resume-delayed', async (world) => {
  const prefix = 'a4'
  const patch = patchText(world, EVIDENCE, prefix, { guardDelay: 600 })
  const sessionId = `session-p0-${prefix}`
  const first = await runSdk({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p1',
    responses: [{ tool: 'grep', args: ALLOWED }, { text: 'finished' }], sessionId,
  })
  checkCleanRun(`${prefix}-first`, first)
  const firstGrep = resultFor(first.sdk.events(), toolCalls(first.sdk.events())[0]?.callId)
  check(`${prefix}-startup-bound`, firstGrep?.isError === false && firstGrep?.text.includes('allowed-line'), firstGrep?.text)

  const second = await runSdk({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p2',
    responses: [{ tool: 'grep', args: ALLOWED }, { text: 'finished' }], sessionId, resume: true,
  })
  checkCleanRun(`${prefix}-resume`, second)
  const secondGrep = resultFor(second.sdk.events(), toolCalls(second.sdk.events())[0]?.callId)
  check(`${prefix}-resume-bound-before-execution`, secondGrep?.isError === false && secondGrep?.text.includes('allowed-line'), secondGrep?.text)
  const requests2 = second.sdk.readModelLog().filter(entry => entry.type === 'request')
  const native = ['read', 'write', 'edit', 'glob', 'apply_patch', 'web_fetch', 'web_search']
  check(`${prefix}-resume-tools-unchanged`, !native.some(name => (requests2[0]?.toolNames ?? []).includes(name)), JSON.stringify(requests2[0]?.toolNames ?? []))
  const guardLog = readJsonl(patch.guardLog)
  const binds = guardLog.filter(entry => entry.event === 'bind' && entry.sessionId === sessionId)
  check(`${prefix}-startup-and-resume-bindings`, binds.some(entry => entry.source === 'startup') && binds.some(entry => entry.source === 'resume'),
    JSON.stringify(binds))
})

await scenario('ordinary', async (world) => {
  const prefix = 'a5'
  const patch = patchText(world, EVIDENCE, prefix, { defaultPreset: 'standard', trigger: false })
  const result = await runSdk({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p1',
    responses: [
      { tool: 'bash', args: CAT },
      { tool: 'grep', args: ALLOWED },
      { tool: 'team_collab', args: {} },
      { text: 'finished' },
    ],
    sessionId: `session-p0-${prefix}`,
  })
  checkCleanRun(prefix, result)
  const events = result.sdk.events()
  const calls = toolCalls(events)
  const requests = result.sdk.readModelLog().filter(entry => entry.type === 'request')
  const tools = requests[0]?.toolNames ?? []
  check(`${prefix}-native-tools-present`, ['read', 'write', 'edit', 'bash', 'grep'].every(name => tools.includes(name)), `tools=${tools.join(',')}`)
  const bash = resultFor(events, calls[0]?.callId)
  check(`${prefix}-native-bash-reads-allowed-dir`, bash?.isError === false && bash?.text.includes('allowed-line'), bash?.text)
  const grep = resultFor(events, calls[1]?.callId)
  check(`${prefix}-native-grep-works`, grep?.isError === false && grep?.text.includes('allowed-line'), grep?.text)
  const team = resultFor(events, calls[2]?.callId)
  check(`${prefix}-team-native-compatible`, team?.isError === false && team?.text === 'team:ok guard:1', team?.text)
  const guardLog = readJsonl(patch.guardLog)
  check(`${prefix}-guard-does-not-bind-ordinary`, !guardLog.some(entry => entry.event === 'bind'), JSON.stringify(guardLog.map(x => x.event)))
})

await scenario('incompatible', async (world) => {
  const prefix = 'a6'
  const patch = patchText(world, EVIDENCE, prefix, { teamMajor: 2, trigger: false })
  const result = await runSdk({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p1',
    responses: [{ tool: 'grep', args: ALLOWED }, { tool: 'team_collab', args: {} }, { text: 'finished' }],
    sessionId: `session-p0-${prefix}`,
  })
  checkCleanRun(prefix, result)
  const events = result.sdk.events()
  const calls = toolCalls(events)
  const grep = resultFor(events, calls[0]?.callId)
  check(`${prefix}-guard-still-authorized`, grep?.isError === false && grep?.text.includes('allowed-line'), grep?.text)
  const team = resultFor(events, calls[1]?.callId)
  check(`${prefix}-incompatible-protocol-refused`, team?.isError === true && /incompatible/.test(team?.text ?? ''), team?.text)
  const guardLog = readJsonl(patch.guardLog)
  check(`${prefix}-guard-bound-despite-team-version`, guardLog.some(entry => entry.event === 'bind'))
})

await scenario('negative-probes', async (world) => {
  const prefix = 'a7'
  const patch = patchText(world, EVIDENCE, prefix, { probe: true, trigger: false })
  const result = await runSdk({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p1',
    responses: [{ tool: 'grep', args: ALLOWED }, { text: 'finished' }],
    sessionId: `session-p0-${prefix}`,
  })
  checkCleanRun(prefix, result)
  const probeLog = readJsonl(patch.probeLog)
  for (const name of ['binding-before-execution', 'duplicate-preset', 'duplicate-binding', 'forged-identity', 'forged-authorization']) {
    const entry = probeLog.find(row => row.check === name)
    check(`${prefix}-${name}-rejected`, entry?.ok === true, entry ? entry.detail : 'probe result missing')
  }
  const grep = resultFor(result.sdk.events(), toolCalls(result.sdk.events())[0]?.callId)
  check(`${prefix}-session-still-serves`, grep?.isError === false && grep?.text.includes('allowed-line'), grep?.text)
})

await scenario('full-access-resume', async (world) => {
  const prefix = 'a8'
  const patch = patchText(world, EVIDENCE, prefix, { trigger: false })
  const sessionId = `session-p0-${prefix}`
  const first = await runSdk({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p1',
    responses: [{ tool: 'grep', args: ALLOWED }, { text: 'finished' }], sessionId,
  })
  checkCleanRun(`${prefix}-first`, first)
  const second = await runSdk({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p2',
    responses: [
      { tool: 'bash', args: CAT },
      { tool: 'bash', args: { command: 'echo bash-ok' } },
      { text: 'finished' },
    ],
    sessionId, resume: true, resumePermissionMode: 'danger-full-access',
  })
  checkCleanRun(`${prefix}-resume`, second)
  const events = second.sdk.events()
  check(`${prefix}-full-access-effective`,
    events.some(({ event }) => event?.type === 'permission/preset' && event.data?.preset === 'danger-full-access')
      && events.some(({ event }) => event?.type === 'sandbox/mode' && event.data?.mode === 'danger-full-access'),
    JSON.stringify(events.filter(({ event }) => ['permission/preset', 'sandbox/mode'].includes(event?.type)).map(({ event }) => event.data)))
  const requests = second.sdk.readModelLog().filter(entry => entry.type === 'request')
  const tools = requests[0]?.toolNames ?? []
  const native = ['read', 'write', 'edit', 'glob', 'apply_patch', 'web_fetch', 'web_search']
  check(`${prefix}-scope-not-widened`, !native.some(name => tools.includes(name)) && ['grep', 'bash', 'team_collab'].every(name => tools.includes(name)), `tools=${tools.join(',')}`)
  const calls = toolCalls(events)
  const denied = resultFor(events, calls[0]?.callId)
  check(`${prefix}-full-access-cannot-read-managed-dir`, denied?.isError === true && /denied: bash-scope/.test(denied?.text ?? '') && !denied?.text.includes('allowed-line'), denied?.text)
  const echo = resultFor(events, calls[1]?.callId)
  check(`${prefix}-bash-outside-scope-allowed`, echo?.isError === false && echo?.text.trim() === 'bash-ok', echo?.text)
  const guardLog = readJsonl(patch.guardLog)
  check(`${prefix}-resume-bound`, guardLog.some(entry => entry.event === 'bind' && entry.source === 'resume'), JSON.stringify(guardLog.filter(entry => entry.event === 'bind')))
})

await scenario('guard-absent', async (world) => {
  const prefix = 'a9'
  const patch = patchText(world, EVIDENCE, prefix, { guardPresent: false, trigger: false })
  const result = await runSdk({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p1',
    responses: [
      { tool: 'grep', args: ALLOWED },
      { tool: 'bash', args: { command: 'echo hidden', description: 'hidden probe' } },
      { tool: 'team_collab', args: {} },
      { text: 'finished' },
    ],
    sessionId: `session-p0-${prefix}`,
  })
  // Either the host refuses the session composition or the controlled tools
  // stay absent. Both are fail-closed; no path may expose native tools.
  if (result.error !== null) {
    check(`${prefix}-session-fail-closed`, /preset|guard|service/i.test(result.error), result.error)
    check(`${prefix}-process-exits-cleanly`, result.exit?.code === 0, JSON.stringify(result.exit))
  } else {
    checkCleanRun(prefix, result)
    const events = result.sdk.events()
    const requests = result.sdk.readModelLog().filter(entry => entry.type === 'request')
    const tools = requests[0]?.toolNames ?? []
    const native = ['read', 'write', 'edit', 'glob', 'apply_patch', 'web_fetch', 'web_search', 'grep', 'bash']
    check(`${prefix}-controlled-tools-closed`, !native.some(name => tools.includes(name)), `tools=${tools.join(',')}`)
    check(`${prefix}-collaboration-remains`, tools.includes('team_collab'), `tools=${tools.join(',')}`)
    const calls = toolCalls(events)
    const hidden = resultFor(events, calls.find(call => call.name === 'grep')?.callId)
    check(`${prefix}-hidden-controlled-tool-refused`, hidden?.isError === true, hidden?.text)
    const team = resultFor(events, calls.find(call => call.name === 'team_collab')?.callId)
    check(`${prefix}-team-sees-guard-absent`, team?.isError === false && team?.text === 'team:ok guard:absent', team?.text)
  }
})

report.finishedAt = new Date().toISOString()
report.ok = !failed
writeFileSync(join(EVIDENCE, 'report.json'), JSON.stringify(report, null, 2) + '\n')
console.log(`\n${failed ? 'FAILED' : 'PASSED'} ${CHECKS.length} checks. Evidence: ${EVIDENCE}/report.json`)
process.exit(failed ? 2 : 0)
