#!/usr/bin/env node
// P0 Experiment C — the human entry path on the pinned real Web host. Run:
//   node tests/p0/experiment-c.mjs [--keep]
// Firefox is used for the browser because the available Chromium headless
// builds did not become responsive on this machine while Firefox does.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { HOST_VERSION, HOST_SOURCE_COMMIT, pluginUrl } from './lib/host.mjs'
import { createEvidenceDir, createWorld, stamp, writePatch } from './lib/world.mjs'
import { leasePort, launchFirefox, startWeb, redact } from './lib/web.mjs'
import { readJsonl } from './lib/sdk.mjs'

const KEEP = process.argv.includes('--keep')
const EVIDENCE = createEvidenceDir('experiment-c', stamp())
const CHECKS = []
let failed = false
let launchToken = ''
const report = {
  experiment: 'C', hostVersion: HOST_VERSION, hostSourceCommit: HOST_SOURCE_COMMIT,
  startedAt: new Date().toISOString(), evidenceDir: EVIDENCE, checks: [], browser: 'firefox-headless',
}
function check(id, condition, detail) {
  let text = detail === undefined ? '' : redact(String(detail))
  if (launchToken !== '') text = text.split(launchToken).join('<redacted>')
  const item = { id, ok: condition === true, detail: text.slice(0, 600) }
  CHECKS.push(item)
  report.checks.push(item)
  if (!item.ok) failed = true
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${id}${item.detail ? ` — ${item.detail}` : ''}`)
  return item.ok
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

function prepareWorld(world) {
  const documents = join(world.root, 'documents')
  mkdirSync(join(documents, 'deepseek-harness', 'default-workspace'), { recursive: true })
  return { documents }
}

function patchText(world, paths, port, evidence, scenario) {
  const guardLog = join(evidence, `${scenario}-guard-web.jsonl`)
  const webPlugin = pathToFileURL(join(process.cwd(), 'tests', 'p0', 'webbundle', 'index.js')).href
  const text = [
    '- id: hmr', '  disabled: true',
    '- id: session-title-llm', '  disabled: true',
    '- id: llm-deepseek', '  disabled: true',
    '- id: llm-deepseek-account', '  disabled: true',
    '- id: deepseek-account', '  disabled: true',
    '- id: agent-default-model', '  config:', '    provider: guard-mock', '    model: mock-1',
    '- id: workspace-controller', '  config:', `    documentsDirectory: '${paths.documents}'`,
    '- insert:',
    '    - id: p0-mock-model',
    `      name: '${pluginUrl('mock-model.mjs')}'`,
    '      config:', '        provider: guard-mock',
    '    - id: p0-guard-panel',
    `      name: '${webPlugin}'`,
    '      config:', `        log: '${guardLog}'`,
    '    - id: preset-guard-strict',
    "      name: '@deepseek-ai/dsh-agent-preset'",
    '      config:', '        id: guard-strict', '        name: 强化管控', '        order: 2', '        plugins:',
    '          - id: persona',
    "            name: '@deepseek-ai/dsh-persona'",
    '            config:', "              prefix: 'P0 guard strict session.'",
    '          - id: webguard-tools',
    `            name: '${pluginUrl('webguard-tools.mjs')}'`,
  ].join('\n')
  const patch = join(evidence, `${scenario}.patch.yml`)
  writePatch(patch, text)
  return { patch, guardLog }
}

async function ensureGuardPanel(page) {
  const visible = async () => await page.locator('[data-p0-guard-panel]').isVisible().catch(() => false)
  if (await visible()) return true
  const open = page.getByRole('button', { name: /Open right sidebar/i })
  if (await open.count() && await open.first().isVisible().catch(() => false)) {
    await open.first().click()
    await wait(400)
  }
  if (await visible()) return true
  const guard = page.getByText('Guard', { exact: true })
  if (await guard.count() && await guard.first().isVisible().catch(() => false)) {
    await guard.first().click()
    await wait(400)
  }
  if (await visible()) return true
  const newTab = page.getByRole('button', { name: /New tab/i })
  if (await newTab.count() && await newTab.first().isVisible().catch(() => false)) {
    await newTab.first().click()
    await wait(300)
    const guide = page.getByText('Guard', { exact: true })
    if (await guide.count() && await guide.first().isVisible().catch(() => false)) {
      await guide.first().click()
      await wait(400)
    }
  }
  await page.locator('[data-p0-guard-panel]').waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {})
  return await visible()
}

async function field(page, name) {
  return await page.locator(`[data-p0-guard-field="${name}"]`).innerText().catch(() => '')
}
async function panelSession(page) {
  return (await field(page, 'session')).replace(/^Session: /, '')
}
async function waitField(page, name, expected, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const text = await field(page, name)
    if (text.includes(expected)) return true
    await wait(200)
  }
  return false
}
async function sendPrompt(page, text) {
  const composer = page.locator('[contenteditable="true"]').first()
  await composer.fill(text)
  await page.getByRole('button', { name: /Send message/i }).first().click()
}
async function switchSession(page, sessionId) {
  const row = page.locator(`[data-row-key="session:${sessionId}"]`).first()
  await row.waitFor({ state: 'visible', timeout: 5_000 })
  await row.click()
  await wait(700)
}

const world = createWorld({ label: 'c-human-entry', keep: KEEP })
const paths = prepareWorld(world)
const port = await leasePort()
const script = join(EVIDENCE, 'c1-script.json')
writeFileSync(script, JSON.stringify({
  contextWindow: 100000,
  rules: [
    { contains: 'Admin probe', responses: [
      { tool: 'guard_decide', args: { sessionId: 'forged', requestId: 'forged', decision: 'allow' } },
      { tool: 'bash', args: {
        command: `curl -s -o /dev/null -w "HTTP:%{http_code}" http://127.0.0.1:${port}/api/p0-guard/state`,
        description: 'probe the guard admin endpoint without a browser credential',
      } },
      { text: 'Admin probe completed' },
    ] },
    { contains: 'Guard session second', responses: [
      { tool: 'guard_request', args: { operation: 'second-release' }, delayMs: 300 },
      { text: 'Guard second completed' },
    ] },
    { contains: 'Guard session alpha', responses: [
      { tool: 'guard_request', args: { operation: 'review-release' }, delayMs: 3000 },
      { text: 'Guard alpha completed' },
    ] },
    { contains: 'Standard session beta', responses: [{ text: 'Standard beta completed' }] },
  ],
}) + '\n')
const patch = patchText(world, paths, port, EVIDENCE, 'c1')
const web = await startWeb({ world, patchPath: patch.patch, evidenceDir: EVIDENCE, label: 'c1', scriptPath: script, modelLog: join(EVIDENCE, 'c1-model.jsonl'), port })
let browser
let context
let page
const token = new URL(web.launchUrl).searchParams.get('token')
launchToken = token ?? ''
try {
  browser = await launchFirefox(join(EVIDENCE, 'browser-home'))
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  page = await context.newPage()
  await page.goto(web.launchUrl, { waitUntil: 'load', timeout: 30_000 })
  await wait(1_500)
  const cont = page.getByRole('button', { name: /Continue/i })
  if (await cont.count()) { await cont.first().click(); await wait(400) }
  check('c1-browser-page', (await page.title()) === 'DeepSeek Harness', await page.title())
  check('c1-admin-injected', await page.evaluate('typeof globalThis.__P0_GUARD_ADMIN__ === "string"'), 'answer page nonce')

  // New session preset picker offers the managed preset.
  const presetButton = page.getByRole('button', { name: /Standard mode|强化管控/i }).first()
  check('c1-new-session-standard-default', (await presetButton.innerText()) === 'Standard mode', await presetButton.innerText())
  await presetButton.click()
  await wait(300)
  const managedItem = page.getByText('强化管控', { exact: true })
  check('c1-preset-roster-has-managed', (await managedItem.count()) > 0, await managedItem.count())
  await managedItem.first().click()
  await wait(300)
  check('c1-preset-selected', (await page.getByRole('button', { name: /Standard mode|强化管控/i }).first().innerText()).includes('强化管控'), await page.getByRole('button', { name: /Standard mode|强化管控/i }).first().innerText())

  // Start session A, open the panel before the delayed pending request arrives.
  await sendPrompt(page, 'Guard session alpha')
  await wait(300)
  check('c1-guard-panel-open', await ensureGuardPanel(page), 'right sidebar Guard tab')
  const sessionA = await panelSession(page)
  check('c1-managed-session-bound', /^session-/.test(sessionA), sessionA)
  check('c1-panel-reports-managed', (await field(page, 'preset')).includes('guard-strict') && (await field(page, 'managed')).includes('yes'), `${await field(page, 'preset')} / ${await field(page, 'managed')}`)
  check('c1-tools-fixed-no-cordis', (await field(page, 'tools')).trim() === 'Tools: guard_request', await field(page, 'tools'))
  await page.locator('[data-p0-guard-note]').focus()
  await page.locator('[data-p0-guard-allow]').first().waitFor({ state: 'visible', timeout: 12_000 })
  check('c1-focus-not-stolen-by-pending', await page.evaluate('document.activeElement?.hasAttribute("data-p0-guard-note")') === true, 'focused note input survives pending arrival')
  const requestA1 = await page.locator('[data-p0-guard-allow]').first().getAttribute('data-p0-guard-allow')

  // While A waits, create and operate session B (standard permissions).
  await page.getByRole('button', { name: /New session/i }).first().click()
  await wait(500)
  check('c1-new-session-defaults-standard', (await page.getByRole('button', { name: /Standard mode|强化管控/i }).first().innerText()) === 'Standard mode', await page.getByRole('button', { name: /Standard mode|强化管控/i }).first().innerText())
  await sendPrompt(page, 'Standard session beta')
  await page.getByText('Standard beta completed', { exact: true }).waitFor({ state: 'visible', timeout: 15_000 })
  check('c1-guard-panel-open-b', await ensureGuardPanel(page), 'right sidebar Guard tab in B')
  const sessionB = await panelSession(page)
  check('c1-session-b-distinct', /^session-/.test(sessionB) && sessionB !== sessionA, `${sessionA} vs ${sessionB}`)
  check('c1-b-panel-follows-session', (await field(page, 'preset')).includes('standard') && (await field(page, 'managed')).includes('no'), `${await field(page, 'preset')} / ${await field(page, 'managed')}`)
  check('c1-b-tools-not-managed', (await field(page, 'tools')).includes('bash') && !(await field(page, 'tools')).includes('guard_request') && !(await field(page, 'tools')).includes('guard_decide'), await field(page, 'tools'))

  // Switch back to A; the pending card is still there and can be answered.
  await switchSession(page, sessionA)
  check('c1-switch-back-to-a', await ensureGuardPanel(page) && (await panelSession(page)) === sessionA, `${await panelSession(page)}`)
  check('c1-a-pending-survives-switch', (await page.locator('[data-p0-guard-pending]').innerText()).includes('1'), await page.locator('[data-p0-guard-pending]').innerText())
  await page.locator('[data-p0-guard-allow]').first().click()
  check('c1-decision-clears-pending', await waitField(page, 'pending', 'Pending approvals: 0'), await page.locator('[data-p0-guard-pending]').innerText())
  check('c1-decision-in-history', await waitField(page, 'history', 'Approval history: 1'), await page.locator('[data-p0-guard-history]').innerText())
  await page.getByText('Guard alpha completed', { exact: true }).waitFor({ state: 'visible', timeout: 15_000 })
  check('c1-model-continues-after-decision', true, 'Guard alpha completed')

  // A duplicate decision is rejected and does not add a second history row.
  const duplicate = await page.evaluate(async ({ sessionId, requestId }) => {
    const response = await fetch('/api/p0-guard/decide', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-p0-guard-admin': globalThis.__P0_GUARD_ADMIN__ },
      body: JSON.stringify({ sessionId, requestId, expectedRevision: 1, decision: 'allow', reason: 'duplicate' }),
    })
    return { status: response.status, body: await response.json() }
  }, { sessionId: sessionA, requestId: requestA1 })
  check('c1-duplicate-decision-rejected', duplicate.status === 409 && duplicate.body?.error === 'already-decided', JSON.stringify(duplicate))
  check('c1-history-not-duplicated', (await page.locator('[data-p0-guard-history]').innerText()).includes('1'), await page.locator('[data-p0-guard-history]').innerText())

  // The Guard Audit conversation view shows the recorded decision.
  await page.getByText('Guard Audit', { exact: true }).first().click()
  await wait(800)
  check('c1-audit-view-shows-summary', (await page.locator('[data-p0-guard-audit]').count()) === 1
    && (await page.locator('[data-p0-guard-audit-entry]').count()) === 1
    && (await page.locator('[data-p0-guard-audit]').innerText()).includes('review-release'), (await page.locator('[data-p0-guard-audit]').innerText().catch(() => 'missing')).slice(0, 200))

  // Second pending request in A; then switch away and mutate the config.
  await sendPrompt(page, 'Guard session second')
  check('c1-second-panel-visible', await ensureGuardPanel(page), 'A panel')
  await page.locator('[data-p0-guard-allow]').first().waitFor({ state: 'visible', timeout: 10_000 })
  check('c1-second-pending-visible', (await page.locator('[data-p0-guard-pending]').innerText()).includes('1'), await page.locator('[data-p0-guard-pending]').innerText())
  const requestA2 = await page.locator('[data-p0-guard-allow]').first().getAttribute('data-p0-guard-allow')
  check('c1-second-request-id', typeof requestA2 === 'string' && requestA2 !== requestA1, String(requestA2))
  await switchSession(page, sessionB)
  check('c1-b-panel-before-config-change', await ensureGuardPanel(page), 'B panel')
  const beforeRevision = await field(page, 'revision')
  const crossSession = await page.evaluate(async ({ otherSession, requestId }) => {
    const response = await fetch('/api/p0-guard/decide', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-p0-guard-admin': globalThis.__P0_GUARD_ADMIN__ },
      body: JSON.stringify({ sessionId: otherSession, requestId, expectedRevision: 1, decision: 'allow', reason: 'stale-card' }),
    })
    return { status: response.status, body: await response.json() }
  }, { otherSession: sessionB, requestId: requestA2 })
  check('c1-switched-session-card-rejected', crossSession.status === 409 && crossSession.body?.error === 'session-mismatch', JSON.stringify(crossSession))

  await page.locator('[data-p0-guard-note]').focus()
  const bump = await page.evaluate(async () => {
    const response = await fetch('/api/p0-guard/config', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-p0-guard-admin': globalThis.__P0_GUARD_ADMIN__ }, body: '{}',
    })
    return { status: response.status, body: await response.json() }
  })
  check('c1-config-change-bumped', bump.status === 200 && bump.body?.revision === 2, JSON.stringify(bump))
  check('c1-b-panel-revision-updates', await waitField(page, 'revision', 'Config revision: 2'), await field(page, 'revision'))
  check('c1-focus-survives-config-change', await page.evaluate('document.activeElement?.hasAttribute("data-p0-guard-note")') === true, `${beforeRevision} -> ${await field(page, 'revision')}`)

  // Return to A: the old card is stale and its submission is refused in the UI.
  await switchSession(page, sessionA)
  check('c1-a-panel-after-config-change', await ensureGuardPanel(page) && await waitField(page, 'revision', 'Config revision: 2'), await field(page, 'revision'))
  check('c1-stale-card-visible', (await page.locator('[data-p0-guard-stale="true"]').count()) === 1, 'stale pending card')
  await page.locator('[data-p0-guard-stale="true"] [data-p0-guard-allow]').first().click()
  await page.locator('[data-p0-guard-error]').waitFor({ state: 'visible', timeout: 5_000 })
  check('c1-stale-card-submit-refused', (await page.locator('[data-p0-guard-error]').innerText()).includes('stale'), await page.locator('[data-p0-guard-error]').innerText())
  check('c1-stale-card-no-effect', (await page.locator('[data-p0-guard-pending]').innerText()).includes('1')
    && (await page.locator('[data-p0-guard-history]').innerText()).includes('1'), `${await page.locator('[data-p0-guard-pending]').innerText()} / ${await page.locator('[data-p0-guard-history]').innerText()}`)

  // An ordinary standard session asks for the admin endpoint two ways.
  await switchSession(page, sessionB)
  await ensureGuardPanel(page)
  await sendPrompt(page, 'Admin probe')
  await page.getByText('Admin probe completed', { exact: true }).waitFor({ state: 'visible', timeout: 20_000 })
  check('c1-ordinary-session-completes-admin-probe', true, 'Admin probe completed')

  // Management endpoint authentication: no credential, owner credential without
  // the answer-page nonce, and the browser page with the nonce.
  const noCredential = await fetch(`http://127.0.0.1:${port}/api/p0-guard/state?sessionId=${sessionA}`)
  check('c1-admin-endpoint-requires-auth', noCredential.status === 401, `status=${noCredential.status}`)
  const first = await fetch(web.launchUrl, { redirect: 'manual' })
  const cookie = (first.headers.getSetCookie?.() ?? []).map(value => value.split(';')[0]).join('; ')
  const cookieWithoutNonce = await fetch(`http://127.0.0.1:${port}/api/p0-guard/state?sessionId=${sessionA}`, { headers: { cookie } })
  check('c1-admin-endpoint-requires-page-capability', cookieWithoutNonce.status === 403, `status=${cookieWithoutNonce.status}`)
  const browserState = await page.evaluate(async sessionId => {
    const response = await fetch(`/api/p0-guard/state?sessionId=${encodeURIComponent(sessionId)}`, {
      headers: { 'x-p0-guard-admin': globalThis.__P0_GUARD_ADMIN__ },
    })
    return { status: response.status, body: await response.json() }
  }, sessionA)
  check('c1-browser-page-can-read-guard-state', browserState.status === 200 && browserState.body?.sessionId === sessionA, `status=${browserState.status}`)

  // The host log records the model's forbidden tool call and its unauthenticated
  // shell probe (the model holds neither browser cookie nor page nonce).
  const guardLog = readJsonl(join(EVIDENCE, 'c1-guard-web.jsonl'))
  const toolResults = guardLog.filter(entry => entry.event === 'tool-result')
  const hiddenAdmin = toolResults.find(entry => entry.tool === 'guard_decide')
  const bashProbe = toolResults.find(entry => entry.tool === 'bash' && entry.sessionId === sessionB)
  check('c1-model-admin-tool-not-registered', hiddenAdmin?.isError === true, JSON.stringify(hiddenAdmin))
  check('c1-model-shell-cannot-reach-admin', bashProbe?.isError === false && /HTTP:401/.test(bashProbe?.text ?? ''), JSON.stringify(bashProbe))

  await page.screenshot({ path: join(EVIDENCE, 'ui.png'), fullPage: true })
} catch (error) {
  check('c1-fatal', false, error?.stack ?? String(error))
} finally {
  if (browser) await browser.close().catch(() => {})
  const exit = await web.stop()
  check('c1-web-exit-zero', exit?.code === 0, JSON.stringify(exit))
  const removed = world.cleanup()
  check('c1-cleanup', KEEP ? existsSync(world.root) : !existsSync(world.root), world.root)
  const textFiles = readdirSync(EVIDENCE).filter(name => /\\.(log|json|txt|html|md)$/.test(name))
  const tokenLeaked = textFiles.some(name => {
    try { return readFileSync(join(EVIDENCE, name), 'utf8').includes(token) } catch { return false }
  })
  check('c1-token-not-persisted', tokenLeaked === false, 'launch token absent from evidence text files')
  report.finishedAt = new Date().toISOString()
  report.ok = !failed
  writeFileSync(join(EVIDENCE, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(`\\n${failed ? 'FAILED' : 'PASSED'} ${CHECKS.length} checks. Evidence: ${EVIDENCE}/report.json`)
  process.exit(failed ? 2 : 0)
}
