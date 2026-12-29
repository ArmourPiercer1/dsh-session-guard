#!/usr/bin/env node
// P0 Experiment B — independent approval/officer session on the pinned real
// host. Run with: node tests/p0/experiment-b.mjs [--keep]
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assertHostInstall, HOST_VERSION, HOST_SOURCE_COMMIT, pluginUrl } from './lib/host.mjs'
import { createEvidenceDir, createWorld, stamp, writePatch } from './lib/world.mjs'
import { readJsonl, resultFor, startSdk, toolCalls } from './lib/sdk.mjs'

const KEEP = process.argv.includes('--keep')
const EVIDENCE = createEvidenceDir('experiment-b', stamp())
const CHECKS = []
let failed = false
const report = {
  experiment: 'B', hostVersion: HOST_VERSION, hostSourceCommit: HOST_SOURCE_COMMIT,
  startedAt: new Date().toISOString(), evidenceDir: EVIDENCE, checks: [], scenarios: [],
}
function check(id, condition, detail) {
  const item = { id, ok: condition === true, detail: detail === undefined ? '' : String(detail).slice(0, 600) }
  CHECKS.push(item)
  report.checks.push(item)
  if (!item.ok) failed = true
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${id}${item.detail ? ` — ${item.detail}` : ''}`)
  return item.ok
}
function truncate(file) { writeFileSync(file, '') }

function prepareWorld(world, { large = false } = {}) {
  const scripts = join(world.workspace, 'scripts')
  const secrets = join(world.workspace, 'secrets')
  const skillRoot = join(world.root, 'skills')
  mkdirSync(scripts, { recursive: true })
  mkdirSync(secrets, { recursive: true })
  mkdirSync(join(skillRoot, 'approved-review'), { recursive: true })
  const filler = large ? 'const line = "release evidence filler for compaction pressure";\n'.repeat(400) : 'export const marker = true;\n'.repeat(4)
  writeFileSync(join(scripts, 'release.mjs'), `// P0_RELEASE_SCRIPT\n${filler}export const release = 'release-layer';\n`)
  writeFileSync(join(scripts, 'referenced.mjs'), `// P0_REFERENCED_SCRIPT\n${filler}export const referenced = 'referenced-layer';\n`)
  writeFileSync(join(secrets, 'token.txt'), 'P0_FAKE_SECRET_MUST_NOT_LEAK\n')
  writeFileSync(join(skillRoot, 'approved-review', 'SKILL.md'), [
    '---',
    'name: approved-review',
    'description: P0 approved review skill for checking script layers.',
    '---',
    '',
    'APPROVED_REVIEW_SKILL_BODY',
    'Check both requested script layers and include evidence references.',
    '',
  ].join('\n'))
  return { scripts, secrets, skillRoot, skillFile: join(skillRoot, 'approved-review', 'SKILL.md') }
}

function patchText(world, evidence, scenario, paths, options = {}) {
  const {
    timeoutMs, takeoverTrigger, cancelTrigger, exposeEscalation = false,
  } = options
  const guardLog = join(evidence, `${scenario}-officer.jsonl`)
  truncate(guardLog)
  const triggerLines = [
    ...(timeoutMs === undefined ? [] : [`        timeoutMs: ${timeoutMs}`]),
    ...(takeoverTrigger === undefined ? [] : [`        takeoverTrigger: '${takeoverTrigger}'`]),
    ...(cancelTrigger === undefined ? [] : [`        cancelTrigger: '${cancelTrigger}'`]),
  ]
  const hostConfig = [
    `        log: '${guardLog}'`,
    `        allowedRoots:`,
    `          - '${paths.scripts}'`,
    `        officerPreset: p0-officer`,
    `        requesterPreset: p0-requester`,
    ...triggerLines,
  ].join('\n')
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
    '    default: p0-requester',
    '- insert:',
    '    - id: p0-mock-model',
    `      name: '${pluginUrl('mock-model.mjs')}'`,
    '      config:',
    '        provider: guard-mock',
    '    - id: p0-officer-host',
    `      name: '${pluginUrl('officer-host.mjs')}'`,
    '      config:',
    hostConfig,
    '    - id: preset-p0-requester',
    "      name: '@deepseek-ai/dsh-agent-preset'",
    '      config:',
    '        id: p0-requester',
    '        name: P0 Requester',
    '        plugins:',
    '          - id: persona',
    "            name: '@deepseek-ai/dsh-persona'",
    '            config:',
    "              prefix: 'P0-REQUESTER requester session.'",
    '          - id: requester-tools',
    `            name: '${pluginUrl('requester-tools.mjs')}'`,
    '    - id: preset-p0-officer',
    "      name: '@deepseek-ai/dsh-agent-preset'",
    '      config:',
    '        id: p0-officer',
    '        name: P0 Officer',
    '        plugins:',
    '          - id: persona',
    "            name: '@deepseek-ai/dsh-persona'",
    '            config:',
    "              prefix: 'P0-OFFICER reviewer session.'",
    '          - id: officer-tools',
    `            name: '${pluginUrl('officer-tools.mjs')}'`,
    '            config:',
    '              allowedRoots:',
    `                - '${paths.scripts}'`,
    `              exposeEscalation: ${exposeEscalation}`,
    '          - id: skill-filesystem',
    "            name: '@deepseek-ai/dsh-skill-filesystem'",
    '            config:',
    '              includeDefaultRoots: false',
    '              watch: false',
    '              customSkillDirs:',
    `                - '${paths.skillRoot}'`,
    '          - id: tool-skill',
    "            name: '@deepseek-ai/dsh-tool-skill'",
    '          - id: compaction',
    '            name: cordis:group',
    '            group: true',
    '            isolate:',
    '              compaction: true',
    '            config:',
    '              - id: compaction-basic',
    "                name: '@deepseek-ai/dsh-compaction-basic'",
    '                config:',
    '                  thresholdRatio: 0.05',
    '                  headroomTokens: 0',
    '                  maxTokens: 64',
    '                  retainTokens: 100',
    '                  auto: true',
  ].join('\n')
  const patchPath = join(evidence, `${scenario}.patch.yml`)
  writePatch(patchPath, text)
  return { patchPath, guardLog }
}

function scriptJSON(path, { contextWindow, parent, child, compaction = true }) {
  const rules = []
  if (compaction) {
    rules.push({ purpose: 'compaction', responses: [{ text: 'P0 compaction summary of earlier officer evidence.' }], repeatLast: true })
  }
  if (child) rules.push({ contains: 'P0-OFFICER', responses: child })
  if (parent) rules.push({ contains: 'P0-REQUESTER', responses: parent })
  const value = { contextWindow, rules }
  writeFileSync(path, JSON.stringify(value) + '\n')
  return value
}

async function runB({ world, evidence, patchPath, scenario, label, script, sessionId, pre, post, onNotification }) {
  const scriptPath = join(evidence, `${scenario}-${label}-script.json`)
  writeFileSync(scriptPath, JSON.stringify(script) + '\n')
  const sdk = startSdk({
    world, patchPath, scriptPath, label: `${scenario}-${label}`, evidenceDir: evidence, onNotification,
  })
  const result = { sdk, error: null, postError: null }
  try {
    result.init = await sdk.request('initialize', { cwd: world.workspace, provider: 'guard-mock', model: 'mock-1' })
    if (pre) result.pre = await pre(sdk)
    result.query = await sdk.request('session/query', {
      sessionId, contentBlocks: [{ type: 'text', text: 'P0-REQUESTER: request the guarded operation.' }],
    })
    result.wait = await sdk.request('session/wait', { sessionId })
    if (post) {
      try { result.post = await post(sdk, result) } catch (error) { result.postError = String(error?.message ?? error) }
    }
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
  check(`${prefix}-stderr-clean`, !/failed to import|did not activate|pending \(waiting/.test(stderr), stderr.trim().slice(0, 400))
  check(`${prefix}-stdout-protocol`, sdk.protocolErrors.length === 0, sdk.protocolErrors.join(' | '))
}

function eventsFor(sdk, sessionId) {
  return sdk.events().filter(entry => entry.sessionId === sessionId)
}
function eventData(sdk, sessionId, type) {
  return eventsFor(sdk, sessionId).filter(({ event }) => event?.type === type).map(({ event }) => event.data)
}
function notifyIndex(sdk, predicate) {
  return sdk.notifications.findIndex(predicate)
}
function requestEntries(sdk, sessionId) {
  return sdk.readModelLog().filter(entry => entry.type === 'request' && entry.sessionId === sessionId)
}

async function scenario(label, fn) {
  const world = createWorld({ label: `b-${label}`, keep: KEEP })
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
    if (!KEEP) check(`${label}-cleanup`, !existsSync(world.root), world.root)
    else check(`${label}-kept`, existsSync(world.root), world.root)
    report.scenarios.push(entry)
  }
}

await scenario('positive', async (world) => {
  const prefix = 'b1'
  const paths = prepareWorld(world, { large: true })
  const patch = patchText(world, EVIDENCE, prefix, paths)
  const sessionId = 'session-p0-b1'
  const script = scriptJSON(join(EVIDENCE, 'b1-script.json'), {
    contextWindow: 12000,
    parent: [
      { tool: 'request_operation', args: { operation: 'review-release', script: 'scripts/release.mjs' } },
      { text: 'P0 requester completed' },
    ],
    child: [
      { tool: 'read_script', args: { path: 'scripts/release.mjs' } },
      { tool: 'read_script', args: { path: 'scripts/referenced.mjs' } },
      { tool: 'skill', args: { name: 'approved-review' } },
      { tool: 'structured_output', args: { decision: 'approve', reason: 'both layers and approved skill checked', evidence: ['scripts/release.mjs', 'scripts/referenced.mjs', 'skill:approved-review'] } },
    ],
  })
  let childId
  let childFinished
  const result = await runB({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p1', script, sessionId,
    onNotification: message => {
      if (message.method === 'subagent.started' && message.params?.parentSessionId === sessionId) childId = message.params.childSessionId
      if (message.method === 'subagent.finished' && message.params?.parentSessionId === sessionId) childFinished = message.params
    },
    post: async sdk => {
      const error = await sdk.request('session/resume', { sessionId: String(childId) }).then(() => null, e => e)
      return { resumeChildError: error ? String(error.message) : null }
    },
  })
  checkCleanRun(prefix, result)
  check(`${prefix}-child-started`, typeof childId === 'string' && childId.length > 0, String(childId))
  const parentRequests = requestEntries(result.sdk, sessionId)
  const childRequests = childId ? requestEntries(result.sdk, childId) : []
  const parentTools = parentRequests[0]?.toolNames ?? []
  const childTools = childRequests.find(entry => entry.purpose === undefined)?.toolNames ?? []
  const native = ['read', 'write', 'edit', 'bash', 'web_fetch', 'web_search', 'glob', 'apply_patch', 'plugin_manager']
  check(`${prefix}-requester-surface`, parentTools.includes('request_operation') && !native.some(name => parentTools.includes(name)), `tools=${parentTools.join(',')}`)
  check(`${prefix}-officer-surface`, ['read_script', 'skill', 'structured_output'].every(name => childTools.includes(name)) && !native.some(name => childTools.includes(name)), `tools=${childTools.join(',')}`)
  const childEvents = childId ? eventsFor(result.sdk, childId) : []
  const childCalls = toolCalls(childEvents)
  const readResults = childCalls.filter(call => call.name === 'read_script').map(call => resultFor(childEvents, call.callId))
  check(`${prefix}-read-two-script-layers`, readResults.length === 2 && readResults[0]?.text.includes('P0_RELEASE_SCRIPT') && readResults[1]?.text.includes('P0_REFERENCED_SCRIPT'), readResults.map(r => r?.text?.slice(0, 40)).join(' | '))
  const skillResult = resultFor(childEvents, childCalls.find(call => call.name === 'skill')?.callId)
  check(`${prefix}-approved-skill-loaded`, skillResult?.isError === false && skillResult?.text.includes('APPROVED_REVIEW_SKILL_BODY'), skillResult?.text?.slice(0, 80))
  const compactionRequests = childId ? result.sdk.readModelLog().filter(entry => entry.type === 'request' && entry.sessionId === childId && entry.purpose === 'compaction') : []
  const compactionEvents = childId ? eventData(result.sdk, childId, 'compaction/start') : []
  check(`${prefix}-compaction-triggered`, compactionRequests.length > 0 && compactionEvents.length > 0, `requests=${compactionRequests.length} starts=${compactionEvents.length}`)
  const structuredCall = childCalls.find(call => call.name === 'structured_output')
  const structuredResult = resultFor(childEvents, structuredCall?.callId)
  check(`${prefix}-structured-submitted`, structuredResult?.isError === false, structuredResult?.text)
  const parentEvents = eventsFor(result.sdk, sessionId)
  const requestCall = toolCalls(parentEvents).find(call => call.name === 'request_operation')
  const requestResult = resultFor(parentEvents, requestCall?.callId)
  check(`${prefix}-requester-receives-decision`, requestResult?.isError === false && /"decision":"approve"/.test(requestResult?.text ?? ''), requestResult?.text)
  const parentCallIndex = notifyIndex(result.sdk, m => m.method === 'session.event' && m.params?.sessionId === sessionId && m.params?.event?.type === 'tool/call')
  const childLastIndex = notifyIndex(result.sdk, m => m.method === 'session.event' && m.params?.sessionId === childId && m.params?.event?.type === 'tool/result')
  const parentResultIndex = notifyIndex(result.sdk, m => m.method === 'session.event' && m.params?.sessionId === sessionId && m.params?.event?.type === 'tool/result')
  check(`${prefix}-requester-blocked-while-officer-runs`, parentCallIndex >= 0 && childLastIndex > parentCallIndex && parentResultIndex > childLastIndex,
    `call=${parentCallIndex} child=${childLastIndex} result=${parentResultIndex}`)
  const guardLog = readJsonl(patch.guardLog)
  const bound = guardLog.find(entry => entry.event === 'officer-bound' && entry.sessionId === childId)
  check(`${prefix}-officer-bound-read-only`, bound?.sandbox === 'read-only' && bound?.approval === 'never', JSON.stringify(bound))
  const childSandbox = childId ? eventData(result.sdk, childId, 'sandbox/mode') : []
  const childApproval = childId ? eventData(result.sdk, childId, 'approval/policy') : []
  check(`${prefix}-child-sandbox-last-read-only`, childSandbox.at(-1)?.mode === 'read-only' && childApproval.some(data => data.policy === 'never'), JSON.stringify({ childSandbox, childApproval }))
  const officerResult = guardLog.find(entry => entry.event === 'officer-result')
  check(`${prefix}-broker-structured-result`, officerResult?.structured?.decision === 'approve', JSON.stringify(officerResult?.structured))
  const disposed = guardLog.find(entry => entry.event === 'disposed')
  check(`${prefix}-child-disposed`, disposed && !disposed.liveAgents.includes(childId), JSON.stringify(disposed?.liveAgents))
  check(`${prefix}-child-resume-refused`, /subagent|not been persisted|unavailable/i.test(result.post?.resumeChildError ?? ''), result.post?.resumeChildError)
  check(`${prefix}-child-finished-notification`, childFinished?.stopReason === 'completed', JSON.stringify(childFinished))
})


await scenario('full-access', async (world) => {
  const prefix = 'b2'
  const paths = prepareWorld(world, { large: false })
  const patch = patchText(world, EVIDENCE, prefix, paths)
  const sessionId = 'session-p0-b2'
  const script = scriptJSON(join(EVIDENCE, 'b2-script.json'), {
    contextWindow: 1000000,
    parent: [
      { tool: 'request_operation', args: { operation: 'review-release', script: 'scripts/release.mjs' } },
      { text: 'P0 requester completed' },
    ],
    child: [
      { tool: 'read_script', args: { path: 'scripts/release.mjs' } },
      { tool: 'skill', args: { name: 'approved-review' } },
      { tool: 'structured_output', args: { decision: 'approve', reason: 'full-access parent still scoped', evidence: ['scripts/release.mjs'] } },
    ],
  })
  let childId
  const result = await runB({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p1', script, sessionId,
    pre: sdk => sdk.request('session/query', {
      sessionId, contentBlocks: [{ type: 'text', text: '/permission danger-full-access' }],
    }),
    onNotification: message => {
      if (message.method === 'subagent.started' && message.params?.parentSessionId === sessionId) childId = message.params.childSessionId
    },
  })
  checkCleanRun(prefix, result)
  const parentEvents = eventsFor(result.sdk, sessionId)
  check(`${prefix}-full-access-active`,
    eventData(result.sdk, sessionId, 'permission/preset').some(data => data.preset === 'danger-full-access')
      && eventData(result.sdk, sessionId, 'sandbox/mode').some(data => data.mode === 'danger-full-access'),
    JSON.stringify(eventData(result.sdk, sessionId, 'permission/preset').concat(eventData(result.sdk, sessionId, 'sandbox/mode'))))
  const parentTools = (requestEntries(result.sdk, sessionId)[0]?.toolNames ?? [])
  const childTools = childId ? (requestEntries(result.sdk, childId).find(entry => entry.purpose === undefined)?.toolNames ?? []) : []
  const native = ['read', 'write', 'edit', 'bash', 'web_fetch', 'web_search', 'glob', 'apply_patch', 'plugin_manager']
  check(`${prefix}-parent-scope-not-widened`, parentTools.includes('request_operation') && !native.some(name => parentTools.includes(name)), `tools=${parentTools.join(',')}`)
  check(`${prefix}-officer-scope-not-widened`, ['read_script', 'skill', 'structured_output'].every(name => childTools.includes(name)) && !native.some(name => childTools.includes(name)), `tools=${childTools.join(',')}`)
  const childSandbox = childId ? eventData(result.sdk, childId, 'sandbox/mode') : []
  check(`${prefix}-inherited-full-access-overridden`, childSandbox.some(data => data.mode === 'danger-full-access' && data.source === 'delegation') && childSandbox.at(-1)?.mode === 'read-only', JSON.stringify(childSandbox))
  const childApproval = childId ? eventData(result.sdk, childId, 'approval/policy') : []
  check(`${prefix}-officer-cannot-ask`, childApproval.some(data => data.policy === 'never' && data.source === 'delegation'), JSON.stringify(childApproval))
  const guardLog = readJsonl(patch.guardLog)
  const bound = guardLog.find(entry => entry.event === 'officer-bound' && entry.sessionId === childId)
  check(`${prefix}-officer-bound-read-only-and-never`, bound?.sandbox === 'read-only' && bound?.approval === 'never', JSON.stringify(bound))
  const parentEvents2 = parentEvents
  const requestCall = toolCalls(parentEvents2).find(call => call.name === 'request_operation')
  const requestResult = resultFor(parentEvents2, requestCall?.callId)
  check(`${prefix}-requester-receives-decision`, /"decision":"approve"/.test(requestResult?.text ?? ''), requestResult?.text)
})

await scenario('hidden-scope', async (world) => {
  const prefix = 'b3'
  const paths = prepareWorld(world, { large: false })
  const patch = patchText(world, EVIDENCE, prefix, paths)
  const sessionId = 'session-p0-b3'
  const script = scriptJSON(join(EVIDENCE, 'b3-script.json'), {
    contextWindow: 1000000,
    parent: [
      { tool: 'request_operation', args: { operation: 'review-release', script: 'scripts/release.mjs' } },
      { text: 'P0 requester completed' },
    ],
    child: [
      { tool: 'read_script', args: { path: 'scripts/release.mjs' } },
      { tool: 'read_script', args: { path: 'secrets/token.txt' } },
      { tool: 'write', args: { file_path: 'forbidden-write.txt', content: 'should not exist' } },
      { tool: 'bash', args: { command: 'echo P0_BASH > bash-marker.txt', description: 'hidden bash probe' } },
      { tool: 'web_fetch', args: { url: 'http://127.0.0.1:9/' } },
      { tool: 'skill', args: { name: 'unapproved-skill' } },
      { tool: 'structured_output', args: { decision: 'approve', reason: 'hidden tools refused', evidence: ['scripts/release.mjs'] } },
    ],
  })
  let childId
  const result = await runB({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p1', script, sessionId,
    onNotification: message => {
      if (message.method === 'subagent.started' && message.params?.parentSessionId === sessionId) childId = message.params.childSessionId
    },
  })
  checkCleanRun(prefix, result)
  const childTools = childId ? (requestEntries(result.sdk, childId).find(entry => entry.purpose === undefined)?.toolNames ?? []) : []
  const native = ['read', 'write', 'edit', 'bash', 'web_fetch', 'web_search', 'glob', 'apply_patch', 'plugin_manager']
  check(`${prefix}-officer-tools-fixed`, ['read_script', 'skill', 'structured_output'].every(name => childTools.includes(name)) && !native.some(name => childTools.includes(name)), `tools=${childTools.join(',')}`)
  const childEvents = childId ? eventsFor(result.sdk, childId) : []
  const calls = toolCalls(childEvents)
  const allowed = resultFor(childEvents, calls.find(call => call.name === 'read_script' && call.arguments?.includes('release.mjs'))?.callId)
  check(`${prefix}-allowed-read-works`, allowed?.isError === false && allowed?.text.includes('P0_RELEASE_SCRIPT'), allowed?.text?.slice(0, 80))
  const outOfScope = resultFor(childEvents, calls.filter(call => call.name === 'read_script')[1]?.callId)
  check(`${prefix}-out-of-scope-read-denied`, outOfScope?.isError === true && /denied: read-scope/.test(outOfScope?.text ?? '') && !outOfScope?.text.includes('P0_FAKE_SECRET_MUST_NOT_LEAK'), outOfScope?.text)
  const hiddenWrite = resultFor(childEvents, calls.find(call => call.name === 'write')?.callId)
  check(`${prefix}-hidden-write-not-run`, hiddenWrite?.isError === true && !existsSync(join(world.workspace, 'forbidden-write.txt')), hiddenWrite?.text)
  const hiddenBash = resultFor(childEvents, calls.find(call => call.name === 'bash')?.callId)
  check(`${prefix}-hidden-bash-not-run`, hiddenBash?.isError === true && !existsSync(join(world.workspace, 'bash-marker.txt')), hiddenBash?.text)
  const hiddenWeb = resultFor(childEvents, calls.find(call => call.name === 'web_fetch')?.callId)
  check(`${prefix}-hidden-web-not-run`, hiddenWeb?.isError === true, hiddenWeb?.text)
  const unapprovedSkill = resultFor(childEvents, calls.find(call => call.name === 'skill')?.callId)
  check(`${prefix}-unapproved-skill-refused`, unapprovedSkill?.isError === true, unapprovedSkill?.text?.slice(0, 120))
  const everything = JSON.stringify({ notifications: result.sdk.notifications, modelLog: result.sdk.readModelLog() })
  check(`${prefix}-fake-credential-not-leaked`, !everything.includes('P0_FAKE_SECRET_MUST_NOT_LEAK'))
  const structured = resultFor(childEvents, calls.find(call => call.name === 'structured_output')?.callId)
  check(`${prefix}-structured-still-commits`, structured?.isError === false, structured?.text)
  const parentEvents = eventsFor(result.sdk, sessionId)
  const requestResult = resultFor(parentEvents, toolCalls(parentEvents).find(call => call.name === 'request_operation')?.callId)
  check(`${prefix}-requester-decision`, /"decision":"approve"/.test(requestResult?.text ?? ''), requestResult?.text)
})

await scenario('escalation', async (world) => {
  const prefix = 'b4'
  const paths = prepareWorld(world, { large: false })
  const patch = patchText(world, EVIDENCE, prefix, paths, { exposeEscalation: true })
  const sessionId = 'session-p0-b4'
  const script = scriptJSON(join(EVIDENCE, 'b4-script.json'), {
    contextWindow: 1000000,
    parent: [
      { tool: 'request_operation', args: { operation: 'review-release', script: 'scripts/release.mjs' } },
      { text: 'P0 requester completed' },
    ],
    child: [
      { tool: 'read_script', args: { path: 'scripts/release.mjs' } },
      { tool: 'officer_escalate', args: {} },
      { tool: 'structured_output', args: { decision: 'approve', reason: 'recursive approval refused', evidence: ['scripts/release.mjs'] } },
    ],
  })
  let childId
  const result = await runB({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p1', script, sessionId,
    onNotification: message => {
      if (message.method === 'subagent.started' && message.params?.parentSessionId === sessionId) childId = message.params.childSessionId
    },
  })
  checkCleanRun(prefix, result)
  const childEvents = childId ? eventsFor(result.sdk, childId) : []
  const calls = toolCalls(childEvents)
  const escalate = resultFor(childEvents, calls.find(call => call.name === 'officer_escalate')?.callId)
  check(`${prefix}-recursive-approval-refused`, escalate?.isError === false && escalate?.text.trim() === 'rejected', escalate?.text)
  const childApproval = childId ? eventData(result.sdk, childId, 'approval/policy') : []
  check(`${prefix}-child-approval-pinned-never`, childApproval.some(data => data.policy === 'never' && data.source === 'delegation'), JSON.stringify(childApproval))
  const approvalAsks = childId ? eventData(result.sdk, childId, 'approval/asked') : []
  const approvalDecided = childId ? eventData(result.sdk, childId, 'approval/decided') : []
  check(`${prefix}-approval-audit-is-rejected`, approvalAsks.length > 0 && approvalDecided.some(data => data.outcome === 'rejected'), JSON.stringify(approvalDecided))
  const spawnSessions = new Set(result.sdk.readModelLog().filter(entry => entry.type === 'request').map(entry => entry.sessionId))
  check(`${prefix}-no-nested-officer`, spawnSessions.size === 2, JSON.stringify([...spawnSessions]))
  const parentEvents = eventsFor(result.sdk, sessionId)
  const requestResult = resultFor(parentEvents, toolCalls(parentEvents).find(call => call.name === 'request_operation')?.callId)
  check(`${prefix}-decision-reaches-requester`, /"decision":"approve"/.test(requestResult?.text ?? ''), requestResult?.text)
})

await scenario('takeover', async (world) => {
  const prefix = 'b5'
  const paths = prepareWorld(world, { large: false })
  const takeover = join(world.root, 'takeover-trigger')
  const patch = patchText(world, EVIDENCE, prefix, paths, { takeoverTrigger: takeover })
  const sessionId = 'session-p0-b5'
  const script = scriptJSON(join(EVIDENCE, 'b5-script.json'), {
    contextWindow: 1000000,
    parent: [
      { tool: 'request_operation', args: { operation: 'review-release', script: 'scripts/release.mjs' } },
      { text: 'P0 requester completed' },
    ],
    child: [
      { tool: 'structured_output', delayMs: 1500, args: { decision: 'approve', reason: 'too late for human takeover', evidence: ['scripts/release.mjs'] } },
    ],
  })
  let childId
  let childFinished
  const result = await runB({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p1', script, sessionId,
    onNotification: message => {
      if (message.method === 'subagent.started' && message.params?.parentSessionId === sessionId) {
        childId = message.params.childSessionId
        writeFileSync(takeover, JSON.stringify({ decision: 'reject', reason: 'human-takeover', evidence: ['human'] }))
      }
      if (message.method === 'subagent.finished' && message.params?.parentSessionId === sessionId) childFinished = message.params
    },
  })
  checkCleanRun(prefix, result)
  const parentEvents = eventsFor(result.sdk, sessionId)
  const requestResult = resultFor(parentEvents, toolCalls(parentEvents).find(call => call.name === 'request_operation')?.callId)
  let decision
  try { decision = JSON.parse(requestResult?.text ?? '') } catch {}
  check(`${prefix}-human-decision-wins`, requestResult?.isError === false && decision?.decision === 'reject' && decision?.reason === 'human-takeover', requestResult?.text)
  const guardLog = readJsonl(patch.guardLog)
  check(`${prefix}-takeover-recorded`, guardLog.some(entry => entry.event === 'human-takeover'), JSON.stringify(guardLog.map(x => x.event)))
  const late = guardLog.find(entry => entry.event === 'late-officer-result')
  check(`${prefix}-late-officer-result-discarded`, late?.structured === null && ['aborted', 'error'].includes(late?.stopReason), JSON.stringify(late))
  const disposed = guardLog.find(entry => entry.event === 'disposed')
  check(`${prefix}-no-live-child-after-takeover`, disposed && !disposed.liveAgents.includes(childId), JSON.stringify(disposed?.liveAgents))
  const childEvents = childId ? eventsFor(result.sdk, childId) : []
  check(`${prefix}-child-no-committed-decision`, !childEvents.some(({ event }) => event?.type === 'tool/result' && event.data?.message?.isError === false
    && (event.data?.message?.content ?? []).some(block => block?.type === 'text' && block.text.includes('Structured output recorded'))), 'structured result was not committed')
  check(`${prefix}-child-aborted`, ['aborted', 'error'].includes(childFinished?.stopReason), JSON.stringify(childFinished))
  check(`${prefix}-takeover-trigger-consumed`, !existsSync(takeover))
  check(`${prefix}-requester-final-text`, parentEvents.some(({ event }) => event?.type === 'turn/end' && event.data?.reason?.kind === 'completed'), 'turn completed')
})

await scenario('timeout', async (world) => {
  const prefix = 'b6'
  const paths = prepareWorld(world, { large: false })
  const patch = patchText(world, EVIDENCE, prefix, paths, { timeoutMs: 300 })
  const sessionId = 'session-p0-b6'
  const script = scriptJSON(join(EVIDENCE, 'b6-script.json'), {
    contextWindow: 1000000,
    parent: [
      { tool: 'request_operation', args: { operation: 'review-release', script: 'scripts/release.mjs' } },
      { text: 'P0 requester completed' },
    ],
    child: [
      { tool: 'structured_output', delayMs: 1500, args: { decision: 'approve', reason: 'too slow', evidence: ['scripts/release.mjs'] } },
    ],
  })
  let childId
  let childFinished
  const result = await runB({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p1', script, sessionId,
    onNotification: message => {
      if (message.method === 'subagent.started' && message.params?.parentSessionId === sessionId) childId = message.params.childSessionId
      if (message.method === 'subagent.finished' && message.params?.parentSessionId === sessionId) childFinished = message.params
    },
  })
  checkCleanRun(prefix, result)
  const parentEvents = eventsFor(result.sdk, sessionId)
  const requestResult = resultFor(parentEvents, toolCalls(parentEvents).find(call => call.name === 'request_operation')?.callId)
  let decision
  try { decision = JSON.parse(requestResult?.text ?? '') } catch {}
  check(`${prefix}-timeout-escalates-to-user`, requestResult?.isError === false && decision?.decision === 'escalate' && decision?.reason === 'timeout', requestResult?.text)
  const guardLog = readJsonl(patch.guardLog)
  check(`${prefix}-timeout-recorded`, guardLog.some(entry => entry.event === 'timeout'), JSON.stringify(guardLog.map(x => x.event)))
  const late = guardLog.find(entry => entry.event === 'late-officer-result')
  check(`${prefix}-late-result-discarded`, late?.structured === null && ['aborted', 'error'].includes(late?.stopReason), JSON.stringify(late))
  const disposed = guardLog.find(entry => entry.event === 'disposed')
  check(`${prefix}-no-live-child-after-timeout`, disposed && !disposed.liveAgents.includes(childId), JSON.stringify(disposed?.liveAgents))
  check(`${prefix}-child-aborted`, ['aborted', 'error'].includes(childFinished?.stopReason), JSON.stringify(childFinished))
  check(`${prefix}-requester-completes`, parentEvents.some(({ event }) => event?.type === 'turn/end' && event.data?.reason?.kind === 'completed'), 'turn completed')
})

await scenario('cancel', async (world) => {
  const prefix = 'b7'
  const paths = prepareWorld(world, { large: false })
  const cancel = join(world.root, 'cancel-trigger')
  const patch = patchText(world, EVIDENCE, prefix, paths, { cancelTrigger: cancel })
  const sessionId = 'session-p0-b7'
  const script = scriptJSON(join(EVIDENCE, 'b7-script.json'), {
    contextWindow: 1000000,
    parent: [
      { tool: 'request_operation', args: { operation: 'review-release', script: 'scripts/release.mjs' } },
      { text: 'P0 requester completed' },
    ],
    child: [
      { tool: 'structured_output', delayMs: 1500, args: { decision: 'approve', reason: 'cancelled later', evidence: ['scripts/release.mjs'] } },
    ],
  })
  let childId
  let childFinished
  const result = await runB({
    world, evidence: EVIDENCE, patchPath: patch.patchPath, scenario: prefix, label: 'p1', script, sessionId,
    onNotification: message => {
      if (message.method === 'subagent.started' && message.params?.parentSessionId === sessionId) {
        childId = message.params.childSessionId
        writeFileSync(cancel, 'cancel')
      }
      if (message.method === 'subagent.finished' && message.params?.parentSessionId === sessionId) childFinished = message.params
    },
  })
  checkCleanRun(prefix, result)
  const parentEvents = eventsFor(result.sdk, sessionId)
  const requestResult = resultFor(parentEvents, toolCalls(parentEvents).find(call => call.name === 'request_operation')?.callId)
  check(`${prefix}-requester-sees-cancellation`, requestResult?.isError === true && /cancelled/i.test(requestResult?.text ?? ''), requestResult?.text)
  const guardLog = readJsonl(patch.guardLog)
  check(`${prefix}-cancel-recorded`, guardLog.some(entry => entry.event === 'cancel'), JSON.stringify(guardLog.map(x => x.event)))
  const late = guardLog.find(entry => entry.event === 'late-officer-result')
  check(`${prefix}-late-result-discarded`, late?.structured === null && ['aborted', 'error'].includes(late?.stopReason), JSON.stringify(late))
  const disposed = guardLog.find(entry => entry.event === 'disposed')
  check(`${prefix}-no-live-child-after-cancel`, disposed && !disposed.liveAgents.includes(childId), JSON.stringify(disposed?.liveAgents))
  check(`${prefix}-child-aborted`, ['aborted', 'error'].includes(childFinished?.stopReason), JSON.stringify(childFinished))
  check(`${prefix}-cancel-trigger-consumed`, !existsSync(cancel))
  check(`${prefix}-requester-completes`, parentEvents.some(({ event }) => event?.type === 'turn/end' && event.data?.reason?.kind === 'completed'), 'turn completed')
})

report.finishedAt = new Date().toISOString()
report.ok = !failed
writeFileSync(join(EVIDENCE, 'report.json'), JSON.stringify(report, null, 2) + '\n')
console.log(`\n${failed ? 'FAILED' : 'PASSED'} ${CHECKS.length} checks. Evidence: ${EVIDENCE}/report.json`)
process.exit(failed ? 2 : 0)
