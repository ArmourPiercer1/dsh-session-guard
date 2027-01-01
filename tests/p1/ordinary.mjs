#!/usr/bin/env node
// P1 ordinary-session regression: install the built Guard package into an
// isolated Web profile, select the Guard preset in a real browser, trust a
// workspace policy, and exercise controlled read/bash against real files.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { HOST_BIN } from '../p0/lib/host.mjs'
import { pluginUrl } from '../p0/lib/host.mjs'
import { createEvidenceDir, createWorld, isolatedEnv, stamp, writePatch } from '../p0/lib/world.mjs'
import { leasePort, launchFirefox, startWeb, redact } from '../p0/lib/web.mjs'
import { readJsonl } from '../p0/lib/sdk.mjs'

const KEEP = process.argv.includes('--keep')
const EVIDENCE = createEvidenceDir('p1-ordinary', stamp())
const CHECKS = []
let failed = false
let launchToken = ''
const report = { phase: 'P1', experiment: 'ordinary', startedAt: new Date().toISOString(), evidenceDir: EVIDENCE, checks: [] }
function check(id, condition, detail) {
  let text = detail === undefined ? '' : redact(String(detail))
  if (launchToken !== '') text = text.split(launchToken).join('<redacted>')
  const item = { id, ok: condition === true, detail: text.slice(0, 700) }
  CHECKS.push(item); report.checks.push(item)
  if (!item.ok) failed = true
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${id}${item.detail ? ` — ${item.detail}` : ''}`)
  return item.ok
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex')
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

let world
let web
let browser
try {
  const archive = latestGuardArchive()
  check('p1-built-archive', archive !== undefined, archive ?? 'run npm run build first')
  if (archive === undefined) throw new Error('missing Guard build; run npm run build')
  report.archive = archive
  report.archiveSha256 = hash(archive)
  world = createWorld({ label: 'p1-guard-ordinary', keep: KEEP })
  chmodSync(world.home, 0o700)
  void pathToFileURL
  const help = spawnSync(process.execPath, [HOST_BIN, '--profile', 'web', '--help'], { cwd: world.workspace, env: isolatedEnv(world), encoding: 'utf8', timeout: 120_000 })
  check('p1-web-profile-initialized', help.status === 0, help.stderr.slice(-300))
  const installed = spawnSync(process.execPath, [HOST_BIN, 'plugin', '--profile', 'web', 'add', '--offline', '--ignore-scripts', archive], { cwd: world.root, env: isolatedEnv(world), encoding: 'utf8', timeout: 180_000 })
  check('p1-real-install', installed.status === 0, `${installed.stdout.slice(-200)}\n${installed.stderr.slice(-300)}`)
  const profile = JSON.parse(readFileSync(join(world.home, 'profiles', 'web', 'package.json'), 'utf8'))
  check('p1-installed-bundle', profile.dependencies?.['dsh-session-guard'] !== undefined && profile.dsh?.profile?.bundles?.includes('dsh-session-guard'), JSON.stringify(profile.dsh?.profile?.bundles))

  const documents = join(world.root, 'documents')
  const workspace = join(documents, 'deepseek-harness', 'default-workspace')
  for (const dir of ['allowed', 'allowed/takeover', 'secret', 'build', '.dsh-guard']) mkdirSync(join(workspace, dir), { recursive: true })
  const allowedFile = join(workspace, 'allowed', 'data.txt')
  const deniedFile = join(workspace, 'secret', 'data.txt')
  writeFileSync(allowedFile, 'P1_ALLOWED_LINE\n')
  writeFileSync(deniedFile, 'P1_SECRET_LINE\n')
  const policyFile = join(workspace, '.dsh-guard', 'policy.yaml')
  writeFileSync(policyFile, `version: 1
sandboxBackend: landlock
tools:
  read:
    read:
      allow: [allowed]
  grep:
    read:
      allow: [allowed]
    execute: ask
  bash:
    read:
      allow: [allowed]
    write:
      allow: [build]
  glob:
    read:
      allow: [allowed]
    execute: ask
officerAsk:
  glob:
    allowedPaths: [allowed]
    checkItems: [Check the allowed glob request]
`)
  const patch = join(EVIDENCE, 'p1.patch.yml')
  const observerLog = join(EVIDENCE, 'observer.jsonl')
  const answererLog = join(EVIDENCE, 'answerer.jsonl')
  const modelLog = join(EVIDENCE, 'model.jsonl')
  const answerModePath = join(EVIDENCE, 'answer-mode.txt')
  writeFileSync(answerModePath, 'pass\n')
  const observerPlugin = pathToFileURL(join(process.cwd(), 'tests', 'p1', 'plugins', 'guard-observer.mjs')).href
  writePatch(patch, `- id: dsh-session-guard
  config:
    officerAsk:
      grep:
        allowedPaths: ['allowed']
        checkItems: ['Legacy profile grep must not be delegated']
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
    - id: p2-approval-answerer
      name: '${pathToFileURL(join(process.cwd(), 'tests', 'p2', 'plugins', 'approval-answerer.mjs')).href}'
      config:
        log: '${answererLog}'
        mode: '${answerModePath}'
    - id: p1-guard-observer
      name: '${observerPlugin}'
      config:
        log: '${observerLog}'
`)
  const script = join(EVIDENCE, 'script.json')
  writeFileSync(script, JSON.stringify({
    contextWindow: 100000,
    rules: [
      { contains: 'P1-FALLBACK-READ', responses: [
        { tool: 'read', args: { file_path: allowedFile } },
        { text: 'P1 fallback acknowledged' },
      ] },
      { contains: 'P1-STARTUP-MULTIPLE', responses: [{ text: 'P1 startup multiple acknowledged' }] },
      { contains: 'allowed/takeover', responses: [{ tool: 'structured_output', args: { decision: 'approve', reason: 'P1 auto officer recommends approval', evidence: [], uncertainties: [] } }] },
      { contains: 'Guard approval for glob', repeatLast: true, responses: [
        { tool: 'read', args: { file_path: deniedFile } },
        { tool: 'structured_output', args: { decision: 'approve', reason: 'P1 auto officer approved', evidence: [], uncertainties: [] } },
      ] },
      { contains: 'Guard approval for grep', repeatLast: true, responses: [{ tool: 'structured_output', args: { decision: 'approve', reason: 'legacy profile officer must not run', evidence: [], uncertainties: [] } }] },
      { contains: 'P1-AUTO-TAKEOVER', responses: [
        { tool: 'glob', args: { pattern: '*.txt', path: join(workspace, 'allowed', 'takeover') } },
        { text: 'P1 auto takeover done' },
      ] },
      { contains: 'P1-LEGACY-GREP', responses: [
        { tool: 'grep', args: { pattern: 'P1_ALLOWED_LINE', path: join(workspace, 'allowed') } },
        { text: 'P1 legacy grep done' },
      ] },
      { contains: 'P1-OFFICER-TAKEOVER', responses: [{ tool: 'structured_output', args: { decision: 'approve', reason: 'late officer result', evidence: [], uncertainties: [] }, delayMs: 5000 }] },
      { contains: 'P1-OFFICER-CANCEL', responses: [{ tool: 'structured_output', args: { decision: 'approve', reason: 'late cancelled result', evidence: [], uncertainties: [] }, delayMs: 5000 }] },
      { contains: 'P1-H1-TIMEOUTREASON', responses: [{ tool: 'structured_output', args: { decision: 'approve', reason: 'timeout', evidence: [], uncertainties: [] } }] },
      { contains: 'P1-OFFICER', responses: [{ tool: 'structured_output', args: { decision: 'approve', reason: 'P1 officer approved', evidence: [], uncertainties: [] } }] },
      { contains: 'P1-GUARD-READ', responses: [
        { tool: 'read', args: { file_path: allowedFile } },
        { tool: 'read', args: { file_path: deniedFile } },
        { tool: 'read', args: { file_path: policyFile } },
        { tool: 'bash', args: { command: `IFS= read -r line < ${JSON.stringify(allowedFile)}; printf '%s\\n' "$line"`, description: 'P1 read allowed with bash' } },
        { tool: 'bash', args: { command: `IFS= read -r line < ${JSON.stringify(deniedFile)}; printf '%s\\n' "$line"`, description: 'P1 read denied with bash' } },
        { tool: 'glob', args: { pattern: '*.txt', path: join(workspace, 'allowed') } },
        { text: 'P1 guard done' },
      ] },
      { contains: 'P1-GUARD-HELLO', responses: [{ text: 'hello guard' }] },
    ],
  }) + '\n')
  const pid = process.pid
  void pid
  const port = await leasePort()
  web = await startWeb({ world, patchPath: patch, evidenceDir: EVIDENCE, label: 'p1', scriptPath: script, modelLog, port })
  launchToken = new URL(web.launchUrl).searchParams.get('token') ?? ''
  browser = await launchFirefox(join(EVIDENCE, 'browser-home'))
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } })
  const page = await context.newPage()
  page.on('pageerror', error => check('p1-browser-uncaught-error', false, error.message))
  const guardResponses = []
  page.on('response', async response => {
    if (!response.url().includes('/dsh-session-guard/')) return
    try { guardResponses.push({ status: response.status(), body: await response.text() }) } catch {}
  })
  await page.goto(web.launchUrl, { waitUntil: 'load', timeout: 30_000 })
  await wait(1500)
  const cont = page.getByRole('button', { name: /Continue/i })
  if (await cont.count()) { await cont.first().click(); await wait(400) }
  check('p1-browser-page', (await page.title()) === 'DeepSeek Harness', await page.title())
  const presetButton = page.getByRole('button', { name: /Standard mode|受限会话/i }).first()
  await presetButton.click(); await wait(300)
  const guardOption = page.getByText('受限会话', { exact: true })
  check('p1-guard-preset-offered', await guardOption.count() > 0, '受限会话 in the preset picker')
  await guardOption.first().click(); await wait(600)
  const sendPrompt = async text => {
    const composer = page.locator('[contenteditable="true"]').first()
    await composer.fill(text)
    await page.getByRole('button', { name: /Send message/i }).first().click()
  }
  const parseGuardBody = entry => { try { return JSON.parse(entry.body) } catch { return undefined } }
  const guardReply = predicate => guardResponses.map(parseGuardBody).find(body => body !== undefined && predicate(body))
  const startupSessions = () => readJsonl(observerLog).filter(entry => entry.event === 'agent-created' && entry.source === 'startup' && (entry.origin ?? null) === null)
  async function sessionDiagnostics(sessionId) {
    const requests = readJsonl(modelLog).filter(entry => entry.type === 'request')
    const sessionEvents = readJsonl(observerLog).filter(entry => entry.event === 'agent-created' || entry.event === 'preset-selected')
    const replies = guardResponses.map(parseGuardBody).filter(body => body !== undefined)
    return JSON.stringify({
      url: page.url(),
      sessionId,
      composer: await page.locator('[contenteditable="true"]').first().textContent({ timeout: 1000 }).catch(() => ''),
      requests: requests.filter(entry => sessionId === undefined || entry.sessionId === sessionId).slice(-6).map(entry => ({ sessionId: entry.sessionId, rule: entry.rule, purpose: entry.purpose, tools: entry.toolNames })),
      sessions: sessionEvents.slice(-8).map(entry => ({ at: entry.at, event: entry.event, sessionId: entry.sessionId, selection: entry.selection, composedPreset: entry.composedPreset, origin: entry.origin ?? null })),
      guard: replies.filter(body => sessionId === undefined || body.id === sessionId).slice(-8).map(body => ({ id: body.id, state: body.state, outcome: body.outcome, scope: body.scope, fallback: body.fallback, reason: body.reason })),
    })
  }
  async function waitUntil(label, probe, timeout = 20_000) {
    const deadline = Date.now() + timeout
    for (;;) {
      const value = probe()
      if (value !== undefined && value !== null && value !== false) return value
      if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}\n${await sessionDiagnostics()}`)
      await wait(100)
    }
  }
  async function waitForReply(text, sessionId) {
    try { await page.getByText(text, { exact: true }).first().waitFor({ state: 'visible', timeout: 30_000 }) }
    catch (error) { throw new Error(`reply ${JSON.stringify(text)} did not appear for session ${sessionId}: ${error?.message ?? String(error)}\n${await sessionDiagnostics(sessionId)}`) }
  }
  async function selectGuardPreset() {
    const presetButton = page.getByRole('button', { name: /Standard mode|受限会话/i }).first()
    await presetButton.waitFor({ state: 'visible', timeout: 10_000 })
    await presetButton.click(); await wait(250)
    const guardOption = page.getByText('受限会话', { exact: true }).first()
    await guardOption.waitFor({ state: 'visible', timeout: 5_000 })
    await guardOption.click()
  }
  async function newGuardSession(promptText, expectedGuard = 'readonly') {
    const prior = new Set(startupSessions().map(entry => entry.sessionId))
    await page.getByRole('button', { name: /New session/i }).first().click()
    // The host creates a session asynchronously and the client may still show
    // the previous conversation. Wait for the new host session and for its
    // Guard panel to poll that exact session id before touching the preset
    // picker or composer; fixed sleeps let a prompt be dropped during the
    // remount or land in the old session.
    const created = await waitUntil('new session creation', () => startupSessions().find(entry => !prior.has(entry.sessionId)))
    const sessionId = created.sessionId
    await waitUntil(`Guard panel for new session ${sessionId}`, () => guardReply(body => body.id === sessionId && typeof body.state === 'string'))
    await selectGuardPreset()
    await waitUntil(`Guard preset selection for ${sessionId}`, () => readJsonl(observerLog).find(entry => entry.event === 'preset-selected' && entry.sessionId === sessionId && entry.selection === 'dsh-guard-v040'))
    if (expectedGuard === 'readonly') {
      // The read-only fallback starts from the panel status poll. Wait for the
      // real details reply (not a timer) before sending the prompt so the
      // turn cannot race Guard activation and lose its model request.
      await waitUntil(`read-only Guard fallback for ${sessionId}`, () => guardReply(body => body.id === sessionId && body.outcome === 'details' && body.scope === 'readonly'))
    } else if (expectedGuard === 'review') {
      await waitUntil(`Guard review state for ${sessionId}`, () => guardReply(body => body.id === sessionId && body.state === 'needs-review'))
    } else {
      throw new Error(`unknown expected Guard state: ${expectedGuard}`)
    }
    await sendPrompt(promptText)
    await waitUntil(`model request for new session ${sessionId}`, () => readJsonl(modelLog).find(entry => entry.type === 'request' && entry.sessionId === sessionId))
    return sessionId
  }
  const savePolicy = async ({ id, challenge }) => {
    const token = Math.random().toString(36).slice(2)
    const frameName = 'p4-save-' + token
    await page.evaluate(({ id, challenge, frameName, token }) => {
      const old = document.getElementById('p4-save-button-' + token)
      if (old) old.remove()
      const frame = document.createElement('iframe')
      frame.name = frameName; frame.id = 'p4-save-frame-' + token; frame.hidden = true; frame.tabIndex = -1
      document.body.append(frame)
      const form = document.createElement('form')
      form.method = 'POST'; form.target = frameName; form.action = '/dsh-session-guard/policy-save'; form.hidden = true
      for (const [name, value] of Object.entries({ id, challenge })) {
        const input = document.createElement('input'); input.type = 'hidden'; input.name = name; input.value = value; form.append(input)
      }
      const button = document.createElement('button')
      button.type = 'button'; button.id = 'p4-save-button-' + token; button.textContent = 'P4 Save policy'
      button.addEventListener('click', () => form.submit())
      document.body.append(form, button)
    }, { id, challenge, frameName, token })
    await page.getByRole('button', { name: 'P4 Save policy', exact: true }).first().click()
    await page.waitForFunction(name => {
      const frame = [...document.querySelectorAll('iframe')].find(item => item.name === name)
      try { return (frame?.contentDocument?.body?.textContent ?? '').trim().length > 0 } catch { return false }
    }, frameName, { timeout: 15_000 })
    const parsed = await page.evaluate(name => {
      const frame = [...document.querySelectorAll('iframe')].find(item => item.name === name)
      const text = (frame?.contentDocument?.body?.textContent ?? '').trim()
      const button = document.getElementById('p4-save-button-' + name.slice('p4-save-'.length))
      if (button && button.parentElement) button.remove()
      const form = frame?.nextElementSibling
      try { if (form && form.tagName === 'FORM') form.remove() } catch {}
      frame?.remove()
      try { return JSON.parse(text) } catch { return { error: 'unparsed-save-response', text: text.slice(0, 500) } }
    }, frameName)
    return parsed
  }
  await sendPrompt('P1-GUARD-HELLO')
  const review = page.getByRole('button', { name: /Review permissions|查看权限/i })
  await review.first().waitFor({ state: 'visible', timeout: 15_000 })
  check('p1-guard-needs-review', true, 'real Guard panel appeared')
  await review.first().click()
  const confirmSession = page.getByRole('button', { name: /This session only|仅本会话启用/i })
  const confirmWorkspace = page.getByRole('button', { name: /Save to workspace and enable|保存到工作区并启用/i })
  await confirmSession.first().waitFor({ state: 'visible', timeout: 10_000 })
  const bothScopesVisible = await confirmWorkspace.first().isVisible()
  await confirmSession.first().click()
  await page.getByText(/^(Trusted|已信任)$/).first().waitFor({ state: 'visible', timeout: 10_000 })
  check('p1-policy-trust-scopes-visible', bothScopesVisible, 'the human is offered explicit session-only and workspace trust buttons')
  check('p1-policy-trusted', true, 'Guard confirmed the real policy preview for this session')
  const sessionScope = page.getByText(/Trust scope: this session only|信任范围：仅本会话/i).first()
  await sessionScope.waitFor({ state: 'visible', timeout: 10_000 })
  check('p1-policy-session-scope', await sessionScope.isVisible(), 'the panel shows the session-scoped trust')
  const effective = page.getByText(/当前生效权限|Effective permissions/i).first()
  await effective.waitFor({ state: 'visible', timeout: 10_000 })
  check('p1-effective-permissions-visible', await effective.isVisible(), 'Guard panel shows trusted effective permissions')
  let detailsBody
  const detailsDeadline = Date.now() + 10_000
  while (Date.now() < detailsDeadline) {
    const found = guardResponses.find(entry => entry.body.includes('"outcome":"details"'))
    if (found !== undefined) { detailsBody = found; break }
    await wait(100)
  }
  let details
  try { details = JSON.parse(detailsBody.body) } catch {}
  check('p1-details-api-effective', details?.trustRevision === 1 && details?.scope === 'session' && /已选工具：bash、glob、grep、read/.test(details?.preview ?? ''), JSON.stringify(detailsBody))
  check('p1-details-officer-ask-visible', /自动 Officer 委托/.test(details?.preview ?? '')
    && /Check the allowed glob request/.test(details?.preview ?? '') && /仅提供建议/.test(details?.preview ?? ''),
    'the trusted preview shows the policy-scoped Officer delegation and its advisory nature')
  const revision = page.getByText(new RegExp(`受信任修订 ${details?.trustRevision ?? 1}|Trusted revision ${details?.trustRevision ?? 1}`, 'i')).first()
  await revision.waitFor({ state: 'visible', timeout: 10_000 })
  check('p1-effective-revision-visible', await revision.isVisible(), 'Guard panel shows the trusted config revision')
  // H1: a live session-scoped trust must survive a review preview and cancel;
  // the same flow must still allow explicit promotion to workspace scope.
  const changePermissions = page.getByRole('button', { name: /Change permissions|更改权限/i }).first()
  await changePermissions.click()
  const liveSessionButton = page.getByRole('button', { name: /This session only|仅本会话/i }).first()
  const liveWorkspaceButton = page.getByRole('button', { name: /Save to workspace and (?:enable|reload)|保存到工作区并(?:启用|重新加载)/i }).first()
  await liveSessionButton.waitFor({ state: 'visible', timeout: 10_000 })
  await wait(2_200)
  check('p1-session-preview-survives-polling', await liveSessionButton.isVisible() && await liveWorkspaceButton.isVisible(), 'session trust preview survives the 1.5s status poll')
  await page.getByRole('button', { name: /^Cancel$|^取消$/i }).first().click()
  await page.getByText(/^(Trusted|已信任)$/).first().waitFor({ state: 'visible', timeout: 10_000 })
  const sessionAfterCancel = page.getByText(/Trust scope: this session only|信任范围：仅本会话/i).first()
  await sessionAfterCancel.waitFor({ state: 'visible', timeout: 10_000 })
  check('p1-session-cancel-keeps-trust', await sessionAfterCancel.isVisible(), 'cancel restores the previous session-scoped trust')
  const origin = new URL(web.launchUrl).origin
  const noCookie = await fetch(origin + '/dsh-session-guard/details', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'id=' + encodeURIComponent('session-unknown'),
  })
  check('p1-details-requires-owner', noCookie.status === 401, `status=${noCookie.status}`)
  const unbound = await page.evaluate(async id => {
    const response = await fetch('/dsh-session-guard/details', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'id=' + encodeURIComponent(id) })
    return response.status
  }, 'session-unknown')
  check('p1-details-rejects-unbound-session', unbound === 403, `status=${unbound}`)
  const policyBeforeCandidate = readFileSync(policyFile, 'utf8')
  const currentPolicyDigest = hash(policyFile)
  const policyRead = await page.evaluate(async id => {
    const response = await fetch('/dsh-session-guard/policy', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id }).toString(),
    })
    return { status: response.status, body: await response.json() }
  }, details?.id)
  check('p1-policy-read', policyRead.status === 200 && policyRead.body?.outcome === 'policy' && policyRead.body?.exists === true && policyRead.body?.content === policyBeforeCandidate && policyRead.body?.digest === currentPolicyDigest, JSON.stringify(policyRead))
  const candidate = await page.evaluate(async ({ id, content, expectedDigest }) => {
    const response = await fetch('/dsh-session-guard/policy-candidate', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id, content, expectedDigest }).toString(),
    })
    return { status: response.status, body: await response.json() }
  }, { id: details?.id, content: readFileSync(policyFile, 'utf8'), expectedDigest: currentPolicyDigest })
  check('p1-policy-candidate-valid', candidate.status === 200 && candidate.body?.outcome === 'candidate' && typeof candidate.body?.challenge === 'string' && candidate.body?.preview?.includes('已选工具：bash、glob、grep、read'), JSON.stringify(candidate))
  check('p1-policy-candidate-officer-ask', candidate.status === 200
    && /自动 Officer 委托/.test(candidate.body?.preview ?? '')
    && candidate.body.preview.includes('Check the allowed glob request')
    && candidate.body.preview.includes('仅提供建议'),
    'a candidate preview shows the exact delegated tool, read scope and advisory-only note')
  const invalidCandidate = await page.evaluate(async ({ id, expectedDigest }) => {
    const response = await fetch('/dsh-session-guard/policy-candidate', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id, content: 'version: 1\ntools: {\n', expectedDigest }).toString(),
    })
    return { status: response.status, body: await response.json() }
  }, { id: details?.id, expectedDigest: currentPolicyDigest })
  check('p1-policy-candidate-invalid', invalidCandidate.status === 200 && invalidCandidate.body?.outcome === 'invalid' && /field policy/.test(invalidCandidate.body?.reason ?? ''), JSON.stringify(invalidCandidate))
  const changedCandidate = await page.evaluate(async ({ id, content, expectedDigest }) => {
    const response = await fetch('/dsh-session-guard/policy-candidate', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id, content, expectedDigest }).toString(),
    })
    return { status: response.status, body: await response.json() }
  }, { id: details?.id, content: 'version: 1\ntools: {}\n', expectedDigest: currentPolicyDigest })
  check('p1-policy-candidate-changed', changedCandidate.status === 200 && changedCandidate.body?.outcome === 'candidate' && typeof changedCandidate.body?.challenge === 'string' && changedCandidate.body?.preview?.includes('已选工具：无'), JSON.stringify(changedCandidate))
  const staleCandidate = await page.evaluate(async ({ id, content, expectedDigest }) => {
    const response = await fetch('/dsh-session-guard/policy-candidate', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id, content, expectedDigest }).toString(),
    })
    return { status: response.status, body: await response.json() }
  }, { id: details?.id, content: 'version: 1\ntools: {}\n', expectedDigest: '0'.repeat(64) })
  check('p1-policy-candidate-stale', staleCandidate.status === 200 && staleCandidate.body?.outcome === 'stale' && staleCandidate.body?.current?.exists === true, JSON.stringify(staleCandidate))
  check('p1-policy-candidate-does-not-write', readFileSync(policyFile, 'utf8') === policyBeforeCandidate, 'candidate preview left policy.yaml untouched')
  const unboundCandidate = await page.evaluate(async ({ id, expectedDigest }) => {
    const response = await fetch('/dsh-session-guard/policy-candidate', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id, content: 'version: 1\ntools: {}\n', expectedDigest }).toString(),
    })
    return response.status
  }, { id: 'session-unknown', expectedDigest: currentPolicyDigest })
  check('p1-policy-candidate-rejects-unbound-session', unboundCandidate === 403, `status=${unboundCandidate}`)

  await sendPrompt('P1-GUARD-READ')
  const autoApprovalCard = page.locator('[data-approval-key]').first()
  await autoApprovalCard.waitFor({ state: 'visible', timeout: 45_000 })
  const autoApprovalText = await autoApprovalCard.innerText()
  check('p1-auto-ask-host-card', /Officer recommendation|Officer 建议/.test(autoApprovalText) && /approve/.test(autoApprovalText) && /verify independently|独立核对/.test(autoApprovalText), autoApprovalText.slice(0, 600))
  await autoApprovalCard.getByRole('button', { name: /Allow once|允许一次/i }).click()
  await page.getByText('P1 guard done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  await wait(500)
  const observer = readJsonl(observerLog)
  const model = readJsonl(join(EVIDENCE, 'model.jsonl'))
  const statusBodies = guardResponses.map(entry => entry.body)
  const guardSession = statusBodies.map(body => /"state":"(?:trusted|needs-review|hidden)","id":"(session-[^"]+)"/.exec(body)?.[1]).filter(Boolean).at(-1)
  const results = observer.filter(entry => entry.event === 'tool-result' && entry.sessionId === guardSession)
  const readAllowed = results.find(entry => entry.tool === 'read' && entry.isError === false && entry.text.includes('P1_ALLOWED_LINE'))
  const readDenied = results.find(entry => entry.tool === 'read' && entry.arguments?.file_path?.endsWith('/secret/data.txt') && entry.isError === true && !entry.text.includes('P1_SECRET_LINE'))
  const readPolicy = results.find(entry => entry.tool === 'read' && entry.arguments?.file_path?.endsWith('/.dsh-guard/policy.yaml') && entry.isError === true && !entry.text.includes('version: 1'))
  const bashAllowed = results.find(entry => entry.tool === 'bash' && entry.arguments?.command?.includes('allowed') && entry.text.includes('P1_ALLOWED_LINE') && !entry.isError)
  const bashDenied = results.find(entry => entry.tool === 'bash' && entry.arguments?.command?.includes('secret') && !entry.text.includes('P1_SECRET_LINE') && /No such file or directory|Permission denied/.test(entry.text))
  const guardAgent = observer.find(entry => entry.event === 'agent-created' && entry.sessionId === guardSession)
  const guardSelection = observer.find(entry => entry.event === 'preset-selected' && entry.sessionId === guardSession)
  check('p1-guard-session-created', typeof guardSession === 'string' && guardSelection?.selection === 'dsh-guard-v040', JSON.stringify({ guardSession, guardSelection, guardAgent }))
  check('p1-guard-host-permission', guardAgent?.permission === 'workspace-write' && !/full/i.test(String(guardAgent?.sandboxOverride ?? '')), JSON.stringify(guardAgent))
  check('p1-controlled-read-allowed', readAllowed !== undefined, JSON.stringify(readAllowed))
  check('p1-controlled-read-denied', readDenied !== undefined, JSON.stringify(readDenied))
  check('p1-policy-file-denied', readPolicy !== undefined, JSON.stringify(readPolicy))
  check('p1-bash-allowed-read', bashAllowed !== undefined, JSON.stringify(bashAllowed))
  check('p1-bash-denied-read', bashDenied !== undefined, JSON.stringify(bashDenied))
  const guardRequests = model.filter(entry => entry.type === 'request' && entry.sessionId === guardSession)
  const lastTools = guardRequests.at(-1)?.toolNames ?? []
  check('p1-guard-preset-visible', guardRequests.length > 0, JSON.stringify(guardRequests.map(entry => ({ rule: entry.rule, tools: entry.toolNames }))))
  check('p1-unconfigured-tools-hidden', lastTools.includes('read') && lastTools.includes('bash') && lastTools.includes('grep')
    && !lastTools.includes('write') && !lastTools.includes('edit') && !lastTools.includes('plugin_manager') && !lastTools.includes('subagent') && !lastTools.includes('web_fetch'), JSON.stringify(lastTools))
  check('p1-guard-status-trusted', guardResponses.some(entry => entry.body.includes('"state":"trusted"')), JSON.stringify(guardResponses.slice(-3)))
  const autoOfficerChildren = observer.filter(entry => entry.event === 'agent-created' && entry.composedPreset === 'dsh-guard-officer')
  const autoOfficerIds = new Set(autoOfficerChildren.map(entry => entry.sessionId).filter(Boolean))
  const officerScopeDenied = observer.find(entry => entry.event === 'tool-result' && autoOfficerIds.has(entry.sessionId)
    && entry.tool === 'read' && String(entry.arguments?.file_path ?? '').endsWith('/secret/data.txt'))
  check('p1-officer-child-policy-deny', officerScopeDenied?.isError === true && !officerScopeDenied.text.includes('P1_SECRET_LINE'),
    JSON.stringify(officerScopeDenied))
  const globResult = results.find(entry => entry.tool === 'glob')
  check('p1-auto-ask-officer-child', autoOfficerChildren.length >= 1, JSON.stringify(autoOfficerChildren))
  check('p1-auto-ask-glob-approved', globResult !== undefined && globResult.isError === false, JSON.stringify(globResult))
  const officerChildrenBeforeLegacy = autoOfficerChildren.length
  await sendPrompt('P1-LEGACY-GREP')
  const legacyApprovalCard = page.locator('[data-approval-key]').first()
  await legacyApprovalCard.waitFor({ state: 'visible', timeout: 20_000 })
  const legacyApprovalText = await legacyApprovalCard.innerText()
  check('p1-legacy-profile-officer-ask-ignored', !/Officer recommendation|Officer 建议/.test(legacyApprovalText)
    && !/Legacy profile grep must not be delegated/.test(legacyApprovalText),
    legacyApprovalText.slice(0, 600))
  await legacyApprovalCard.getByRole('button', { name: /Allow once|允许一次/i }).click()
  await page.getByText('P1 legacy grep done', { exact: true }).first().waitFor({ state: 'visible', timeout: 20_000 })
  const legacyObserver = readJsonl(observerLog)
  check('p1-legacy-profile-officer-child-absent', legacyObserver.filter(entry => entry.event === 'agent-created' && entry.composedPreset === 'dsh-guard-officer').length === officerChildrenBeforeLegacy,
    'the legacy profile officerAsk did not start an Officer child')

  const concurrentPolicy = policyBeforeCandidate + '# external concurrent edit\n'
  writeFileSync(policyFile, concurrentPolicy)
  const noGestureSave = await page.evaluate(async ({ id, challenge }) => {
    const response = await fetch('/dsh-session-guard/policy-save', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id, challenge }).toString(),
    })
    return response.status
  }, { id: details?.id, challenge: changedCandidate.body?.challenge })
  check('p1-policy-save-requires-navigation', noGestureSave === 403, `status=${noGestureSave}`)
  const staleSave = await savePolicy({ id: details?.id, challenge: changedCandidate.body?.challenge })
  check('p1-policy-save-stale', staleSave?.outcome === 'stale' && readFileSync(policyFile, 'utf8') === concurrentPolicy, JSON.stringify(staleSave))
  writeFileSync(policyFile, policyBeforeCandidate)
  const saveCandidate = await page.evaluate(async ({ id, content, expectedDigest }) => {
    const response = await fetch('/dsh-session-guard/policy-candidate', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id, content, expectedDigest }).toString(),
    })
    return { status: response.status, body: await response.json() }
  }, { id: details?.id, content: 'version: 1\ntools: {}\n', expectedDigest: hash(policyFile) })
  const savedPolicy = 'version: 1\ntools: {}\n'
  const saved = await savePolicy({ id: details?.id, challenge: saveCandidate.body?.challenge })
  check('p1-policy-save-cas', saved?.outcome === 'saved' && saved?.digest === hash(policyFile) && readFileSync(policyFile, 'utf8') === savedPolicy, JSON.stringify(saved))
  const replay = await savePolicy({ id: details?.id, challenge: saveCandidate.body?.challenge })
  check('p1-policy-save-one-time', replay?.outcome === 'invalid', JSON.stringify(replay))

  const editPolicy = page.getByRole('button', { name: /Edit policy|编辑权限策略/i }).first()
  await editPolicy.waitFor({ state: 'visible', timeout: 12_000 })
  let editorOpened = false
  for (let attempt = 0; attempt < 5 && !editorOpened; attempt += 1) {
    if (await page.locator('textarea').first().isVisible().catch(() => false)) { editorOpened = true; break }
    await editPolicy.click()
    try { await page.locator('textarea').first().waitFor({ state: 'visible', timeout: 4_000 }); editorOpened = true }
    catch { await wait(250) }
  }
  if (!editorOpened) throw new Error('policy editor did not open after clicking Edit policy')
  const editor = page.locator('textarea').first()
  await page.getByText(/仅本会话.*保存到工作区|this session only or save the trust to the workspace/i).first().waitFor({ state: 'visible', timeout: 10_000 })
  check('p1-policy-editor-scope-warning', true, 'editor states the explicit session/workspace trust scope')
  await editor.fill(policyBeforeCandidate)
  await page.getByRole('button', { name: /Preview changes|预览更改/i }).first().click()
  await page.getByRole('button', { name: /Save policy|保存策略/i }).first().waitFor({ state: 'visible', timeout: 12_000 })
  check('p1-policy-editor-preview', await page.getByText(/已选工具：bash、glob、grep、read/).first().isVisible(), 'product editor shows effective candidate permissions')
  const diffText = await page.getByLabel(/Policy diff|策略差异/i).first().textContent()
  check('p1-policy-editor-diff', typeof diffText === 'string' && diffText.includes('- tools: {}') && diffText.includes('+ tools:') && diffText.includes('+   read:'), 'product editor shows a line diff of the candidate')
  await page.getByRole('button', { name: /Save policy|保存策略/i }).first().click()
  await page.getByText(/Policy saved|策略已保存/i).first().waitFor({ state: 'visible', timeout: 15_000 })
  check('p1-policy-editor-save', readFileSync(policyFile, 'utf8') === policyBeforeCandidate, 'product editor saved the original policy through the navigation gesture')
  await page.getByText(/^(Changed|已更改)$/).first().waitFor({ state: 'visible', timeout: 12_000 })
  check('p1-policy-editor-requires-trust', true, 'save does not auto-trust; the changed state is shown')
  await page.getByRole('button', { name: /Review permissions|查看权限/i }).first().click()
  const reloadConfirm = page.getByRole('button', { name: /This session only|仅本会话/i }).first()
  await reloadConfirm.waitFor({ state: 'visible', timeout: 10_000 })
  await reloadConfirm.click()
  await page.getByText(/^(Trusted|已信任)$/).first().waitFor({ state: 'visible', timeout: 10_000 })
  check('p1-policy-editor-retrust', true, 'saved policy required and completed a fresh trust confirmation')

  const autoOfficerCard = page.getByText('Guard approval for glob', { exact: true }).first()
  await autoOfficerCard.waitFor({ state: 'visible', timeout: 15_000 })
  check('p1-officer-auto-card', await autoOfficerCard.isVisible() && await page.getByText(/P1 auto officer approved/).first().isVisible(), 'automatic ask review is visible with its recommendation')
  check('p1-officer-auto-receipt', await page.getByText(/Guard: allowed once|守卫：仅本次允许/i).first().isVisible()
    && await page.getByText(/Execution: completed|执行：已完成/i).first().isVisible(), 'ask card separates Officer approval, Guard grant and execution receipt')
  check('p1-officer-delegated-tools', await page.getByText(/Ask-bound tools: glob|自动交给 Officer 的类型：glob/i).first().isVisible(), 'delegated ask type is shown in the Officer panel')
  check('p1-officer-auto-envelope', await page.getByText(/Effects: execute|效果：execute/i).first().isVisible() && await page.getByText(/Policy revision: 1|策略修订：1/i).first().isVisible(), 'ask-bound review shows effects and policy revision')
  await sendPrompt('P1-AUTO-TAKEOVER')
  const vetoApprovalCard = page.locator('[data-approval-key]').first()
  await vetoApprovalCard.waitFor({ state: 'visible', timeout: 20_000 })
  const vetoApprovalText = await vetoApprovalCard.innerText()
  await vetoApprovalCard.getByRole('button', { name: /^(Reject|拒绝)$/i }).click()
  await page.getByText('P1 auto takeover done', { exact: true }).first().waitFor({ state: 'visible', timeout: 20_000 })
  const autoAfter = readJsonl(observerLog)
  const autoDenied = autoAfter.find(entry => entry.event === 'tool-result' && entry.sessionId === guardSession && entry.tool === 'glob'
    && String(entry.arguments?.path ?? '').includes('takeover') && entry.isError === true)
  await page.getByText(/Guard: denied|守卫：拒绝/i).first().waitFor({ state: 'visible', timeout: 8_000 })
  check('p1-auto-ask-user-veto', autoDenied !== undefined && /Officer recommendation|Officer 建议/.test(vetoApprovalText)
    && await page.getByText(/Guard: denied|守卫：拒绝/i).first().isVisible(), JSON.stringify(autoDenied))
  const vetoCard = page.getByRole('group', { name: /Guard approval for glob/i }).filter({ hasText: 'allowed/takeover' }).first()
  check('p1-auto-ask-officer-recommendation-overridden', await vetoCard.isVisible().catch(() => false)
    && await vetoCard.getByText(/Officer approved|Officer 已批准/i).first().isVisible().catch(() => false)
    && await vetoCard.getByText(/Guard: denied|守卫：拒绝/i).first().isVisible().catch(() => false), 'Officer recommendation did not authorize the tool; the human host card denied it')
  const askOfficer = page.getByRole('button', { name: /Ask Officer|交给 Officer 审查/i }).first()
  await askOfficer.waitFor({ state: 'visible', timeout: 15_000 })
  check('p1-officer-ui-advisory', await page.getByText(/All Officer reviews are advisory|所有 Officer 审查都是建议性的/i).first().isVisible(), 'all Officer reviews are advisory and host approval remains required')
  await askOfficer.click()
  await page.getByLabel(/Review title|审查标题/i).first().fill('P1-OFFICER-APPROVE')
  await page.getByLabel(/Check items|检查项/i).first().fill('Check the allowed file')
  await page.getByLabel(/Allowed paths|允许读取的路径/i).first().fill(allowedFile)
  await page.getByRole('button', { name: /Start review|开始审查/i }).first().click()
  await page.getByText(/P1 officer approved/).first().waitFor({ state: 'visible', timeout: 20_000 })
  check('p1-officer-ui-approved', await page.getByText(/P1 officer approved/).first().isVisible(), 'Officer review completed with a structured recommendation')
  await page.getByRole('button', { name: /Ask Officer|交给 Officer 审查/i }).first().click()
  await page.getByLabel(/Review title|审查标题/i).first().fill('P1-OFFICER-TAKEOVER')
  await page.getByLabel(/Check items|检查项/i).first().fill('Wait for a user takeover')
  await page.getByLabel(/Allowed paths|允许读取的路径/i).first().fill(allowedFile)
  await page.getByRole('button', { name: /Start review|开始审查/i }).first().click()
  await page.getByText(/Reviewing…|审查中…/i).first().waitFor({ state: 'visible', timeout: 12_000 })
  await page.getByRole('button', { name: /Reject|拒绝/i }).first().click()
  const takeoverCard = page.getByRole('group', { name: /P1-OFFICER-TAKEOVER/ }).first()
  await takeoverCard.getByText(/Rejected|已拒绝/i).first().waitFor({ state: 'visible', timeout: 12_000 })
  check('p1-officer-ui-takeover', await takeoverCard.isVisible() && await takeoverCard.getByText(/Taken over by user|用户已接管/i).first().isVisible(), 'user takeover settled the review')
  await wait(5500)
  check('p1-officer-ui-takeover-late-discarded', await takeoverCard.isVisible() && !(await page.getByText('late officer result', { exact: false }).first().isVisible().catch(() => false)), 'the 5s delayed Officer result did not overwrite the user takeover')
  await page.getByRole('button', { name: /Ask Officer|交给 Officer 审查/i }).first().click()
  await page.getByLabel(/Review title|审查标题/i).first().fill('P1-OFFICER-CANCEL')
  await page.getByLabel(/Check items|检查项/i).first().fill('Cancel this review')
  await page.getByLabel(/Allowed paths|允许读取的路径/i).first().fill(allowedFile)
  await page.getByRole('button', { name: /Start review|开始审查/i }).first().click()
  await page.getByText(/Reviewing…|审查中…/i).first().waitFor({ state: 'visible', timeout: 12_000 })
  await page.getByRole('button', { name: /Cancel review|撤回审查/i }).first().click()
  const cancelCard = page.getByRole('group', { name: /P1-OFFICER-CANCEL/ }).first()
  await cancelCard.getByText(/^(Cancelled|已撤回)$/).first().waitFor({ state: 'visible', timeout: 12_000 })
  check('p1-officer-ui-cancel', await cancelCard.isVisible(), 'user cancel settled the manual Officer review')
  await page.getByRole('button', { name: /Ask Officer|交给 Officer 审查/i }).first().click()
  await page.getByLabel(/Review title|审查标题/i).first().fill('P1-H1-TIMEOUTREASON')
  await page.getByLabel(/Check items|检查项/i).first().fill('Check reason-label separation')
  await page.getByLabel(/Allowed paths|允许读取的路径/i).first().fill(allowedFile)
  await page.getByRole('button', { name: /Start review|开始审查/i }).first().click()
  const approvedWithTimeoutReason = page.getByRole('group', { name: /P1-H1-TIMEOUTREASON.*(Approved|已批准)/i }).first()
  await approvedWithTimeoutReason.waitFor({ state: 'visible', timeout: 15_000 })
  check('p1-officer-h1-reason-not-status', await approvedWithTimeoutReason.isVisible()
    && await page.getByRole('group', { name: /P1-H1-TIMEOUTREASON.*(Expired|已过期)/i }).count() === 0,
    'untrusted decision reason cannot turn an approved review into expired UI state')
  await page.screenshot({ path: join(EVIDENCE, 'ui.png'), fullPage: true })
  // H1: a confirmed session that loses its policy must not silently widen read.
  rmSync(join(workspace, '.dsh-guard'), { recursive: true, force: true })
  const pausedAfterMissing = page.getByText(/^(Paused|已暂停)$/).first()
  await pausedAfterMissing.waitFor({ state: 'visible', timeout: 12_000 })
  check('p1-policy-h1-missing-pauses', await pausedAfterMissing.isVisible(), 'a confirmed session pauses when its policy disappears')

  // A fresh session with multiple files must start read-only and let the human choose.
  const controlDir = join(workspace, '.dsh-guard')
  const strictFile = join(controlDir, 'strict.yaml')
  mkdirSync(controlDir, { mode: 0o700 })
  writeFileSync(policyFile, policyBeforeCandidate, { mode: 0o600 })
  writeFileSync(strictFile, policyBeforeCandidate, { mode: 0o600 })
  const multipleSession = await newGuardSession('P1-STARTUP-MULTIPLE')
  await waitForReply('P1 startup multiple acknowledged', multipleSession)
  const readOnlyMultiple = page.getByText(/^(Read-only|仅可查看)$/).first()
  await readOnlyMultiple.waitFor({ state: 'visible', timeout: 12_000 })
  check('p1-policy-startup-multiple-fallback', await readOnlyMultiple.isVisible(), 'a fresh session with multiple policy files starts read-only')
  const multiplePrompt = page.getByText(/Multiple permission policy files|发现多个权限配置文件/i).first()
  await multiplePrompt.waitFor({ state: 'visible', timeout: 10_000 })
  const policySelect = page.getByLabel(/Policy file|配置文件/i).first()
  await policySelect.waitFor({ state: 'visible', timeout: 10_000 })
  check('p1-policy-startup-multiple-selector', await policySelect.isVisible(), 'the human can choose among the files')
  await policySelect.selectOption('strict.yaml')
  await page.getByRole('button', { name: /Select policy file|选择配置文件/i }).first().click()
  const policySelected = page.getByText(/Policy file selected|已选择配置文件/i).first()
  await policySelected.waitFor({ state: 'visible', timeout: 10_000 })
  check('p1-policy-startup-multiple-selected', await policySelected.isVisible()
    && readFileSync(join(controlDir, 'policy.active'), 'utf8').trim() === 'strict.yaml', 'selection is explicit and persisted')
  await page.getByRole('button', { name: /Review permissions|查看权限/i }).first().click()
  const strictConfirm = page.getByRole('button', { name: /This session only|仅本会话/i }).first()
  await strictConfirm.waitFor({ state: 'visible', timeout: 10_000 })
  await strictConfirm.click()
  await page.getByText(/^(Trusted|已信任)$/).first().waitFor({ state: 'visible', timeout: 10_000 })
  const strictScope = page.getByText(/Trust scope: this session only|信任范围：仅本会话/i).first()
  await strictScope.waitFor({ state: 'visible', timeout: 12_000 })
  check('p1-policy-startup-multiple-trusted', await strictScope.isVisible(), 'the selected file can be confirmed')
  // Removing the explicit pointer makes the trusted session ambiguous; it must pause.
  rmSync(join(controlDir, 'policy.active'))
  const pausedAfterPointerRemoval = page.getByText(/^(Paused|已暂停)$/).first()
  await pausedAfterPointerRemoval.waitFor({ state: 'visible', timeout: 12_000 })
  check('p1-policy-h1-ambiguous-pauses', await pausedAfterPointerRemoval.isVisible(), 'a confirmed session pauses when its selected file becomes ambiguous')

  // A fresh session with no policy must start read-only, prompt for configuration and expose only read.
  rmSync(controlDir, { recursive: true, force: true })
  const missingObserverStart = readJsonl(observerLog).length
  const multipleRequestsBeforeFallback = readJsonl(modelLog).filter(entry => entry.type === 'request' && entry.sessionId === multipleSession).length
  const fallbackSession = await newGuardSession('P1-FALLBACK-READ')
  await waitForReply('P1 fallback acknowledged', fallbackSession)
  const readOnlyMissing = page.getByText(/^(Read-only|仅可查看)$/).first()
  await readOnlyMissing.waitFor({ state: 'visible', timeout: 12_000 })
  check('p1-policy-fallback-readonly', await readOnlyMissing.isVisible(), 'a fresh session without .dsh-guard starts read-only')
  const fallbackPrompt = page.getByText(/No permission policy file was found|未找到.*权限配置文件/i).first()
  await fallbackPrompt.waitFor({ state: 'visible', timeout: 10_000 })
  check('p1-policy-fallback-prompt', await fallbackPrompt.isVisible(), 'missing policy shows a right-side configuration prompt')
  const fallbackRequest = readJsonl(modelLog).filter(entry => entry.type === 'request').at(-1)
  check('p1-policy-fallback-tools-readonly', Array.isArray(fallbackRequest?.toolNames) && fallbackRequest.toolNames.length === 1 && fallbackRequest.toolNames[0] === 'read', JSON.stringify(fallbackRequest?.toolNames))
  const fallbackRead = readJsonl(observerLog).slice(missingObserverStart).find(entry => entry.event === 'tool-result' && entry.sessionId === fallbackRequest?.sessionId && entry.tool === 'read' && entry.isError === false && entry.text.includes('P1_ALLOWED_LINE'))
  check('p1-policy-fallback-read-works', fallbackRead !== undefined, JSON.stringify(fallbackRead))
  const fallbackRequests = readJsonl(modelLog).filter(entry => entry.type === 'request' && entry.sessionId === fallbackSession)
  const multipleRequestsAfterFallback = readJsonl(modelLog).filter(entry => entry.type === 'request' && entry.sessionId === multipleSession).length
  check('p1-fallback-prompt-targets-new-session', fallbackRequests.length >= 2 && multipleRequestsAfterFallback === multipleRequestsBeforeFallback,
    JSON.stringify({ fallbackSession, fallbackRules: fallbackRequests.map(entry => entry.rule), multipleSession, multipleRequestsBeforeFallback, multipleRequestsAfterFallback }))
  await page.getByRole('button', { name: /Edit policy|编辑权限策略/i }).first().click()
  const createEditor = page.locator('textarea').first()
  await createEditor.waitFor({ state: 'visible', timeout: 10_000 })
  const initialTemplate = 'version: 1\ntools:\n  read:\n    read:\n      allow: [src]\n      default: deny'
  check('p1-policy-create-template', (await createEditor.inputValue()) === initialTemplate, 'missing policy opens the editor with the policy template')
  await page.getByRole('button', { name: /Preview changes|预览更改/i }).first().click()
  await page.getByRole('button', { name: /Save policy|保存策略/i }).first().waitFor({ state: 'visible', timeout: 12_000 })
  await page.getByRole('button', { name: /Save policy|保存策略/i }).first().click()
  await page.getByText(/Policy saved|策略已保存/i).first().waitFor({ state: 'visible', timeout: 15_000 })
  check('p1-policy-create-saved', existsSync(policyFile) && readFileSync(policyFile, 'utf8') === initialTemplate
    && (statSync(controlDir).mode & 0o777) === 0o700 && (statSync(policyFile).mode & 0o777) === 0o600, 'product editor created the initial policy file with private modes')
  await page.getByRole('button', { name: /Review permissions|查看权限/i }).first().click()
  const createConfirm = page.getByRole('button', { name: /This session only|仅本会话/i }).first()
  await createConfirm.waitFor({ state: 'visible', timeout: 10_000 })
  await createConfirm.click()
  await page.getByText(/^(Trusted|已信任)$/).first().waitFor({ state: 'visible', timeout: 10_000 })
  check('p1-policy-create-trusted', true, 'initial policy required and completed refresh confirmation')
  await page.getByRole('button', { name: /Change permissions|更改权限/i }).first().click()
  const promoteAfterCreate = page.getByRole('button', { name: /Save to workspace and (?:enable|reload)|保存到工作区并(?:启用|重新加载)/i }).first()
  await promoteAfterCreate.waitFor({ state: 'visible', timeout: 10_000 })
  await promoteAfterCreate.click()
  await page.getByText(/^(Trusted|已信任)$/).first().waitFor({ state: 'visible', timeout: 10_000 })
  const workspaceAfterCreate = page.getByText(/Trust scope: (?:saved to workspace|workspace)|信任范围：(?:保存到工作区|工作区)/i).first()
  await workspaceAfterCreate.waitFor({ state: 'visible', timeout: 15_000 })
  check('p1-session-promotes-to-workspace', await workspaceAfterCreate.isVisible(), 'an explicit workspace choice promotes the live session trust')
  const ensureGuardSidebar = async () => {
    const visible = async () => await page.locator('[data-dsh-session-guard-sidebar]').isVisible().catch(() => false)
    if (await visible()) return true
    const open = page.getByRole('button', { name: /Open right sidebar/i })
    if (await open.count() && await open.first().isVisible().catch(() => false)) { await open.first().click(); await wait(400) }
    if (await visible()) return true
    const guide = page.getByText(/Session permission control|会话权限控制/i)
    if (await guide.count() && await guide.first().isVisible().catch(() => false)) { await guide.first().click(); await wait(400) }
    if (await visible()) return true
    const newTab = page.getByRole('button', { name: /New tab/i })
    if (await newTab.count() && await newTab.first().isVisible().catch(() => false)) { await newTab.first().click(); await wait(300) }
    const guideAgain = page.getByText(/Session permission control|会话权限控制/i)
    if (await guideAgain.count() && await guideAgain.first().isVisible().catch(() => false)) { await guideAgain.first().click(); await wait(400) }
    return await visible()
  }
  check('p1-guard-right-sidebar-panel', await ensureGuardSidebar(), 'session permissions open in the host right sidebar')
  renameSync(controlDir, join(workspace, '.guard-data-p4'))
  symlinkSync(join(workspace, '.guard-data-p4'), controlDir, 'dir')
  const linkedPolicy = await page.evaluate(async id => {
    const response = await fetch('/dsh-session-guard/policy', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id }).toString(),
    })
    return { status: response.status, body: await response.json() }
  }, fallbackRequest?.sessionId)
  check('p1-policy-source-symlink-rejected', linkedPolicy.status === 200 && linkedPolicy.body?.outcome === 'unavailable' && /symlink/i.test(linkedPolicy.body?.reason ?? ''), JSON.stringify(linkedPolicy))
} catch (error) {
  check('p1-fatal', false, error?.stack ?? String(error))
} finally {
  if (browser) await browser.close().catch(() => {})
  if (web) {
    const exit = await web.stop()
    check('p1-web-exit-zero', exit?.code === 0, JSON.stringify(exit))
  }
  if (world) {
    const removed = world.cleanup()
    check('p1-cleanup', KEEP ? existsSync(world.root) : !existsSync(world.root), world.root)
  }
  const reportPath = join(EVIDENCE, 'report.json')
  report.finishedAt = new Date().toISOString(); report.ok = !failed
  const writeReport = () => {
    let text = JSON.stringify(report, null, 2) + '\n'
    if (launchToken !== '') text = text.split(launchToken).join('<redacted>')
    writeFileSync(reportPath, text)
  }
  writeReport()
  const textFiles = readdirSync(EVIDENCE).filter(name => /\.(log|json|txt|html|md|ya?ml)$/.test(name))
  const leaked = launchToken !== '' && textFiles.some(name => { try { return readFileSync(join(EVIDENCE, name), 'utf8').includes(launchToken) } catch { return false } })
  check('p1-token-not-persisted', leaked === false, 'launch token absent from evidence text files')
  report.ok = !failed; writeReport()
  console.log(`\n${failed ? 'FAILED' : 'PASSED'} ${CHECKS.length} checks. Evidence: ${EVIDENCE}/report.json`)
  process.exit(failed ? 2 : 0)
}
