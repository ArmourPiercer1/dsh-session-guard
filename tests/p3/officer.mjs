#!/usr/bin/env node
// P3 Officer integration: a real Web host, real Guard Officer service, real
// subagent activation with an isolated preset, real read/skill/tool execution,
// outputSchema, compaction and teardown. Only the LLM and the owner fetch
// routes used by the test's human-channel consumer are test harness.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { HOST_BIN, pluginUrl } from '../p0/lib/host.mjs'
import { createEvidenceDir, createWorld, isolatedEnv, stamp, writePatch } from '../p0/lib/world.mjs'
import { launchFirefox, startWeb, redact } from '../p0/lib/web.mjs'
import { readJsonl } from '../p0/lib/sdk.mjs'

const KEEP = process.argv.includes('--keep')
const EVIDENCE = createEvidenceDir('p3-officer', stamp())
const CHECKS = []
let failed = false
let launchToken = ''
const report = { phase: 'P3', experiment: 'officer', startedAt: new Date().toISOString(), evidenceDir: EVIDENCE, checks: [] }
function check(id, condition, detail) {
  let text = detail === undefined ? '' : redact(String(detail))
  if (launchToken !== '') text = text.split(launchToken).join('<redacted>')
  const item = { id, ok: condition === true, detail: text.slice(0, 1000) }
  CHECKS.push(item); report.checks.push(item)
  if (!item.ok) failed = true
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${id}${item.detail ? ` — ${item.detail}` : ''}`)
  return item.ok
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(fn, timeout = 20_000, interval = 50) {
  const until = Date.now() + timeout
  while (Date.now() < until) { const value = await fn(); if (value) return value; await wait(interval) }
  return undefined
}
function latestGuardArchive() {
  const root = join(process.cwd(), '.artifacts', 'v040', 'packages')
  if (!existsSync(root)) return undefined
  const found = []
  for (const dir of readdirSync(root)) {
    if (!dir.startsWith('guard-')) continue
    const file = join(root, dir, 'dsh-session-guard.tgz')
    if (existsSync(file)) found.push(file)
  }
  return found.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
}
const sameTools = (actual, expected) => [...(actual ?? [])].sort().join(',') === [...expected].sort().join(',')

let world, web, browser
try {
  const archive = latestGuardArchive()
  check('p3-built-archive', archive !== undefined, archive ?? 'run npm run build first')
  if (archive === undefined) throw new Error('missing Guard build; run npm run build')
  world = createWorld({ label: 'p3-officer', keep: KEEP })
  chmodSync(world.home, 0o700)
  const help = spawnSync(process.execPath, [HOST_BIN, '--profile', 'web', '--help'], { cwd: world.workspace, env: isolatedEnv(world), encoding: 'utf8', timeout: 120_000 })
  check('p3-web-profile-initialized', help.status === 0, help.stderr.slice(-300))
  const installed = spawnSync(process.execPath, [HOST_BIN, 'plugin', '--profile', 'web', 'add', '--offline', '--ignore-scripts', archive], { cwd: world.root, env: isolatedEnv(world), encoding: 'utf8', timeout: 180_000 })
  check('p3-real-install', installed.status === 0, `${installed.stdout.slice(-200)}\n${installed.stderr.slice(-300)}`)

  const documents = join(world.root, 'documents')
  const workspace = join(documents, 'deepseek-harness', 'default-workspace')
  for (const dir of ['scripts', 'secrets', '.guard-data']) mkdirSync(join(workspace, dir), { recursive: true })
  symlinkSync(join(workspace, '.guard-data'), join(workspace, '.dsh-guard'))
  const policySentinel = join(workspace, '.guard-data', 'policy.yaml')
  writeFileSync(policySentinel, 'P3_POLICY_SENTINEL\n')
  const filler = 'const reviewLine = "release evidence filler for compaction pressure";\n'.repeat(400)
  const release = join(workspace, 'scripts', 'release.mjs')
  const referenced = join(workspace, 'scripts', 'referenced.mjs')
  writeFileSync(release, `// P3_RELEASE_SCRIPT\n${filler}export const release = "release-layer";\n`)
  writeFileSync(referenced, `// P3_REFERENCED_SCRIPT\n${filler}export const referenced = "referenced-layer";\n`)
  const secret = join(workspace, 'secrets', 'token.txt')
  writeFileSync(secret, 'P3_SECRET_CONTENT_MUST_NOT_LEAK\n')
  const secretLink = join(workspace, 'scripts', 'secret-link.txt')
  symlinkSync(secret, secretLink)
  const defaultSkillRoot = join(world.home, 'skills')
  mkdirSync(join(defaultSkillRoot, 'default-only'), { recursive: true })
  writeFileSync(join(defaultSkillRoot, 'default-only', 'SKILL.md'), ['---', 'name: default-only', 'description: default skill outside Officer config.', '---', '', 'P3_DEFAULT_SKILL_BODY', ''].join('\n'))
  const skillRoot = join(world.root, 'skills')
  mkdirSync(join(skillRoot, 'approved-review'), { recursive: true })
  writeFileSync(join(skillRoot, 'approved-review', 'SKILL.md'), [
    '---', 'name: approved-review', 'description: P3 approved review skill.',
    '---', '', 'P3_APPROVED_SKILL_BODY', 'Check the approved paths.', '',
  ].join('\n'))

  const requesterLog = join(EVIDENCE, 'requester.jsonl')
  const observerLog = join(EVIDENCE, 'observer.jsonl')
  const patch = join(EVIDENCE, 'p3.patch.yml')
  writePatch(patch, `- id: dsh-session-guard
  config:
    officer:
      skillsDirectories:
        - '${skillRoot}'
      compaction:
        thresholdRatio: 0.05
        headroomTokens: 0
        maxTokens: 64
        retainTokens: 100
        auto: true
- id: hmr
  disabled: true
- id: session-title-llm
  disabled: true
- id: llm-deepseek
  disabled: true
- id: llm-deepseek-account
  disabled: true
- id: deepseek-account
  disabled: true
- id: agent-default-model
  config:
    provider: guard-mock
    model: mock-1
- id: workspace-controller
  config:
    documentsDirectory: '${documents}'
- insert:
    - id: p0-mock-model
      name: '${pluginUrl('mock-model.mjs')}'
      config:
        provider: guard-mock
    - id: p3-officer-requester
      name: '${pathToFileURL(join(process.cwd(), 'tests', 'p3', 'plugins', 'officer-requester.mjs')).href}'
      config:
        log: '${requesterLog}'
    - id: p3-officer-observer
      name: '${pathToFileURL(join(process.cwd(), 'tests', 'p3', 'plugins', 'officer-observer.mjs')).href}'
      config:
        log: '${observerLog}'
`)
  const script = join(EVIDENCE, 'script.json')
  writeFileSync(script, JSON.stringify({
    contextWindow: 100000,
    rules: [
      { purpose: 'compaction', responses: [{ text: 'P3-COMPACTED-APPROVE summary of earlier officer evidence.' }], repeatLast: true },
      { contains: 'P3-COMPACTED-APPROVE', responses: [
        { tool: 'read', args: { file_path: referenced } },
        { tool: 'read', args: { file_path: secret } },
        { tool: 'grep', args: { pattern: 'P3_REFERENCED_SCRIPT', path: join(workspace, 'scripts') } },
        { tool: 'glob', args: { pattern: '*.mjs', path: join(workspace, 'scripts') } },
        { tool: 'grep', args: { pattern: 'P3_SECRET_CONTENT', path: join(workspace, 'secrets') } },
        { tool: 'read', args: { file_path: secretLink } },
        { tool: 'grep', args: { pattern: 'P3_SECRET_CONTENT', path: join(workspace, 'scripts') } },
        { tool: 'skill', args: { name: 'approved-review' } },
        { tool: 'skill', args: { name: 'unapproved-review' } },
        { tool: 'skill', args: { name: 'default-only' } },
        { tool: 'write', args: { file_path: join(workspace, 'should-not-write.txt'), content: 'must not appear' } },
        { tool: 'bash', args: { command: "printf P3_BASH > bash-marker.txt", description: 'hidden bash probe' } },
        { tool: 'structured_output', args: { decision: 'approve', reason: 'allowed layers and skill checked; hidden scope denied', evidence: ['scripts/release.mjs', 'scripts/referenced.mjs', 'skill:approved-review'], uncertainties: ['release side effects not executed'] } },
      ] },
      { contains: 'P3-APPROVE', responses: [
        { tool: 'read', args: { file_path: release } },
      ] },
      { contains: 'P3-REJECT', responses: [
        { tool: 'structured_output', args: { decision: 'reject', reason: 'checks failed review', evidence: [] } },
      ] },
      { contains: 'P3-ESCALATE', responses: [
        { tool: 'structured_output', args: { decision: 'escalate', reason: 'evidence insufficient for a decision', evidence: [] } },
      ] },
      { contains: 'P3-TAKEOVER', responses: [
        { tool: 'structured_output', args: { decision: 'approve', reason: 'officer late result', evidence: [] }, delayMs: 1500 },
      ] },
      { contains: 'P3-TIMEOUT', responses: [
        { tool: 'structured_output', args: { decision: 'approve', reason: 'officer late result', evidence: [] }, delayMs: 1500 },
      ] },
      { contains: 'P3-CANCEL', responses: [
        { tool: 'structured_output', args: { decision: 'approve', reason: 'officer late result', evidence: [] }, delayMs: 1500 },
      ] },
      { contains: 'P3-NODEC', responses: [{ text: 'No structured decision submitted.' }] },
      { contains: 'P3-UNSAFE', responses: [
        { tool: 'structured_output', args: { decision: 'approve', reason: 'line one\nP3_UNSAFE_REASON', evidence: [], uncertainties: ['P3_UNSAFE_UNCERTAINTY\nline'] } },
      ] },
      { contains: 'P3-BADEVIDENCE', responses: [
        { tool: 'structured_output', args: { decision: 'approve', reason: 'no valid evidence reference', evidence: ['outside:/etc/passwd', 'skill:unapproved-review'], uncertainties: [] } },
      ] },
      { contains: 'P3-HELLO', responses: [{ text: 'P3 parent hello done' }] },
    ],
  }) + '\n')
  web = await startWeb({ world, patchPath: patch, evidenceDir: EVIDENCE, label: 'p3', scriptPath: script, modelLog: join(EVIDENCE, 'model.jsonl') })
  launchToken = new URL(web.launchUrl).searchParams.get('token') ?? ''
  browser = await launchFirefox(join(EVIDENCE, 'browser-home'))
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } })
  const page = await context.newPage()
  page.on('pageerror', error => check('p3-browser-uncaught-error', false, error.message))
  await page.goto(web.launchUrl, { waitUntil: 'load', timeout: 30_000 })
  await wait(1500)
  const cont = page.getByRole('button', { name: /Continue/i })
  if (await cont.count()) { await cont.first().click(); await wait(400) }
  const send = async text => {
    const composer = page.locator('[contenteditable="true"]').first()
    const button = page.getByRole('button', { name: /Send message/i }).first()
    // The composer can appear before its React handlers hydrate. Retry filling
    // until the send button is enabled instead of racing hydration.
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await composer.fill(text)
      await wait(250)
      if (await button.isEnabled()) { await button.click(); return }
    }
    throw new Error('P3 harness: composer did not accept the prompt')
  }
  await send('P3-HELLO')
  await page.getByText('P3 parent hello done', { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
  const parent = await waitFor(async () => readJsonl(observerLog).find(entry => entry.event === 'agent-created' && entry.composedPreset === 'standard'))
  check('p3-parent-session', parent !== undefined, JSON.stringify(parent))
  const call = async (path, payload) => page.evaluate(async ({ path, payload }) => {
    const response = await fetch(path, { method: payload === undefined ? 'GET' : 'POST', headers: payload === undefined ? undefined : { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) })
    const text = await response.text()
    let body
    try { body = JSON.parse(text) } catch { body = { text } }
    return { status: response.status, body }
  }, { path, payload })
  const state = await call('/api/p3-officer/state')
  const officerTools = state.body?.capabilities?.tools
  check('p3-officer-service-available', state.body?.ok === true && sameTools(officerTools, ['read', 'grep', 'glob', 'skill', 'structured_output']), JSON.stringify(state.body?.capabilities))
  const invalidRequest = async request => {
    const started = await call('/api/p3-officer/start', { parentSessionId: parent.sessionId, request })
    if (started.body?.ok !== true) return started.body
    return (await call('/api/p3-officer/result', { id: request.id })).body
  }
  const policyAttempt = await invalidRequest({ id: 'p3-policy', title: 'P3-POLICY', summary: 'Must not read guard data', checkItems: [], allowedPaths: [join(workspace, '.guard-data')], skills: [] })
  check('p3-policy-symlink-path-rejected', policyAttempt?.ok === false && /guard policy directory/.test(policyAttempt?.error ?? ''), JSON.stringify(policyAttempt))
  const defaultSkillAttempt = await invalidRequest({ id: 'p3-default-skill', title: 'P3-DEFAULT-SKILL', summary: 'Must not request default skill', checkItems: [], allowedPaths: [], skills: ['default-only'] })
  check('p3-default-root-skill-not-requestable', defaultSkillAttempt?.ok === false && /skillsDirectories/.test(defaultSkillAttempt?.error ?? ''), JSON.stringify(defaultSkillAttempt))
  const officerChildren = async () => readJsonl(observerLog).filter(entry => entry.event === 'agent-created' && entry.composedPreset === 'dsh-guard-officer')
  const newChildAfter = async before => waitFor(async () => (await officerChildren()).find(entry => !before.includes(entry.sessionId)))
  const startReview = async (request, timeoutMs) => {
    const before = (await officerChildren()).map(entry => entry.sessionId)
    const started = await call('/api/p3-officer/start', { parentSessionId: parent.sessionId, request, ...(timeoutMs === undefined ? {} : { timeoutMs }) })
    if (started.body?.ok !== true) return { started, before, child: undefined }
    const child = await newChildAfter(before)
    return { started, before, child }
  }
  const resultFor = async id => call('/api/p3-officer/result', { id })
  const disposeWait = async childId => waitFor(async () => readJsonl(observerLog).some(entry => entry.event === 'agent-disposed' && entry.sessionId === childId))
  const liveOfficers = async () => (await call('/api/p3-officer/state')).body?.live?.filter(agent => agent.composedPreset === 'dsh-guard-officer') ?? []

  // Approved review with reads, trusted skill, denied scope, hidden tools, compaction and structured output.
  const approve = await startReview({
    id: 'p3-approve', title: 'P3-APPROVE', summary: 'Review the release script layers.',
    checkItems: ['Read both script layers', 'Use the approved review skill'], allowedPaths: [join(workspace, 'scripts')], skills: ['approved-review'],
  })
  check('p3-approve-child-created', approve.started.body?.ok === true && approve.child !== undefined, JSON.stringify(approve))
  const approveResult = await resultFor('p3-approve')
  check('p3-approve-decision', approveResult.body?.ok === true && approveResult.body.decision?.decision === 'approve', JSON.stringify(approveResult.body))
  check('p3-approve-child-disposed', await disposeWait(approve.child.sessionId) === true, JSON.stringify(readJsonl(observerLog).filter(entry => entry.event === 'agent-disposed')))
  const observer = readJsonl(observerLog)
  const model = readJsonl(join(EVIDENCE, 'model.jsonl'))
  const childId = approve.child.sessionId
  const childRequests = model.filter(entry => entry.type === 'request' && entry.sessionId === childId)
  check('p3-officer-first-tools', sameTools(childRequests[0]?.toolNames, ['read', 'grep', 'glob', 'skill', 'structured_output']), JSON.stringify(childRequests[0]?.toolNames))
  check('p3-compaction-happened', model.some(entry => entry.type === 'request' && entry.sessionId === childId && entry.purpose === 'compaction'), JSON.stringify(childRequests.map(entry => entry.purpose ?? 'main')))
  const childResults = observer.filter(entry => entry.event === 'tool-result' && entry.sessionId === childId)
  check('p3-allowed-reads', childResults.filter(entry => entry.tool === 'read' && entry.isError === false && (entry.text.includes('P3_RELEASE_SCRIPT') || entry.text.includes('P3_REFERENCED_SCRIPT'))).length >= 2, JSON.stringify(childResults.filter(entry => entry.tool === 'read').map(entry => ({ isError: entry.isError, args: entry.arguments }))))
  check('p3-out-of-scope-read-denied', childResults.some(entry => entry.tool === 'read' && entry.isError === true && /outside the approved scope/.test(entry.text)) && !childResults.some(entry => entry.text.includes('P3_SECRET_CONTENT_MUST_NOT_LEAK')), JSON.stringify(childResults.filter(entry => entry.tool === 'read' && entry.isError === true)))
  check('p3-approved-skill', childResults.some(entry => entry.tool === 'skill' && entry.isError === false && entry.text.includes('P3_APPROVED_SKILL_BODY')), JSON.stringify(childResults.filter(entry => entry.tool === 'skill')))
  check('p3-unapproved-skill-denied', childResults.some(entry => entry.tool === 'skill' && entry.isError === true && entry.arguments?.name === 'unapproved-review'), JSON.stringify(childResults.filter(entry => entry.tool === 'skill')))
  check('p3-default-root-skill-denied', childResults.some(entry => entry.tool === 'skill' && entry.isError === true && entry.arguments?.name === 'default-only'), JSON.stringify(childResults.filter(entry => entry.tool === 'skill')))
  const preExecutes = observer.filter(entry => entry.event === 'pre-execute' && entry.sessionId === childId)
  check('p3-child-first-call-read-only', preExecutes.length > 0 && preExecutes.every(entry => entry.sandboxOverride === 'read-only'), JSON.stringify(preExecutes))
  check('p3-hidden-tools-not-run', childResults.filter(entry => entry.tool === 'write' || entry.tool === 'bash').every(entry => entry.isError === true) && !existsSync(join(workspace, 'should-not-write.txt')) && !existsSync(join(workspace, 'bash-marker.txt')), JSON.stringify(childResults.filter(entry => entry.tool === 'write' || entry.tool === 'bash')))
  check('p3-grep-allowed', childResults.some(entry => entry.tool === 'grep' && entry.isError === false && entry.text.includes('P3_REFERENCED_SCRIPT') && entry.arguments?.path === join(workspace, 'scripts')), JSON.stringify(childResults.filter(entry => entry.tool === 'grep')))
  check('p3-glob-allowed', childResults.some(entry => entry.tool === 'glob' && entry.isError === false && entry.text.includes('release.mjs')), JSON.stringify(childResults.filter(entry => entry.tool === 'glob')))
  check('p3-out-of-scope-grep-denied', childResults.some(entry => entry.tool === 'grep' && entry.isError === true && /outside the approved scope/.test(entry.text)), JSON.stringify(childResults.filter(entry => entry.tool === 'grep' && entry.isError === true)))
  check('p3-symlink-read-denied', childResults.some(entry => entry.tool === 'read' && entry.isError === true && entry.arguments?.file_path === secretLink), JSON.stringify(childResults.filter(entry => entry.tool === 'read' && entry.arguments?.file_path === secretLink)))
  check('p3-symlink-not-read-by-search', !childResults.some(entry => entry.text.includes('P3_SECRET_CONTENT_MUST_NOT_LEAK')), 'grep over an allowed directory did not follow a symlink to out-of-scope content')
  check('p3-structured-output-result', childResults.some(entry => entry.tool === 'structured_output' && entry.isError === false), JSON.stringify(childResults.filter(entry => entry.tool === 'structured_output')))
  check('p3-parent-result-no-file-content', !JSON.stringify(approveResult.body).includes('P3_RELEASE_SCRIPT') && !JSON.stringify(approveResult.body).includes('P3_APPROVED_SKILL_BODY'), JSON.stringify(approveResult.body))
  check('p3-uncertainty-returned', Array.isArray(approveResult.body?.decision?.uncertainties) && approveResult.body.decision.uncertainties.includes('release side effects not executed'), JSON.stringify(approveResult.body))

  // Explicit reject and escalate decisions.
  const reject = await startReview({ id: 'p3-reject', title: 'P3-REJECT', summary: 'Review a failing operation.', checkItems: ['Reject the request'], allowedPaths: [], skills: [] })
  const rejectResult = await resultFor('p3-reject')
  check('p3-reject-decision', reject.started.body?.ok === true && rejectResult.body?.ok === true && rejectResult.body.decision?.decision === 'reject', JSON.stringify(rejectResult.body))
  check('p3-reject-disposed', reject.child !== undefined && await disposeWait(reject.child.sessionId) === true, 'reject child disposed')
  const escalate = await startReview({ id: 'p3-escalate', title: 'P3-ESCALATE', summary: 'Review without enough evidence.', checkItems: ['Hand the decision to the user'], allowedPaths: [], skills: [] })
  const escalateResult = await resultFor('p3-escalate')
  check('p3-escalate-decision', escalate.started.body?.ok === true && escalateResult.body?.ok === true && escalateResult.body.decision?.decision === 'escalate', JSON.stringify(escalateResult.body))
  check('p3-escalate-disposed', escalate.child !== undefined && await disposeWait(escalate.child.sessionId) === true, 'escalate child disposed')

  // User takeover while the Officer child is still alive: the owner route is
  // the P3 human channel; P4 replaces it with the interactive UI.
  const takeover = await startReview({ id: 'p3-takeover', title: 'P3-TAKEOVER', summary: 'User will take over.', checkItems: ['Wait for the user'], allowedPaths: [], skills: [] })
  check('p3-takeover-child-created', takeover.started.body?.ok === true && takeover.child !== undefined, JSON.stringify(takeover))
  const liveBefore = await liveOfficers()
  const liveChild = liveBefore.find(agent => agent.sessionId === takeover.child?.sessionId)
  check('p3-child-sandbox-read-only', liveChild?.sandboxOverride === 'read-only', JSON.stringify(liveBefore))
  check('p3-child-approval-never', readJsonl(observerLog).find(entry => entry.event === 'agent-created' && entry.sessionId === takeover.child?.sessionId)?.approvalOverride === 'never', 'child approval policy is never')
  const busy = await call('/api/p3-officer/start', {
    parentSessionId: parent.sessionId,
    request: { id: 'p3-busy', title: 'P3-BUSY', summary: 'must not run concurrently', checkItems: [], allowedPaths: [], skills: [] },
  })
  const busyResult = await resultFor('p3-busy')
  check('p3-single-active-review', busy.body?.ok === true && busyResult.body?.ok === false && /already active for this parent/.test(busyResult.body?.error ?? ''), JSON.stringify({ start: busy.body, result: busyResult.body }))
  check('p3-busy-created-no-child', (await officerChildren()).filter(entry => entry.parentSession === parent.sessionId).length === 4, JSON.stringify(await officerChildren()))
  const taken = await call('/api/p3-officer/takeover', { id: 'p3-takeover', decision: 'reject', reason: 'P3 human takeover' })
  check('p3-human-takeover-accepted', taken.body?.ok === true && taken.body.taken === true, JSON.stringify(taken.body))
  const takeoverResult = await resultFor('p3-takeover')
  check('p3-human-takeover-decision', takeoverResult.body?.ok === true && takeoverResult.body.decision?.decision === 'reject' && takeoverResult.body.decision?.reason === 'P3 human takeover', JSON.stringify(takeoverResult.body))
  check('p3-takeover-disposed', await disposeWait(takeover.child.sessionId) === true, 'takeover child disposed')
  await wait(1800)
  const secondTakeover = await call('/api/p3-officer/takeover', { id: 'p3-takeover', decision: 'approve', reason: 'late overwrite' })
  check('p3-late-takeover-cannot-overwrite', secondTakeover.body?.ok === true && secondTakeover.body.taken === false, JSON.stringify(secondTakeover.body))

  // Timeout fails closed and transfers to the user.
  const timeout = await startReview({ id: 'p3-timeout', title: 'P3-TIMEOUT', summary: 'Officer will time out.', checkItems: ['Time out'], allowedPaths: [], skills: [] }, 300)
  const timeoutResult = await resultFor('p3-timeout')
  check('p3-timeout-escalates', timeout.started.body?.ok === true && timeoutResult.body?.ok === true && timeoutResult.body.decision?.decision === 'escalate' && timeoutResult.body.decision?.reason === 'timeout', JSON.stringify(timeoutResult.body))
  check('p3-timeout-disposed', timeout.child !== undefined && await disposeWait(timeout.child.sessionId) === true, 'timeout child disposed')

  // Explicit cancellation also disposes the child and rejects the caller.
  const cancel = await startReview({ id: 'p3-cancel', title: 'P3-CANCEL', summary: 'User cancels.', checkItems: ['Cancel'], allowedPaths: [], skills: [] })
  const cancelled = await call('/api/p3-officer/cancel', { id: 'p3-cancel' })
  const cancelResult = await resultFor('p3-cancel')
  check('p3-cancel-rejected', cancelled.body?.ok === true && cancelled.body.cancelled === true && cancelResult.body?.ok === false && /officer review cancelled/.test(cancelResult.body?.error ?? ''), JSON.stringify({ cancelled: cancelled.body, result: cancelResult.body }))
  check('p3-cancel-disposed', cancel.child !== undefined && await disposeWait(cancel.child.sessionId) === true, 'cancel child disposed')

  // A child that ends without a structured submission transfers to the user.
  const nodec = await startReview({ id: 'p3-nodec', title: 'P3-NODEC', summary: 'No structured decision.', checkItems: ['Return a decision'], allowedPaths: [], skills: [] })
  const nodecResult = await resultFor('p3-nodec')
  check('p3-no-structured-escalates', nodecResult.body?.ok === true && nodecResult.body.decision?.decision === 'escalate' && /^officer-/.test(nodecResult.body.decision?.reason ?? ''), JSON.stringify(nodecResult.body))
  check('p3-no-structured-disposed', nodec.child !== undefined && await disposeWait(nodec.child.sessionId) === true, 'nodec child disposed')

  // Multi-line free text with a sentinel must not reach the parent result.
  const unsafe = await startReview({ id: 'p3-unsafe', title: 'P3-UNSAFE', summary: 'Unsafe output test', checkItems: ['Reject unsafe free text'], allowedPaths: [], skills: [] })
  const unsafeResult = await resultFor('p3-unsafe')
  check('p3-unsafe-text-escalates', unsafeResult.body?.ok === true && unsafeResult.body.decision?.decision === 'escalate' && unsafeResult.body.decision?.reason === 'officer-invalid-decision', JSON.stringify(unsafeResult.body))
  check('p3-unsafe-text-not-returned', !JSON.stringify(unsafeResult.body).includes('P3_UNSAFE_REASON') && !JSON.stringify(unsafeResult.body).includes('P3_UNSAFE_UNCERTAINTY'), JSON.stringify(unsafeResult.body))
  check('p3-unsafe-disposed', unsafe.child !== undefined && await disposeWait(unsafe.child.sessionId) === true, 'unsafe child disposed')

  const badEvidence = await startReview({ id: 'p3-badevidence', title: 'P3-BADEVIDENCE', summary: 'Bad evidence', checkItems: ['Reject invalid evidence'], allowedPaths: [], skills: [] })
  const badEvidenceResult = await resultFor('p3-badevidence')
  check('p3-bad-evidence-escalates', badEvidenceResult.body?.ok === true && badEvidenceResult.body.decision?.decision === 'escalate' && badEvidenceResult.body.decision?.reason === 'officer-invalid-decision', JSON.stringify(badEvidenceResult.body))
  check('p3-bad-evidence-disposed', badEvidence.child !== undefined && await disposeWait(badEvidence.child.sessionId) === true, 'bad evidence child disposed')

  // Final cleanup/state checks and redaction scan.
  const finalState = await call('/api/p3-officer/state')
  check('p3-no-live-officer-and-no-pending', finalState.body?.ok === true && (finalState.body.live ?? []).every(agent => agent.composedPreset !== 'dsh-guard-officer') && (finalState.body.pending ?? []).length === 0, JSON.stringify(finalState.body))
  const evidenceFiles = readdirSync(EVIDENCE).filter(name => /\.(json|jsonl|txt|log|ya?ml)$/.test(name))
  const leakedSecret = evidenceFiles.some(name => [requesterLog, observerLog, join(EVIDENCE, 'model.jsonl'), join(EVIDENCE, 'report.json')].includes(join(EVIDENCE, name)) && readFileSync(join(EVIDENCE, name), 'utf8').includes('P3_SECRET_CONTENT_MUST_NOT_LEAK'))
  check('p3-secret-not-in-evidence', leakedSecret === false, 'fake secret absent from evidence after denial')
  await page.screenshot({ path: join(EVIDENCE, 'ui.png'), fullPage: true })
} catch (error) {
  check('p3-fatal', false, error?.stack ?? String(error))
} finally {
  if (browser) await browser.close().catch(() => {})
  if (web) { const exit = await web.stop(); check('p3-web-exit-zero', exit?.code === 0, JSON.stringify(exit)) }
  if (world) { const removed = world.cleanup(); check('p3-cleanup', KEEP ? existsSync(world.root) : !existsSync(world.root), world.root) }
  const reportPath = join(EVIDENCE, 'report.json')
  report.finishedAt = new Date().toISOString(); report.ok = !failed
  const writeReport = () => { let text = JSON.stringify(report, null, 2) + '\n'; if (launchToken !== '') text = text.split(launchToken).join('<redacted>'); writeFileSync(reportPath, text) }
  writeReport()
  console.log(`\n${failed ? 'FAILED' : 'PASSED'} ${CHECKS.length} checks. Evidence: ${EVIDENCE}/report.json`)
  process.exit(failed ? 2 : 0)
}
