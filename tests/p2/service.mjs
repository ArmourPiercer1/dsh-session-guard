#!/usr/bin/env node
// P2 service integration: a real consumer plugin calls the Guard session service
// through public host plugins (owner fetch route). It exercises establish,
// permission change, revision conflict, revoke and close on a real Guard session.
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { HOST_BIN, pluginUrl } from '../p0/lib/host.mjs'
import { createEvidenceDir, createWorld, isolatedEnv, stamp, writePatch } from '../p0/lib/world.mjs'
import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { leasePort, launchFirefox, startWeb, redact } from '../p0/lib/web.mjs'
import { readJsonl } from '../p0/lib/sdk.mjs'

const KEEP = process.argv.includes('--keep')
const EVIDENCE = createEvidenceDir('p2-service', stamp())
const CHECKS = []
let failed = false
let launchToken = ''
const report = { phase: 'P2', experiment: 'service', startedAt: new Date().toISOString(), evidenceDir: EVIDENCE, checks: [] }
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

let world, web, browser
try {
  const archive = latestGuardArchive()
  check('p2s-built-archive', archive !== undefined, archive ?? 'run npm run build first')
  if (archive === undefined) throw new Error('missing Guard build; run npm run build')
  world = createWorld({ label: 'p2-service', keep: KEEP })
  chmodSync(world.home, 0o700)
  const help = spawnSync(process.execPath, [HOST_BIN, '--profile', 'web', '--help'], { cwd: world.workspace, env: isolatedEnv(world), encoding: 'utf8', timeout: 120_000 })
  check('p2s-web-profile-initialized', help.status === 0, help.stderr.slice(-300))
  const installed = spawnSync(process.execPath, [HOST_BIN, 'plugin', '--profile', 'web', 'add', '--offline', '--ignore-scripts', archive], { cwd: world.root, env: isolatedEnv(world), encoding: 'utf8', timeout: 180_000 })
  check('p2s-real-install', installed.status === 0, `${installed.stdout.slice(-200)}\n${installed.stderr.slice(-300)}`)

  const documents = join(world.root, 'documents')
  const workspace = join(documents, 'deepseek-harness', 'default-workspace')
  for (const dir of ['allowed', 'build', '.dsh-guard']) mkdirSync(join(workspace, dir), { recursive: true })
  const allowedFile = join(workspace, 'allowed', 'data.txt')
  writeFileSync(allowedFile, 'P2S_ALLOWED\n')
  writeFileSync(join(workspace, '.dsh-guard', 'policy.yaml'), `version: 1
sandboxBackend: landlock
tools:
  read:
    read:
      allow: [allowed]
  bash:
    read:
      allow: [allowed]
    write:
      allow: [build]
    execute: allow
`)
  const consumerLog = join(EVIDENCE, 'consumer.jsonl')
  const observerLog = join(EVIDENCE, 'observer.jsonl')
  const patch = join(EVIDENCE, 'p2s.patch.yml')
  writePatch(patch, `- id: hmr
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
    - id: p1-guard-observer
      name: '${pathToFileURL(join(process.cwd(), 'tests', 'p1', 'plugins', 'guard-observer.mjs')).href}'
      config:
        log: '${observerLog}'
    - id: p2-service-consumer
      name: '${pathToFileURL(join(process.cwd(), 'tests', 'p2', 'plugins', 'service-consumer.mjs')).href}'
      config:
        log: '${consumerLog}'
`)
  const script = join(EVIDENCE, 'script.json')
  writeFileSync(script, JSON.stringify({
    contextWindow: 100000,
    rules: [
      { contains: 'P2S-READ-REESTABLISHED', responses: [
        { tool: 'read', args: { file_path: allowedFile } },
        { text: 'P2S read reestablished done' },
      ] },
      { contains: 'P2S-READ-CLOSED', responses: [
        { tool: 'read', args: { file_path: allowedFile } },
        { text: 'P2S read closed done' },
      ] },
      { contains: 'P2S-READ-REVOKED', responses: [
        { tool: 'read', args: { file_path: allowedFile } },
        { text: 'P2S read revoked done' },
      ] },
      { contains: 'P2S-BASH-ALLOW', responses: [
        { tool: 'bash', args: { command: "printf 'P2S_BASH_ALLOWED\\n' > build/s2.txt", description: 'write allowed consumer marker' } },
        { text: 'P2S bash allow done' },
      ] },
      { contains: 'P2S-BASH-DENY', responses: [
        { tool: 'bash', args: { command: "printf 'P2S_BASH_DENIED\\n' > build/s1.txt", description: 'write denied consumer marker' } },
        { text: 'P2S bash deny done' },
      ] },
      { contains: 'P2S-HELLO', responses: [{ text: 'hello guard service' }] },
    ],
  }) + '\n')
  web = await startWeb({ world, patchPath: patch, evidenceDir: EVIDENCE, label: 'p2s', scriptPath: script, modelLog: join(EVIDENCE, 'model.jsonl') })
  launchToken = new URL(web.launchUrl).searchParams.get('token') ?? ''
  browser = await launchFirefox(join(EVIDENCE, 'browser-home'))
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } })
  const page = await context.newPage()
  page.on('pageerror', error => check('p2s-browser-uncaught-error', false, error.message))
  const guardResponses = []
  page.on('response', async response => {
    if (!response.url().includes('/dsh-session-guard/')) return
    try { guardResponses.push({ status: response.status(), body: await response.text() }) } catch {}
  })
  await page.goto(web.launchUrl, { waitUntil: 'load', timeout: 30_000 })
  await wait(1500)
  const cont = page.getByRole('button', { name: /Continue/i })
  if (await cont.count()) { await cont.first().click(); await wait(400) }
  const preset = page.getByRole('button', { name: /Standard mode|受限会话/i }).first()
  await preset.click(); await wait(300)
  await page.getByText('受限会话', { exact: true }).first().click(); await wait(500)
  const send = async text => {
    await page.locator('[contenteditable="true"]').first().fill(text)
    await page.getByRole('button', { name: /Send message/i }).first().click()
  }
  const consumer = async payload => {
    const response = await page.evaluate(async payload => {
      const result = await fetch('/api/p2-consumer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
      return { status: result.status, body: await result.json() }
    }, payload)
    return response
  }
  const selected = readJsonl(observerLog).find(entry => entry.event === 'preset-selected')?.sessionId
  const untrusted = await (async () => {
    const response = await page.evaluate(async payload => {
      const result = await fetch('/api/p2-consumer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
      return { status: result.status, body: await result.json() }
    }, { action: 'establish', sessionId: selected, consumer: 'untrusted-probe', tools: ['read'] })
    return response
  })()
  check('p2s-untrusted-session-refused', untrusted.body?.ok === false && untrusted.body.error?.code === 'UNAVAILABLE', JSON.stringify(untrusted.body))
  await send('P2S-HELLO')
  const review = page.getByRole('button', { name: /Review permissions|查看权限/i })
  await review.first().waitFor({ state: 'visible', timeout: 15_000 })
  await review.first().click()
  const confirm = page.getByRole('button', { name: /Save to workspace and enable|保存到工作区并启用/i })
  await confirm.first().waitFor({ state: 'visible', timeout: 10_000 })
  await confirm.first().click()
  const trusted = page.getByText(/^(Trusted|已信任)$/).first()
  await trusted.waitFor({ state: 'visible', timeout: 10_000 })
  check('p2s-policy-trusted', await trusted.isVisible(), 'Guard policy confirmed')
  const sessionBody = guardResponses.map(entry => entry.body).join('\n')
  const sessionId = /"id":"(session-[^"]+)"/.exec(sessionBody)?.[1]
  check('p2s-session-found', typeof sessionId === 'string', sessionId ?? sessionBody.slice(0, 300))

  const caps = await consumer({ action: 'capabilities' })
  check('p2s-consumer-service-available', caps.status === 200 && caps.body?.ok === true && caps.body.value?.protocol?.major === 1 && caps.body.value.tools.includes('bash'), JSON.stringify(caps))
  const established = await consumer({ action: 'establish', sessionId, consumer: 'p2-test-consumer', tools: ['read'] })
  const leaseId = established.body?.value?.leaseId
  check('p2s-lease-established', established.body?.ok === true && typeof leaseId === 'string' && established.body.value.revision === 1 && JSON.stringify(established.body.value.tools) === '["read"]', JSON.stringify(established.body))

  await send('P2S-BASH-DENY')
  await page.getByText('P2S bash deny done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  check('p2s-consumer-denies-unlisted-tool', !existsSync(join(workspace, 'build', 's1.txt')), 'build/s1.txt must not exist')

  const update = await consumer({ action: 'update', leaseId, expectedRevision: 1, tools: ['read', 'bash'] })
  check('p2s-permission-change', update.body?.ok === true && update.body.value.revision === 2 && JSON.stringify(update.body.value.tools) === '["bash","read"]', JSON.stringify(update.body))
  const stale = await consumer({ action: 'update', leaseId, expectedRevision: 1, tools: ['read'] })
  check('p2s-stale-revision-conflict', stale.body?.ok === false && stale.body.error.code === 'REVISION_CONFLICT' && stale.body.error.currentRevision === 2, JSON.stringify(stale.body))

  await send('P2S-BASH-ALLOW')
  await page.getByText('P2S bash allow done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  check('p2s-permission-change-effective', existsSync(join(workspace, 'build', 's2.txt')) && readFileSync(join(workspace, 'build', 's2.txt'), 'utf8') === 'P2S_BASH_ALLOWED\n', 'allowed consumer bash ran')

  const observer = readJsonl(observerLog)
  const results = observer.filter(entry => entry.event === 'tool-result' && entry.sessionId === sessionId)
  const denied = results.find(entry => entry.tool === 'bash' && entry.isError === true && /consumer|lease|not include|denied/i.test(entry.text))
  const allowed = results.find(entry => entry.tool === 'bash' && entry.isError === false && entry.arguments?.command?.includes('s2.txt'))
  check('p2s-denial-is-real', denied !== undefined, JSON.stringify(denied))
  check('p2s-allow-is-real', allowed !== undefined, JSON.stringify(allowed))

  const revoked = await consumer({ action: 'revoke', leaseId })
  check('p2s-revoke', revoked.body?.ok === true && revoked.body.value.state === 'revoked' && revoked.body.value.tools.length === 0, JSON.stringify(revoked.body))
  await send('P2S-READ-REVOKED')
  await page.getByText('P2S read revoked done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  const revokedObserver = readJsonl(observerLog)
  const revokedRead = revokedObserver.find(entry => entry.event === 'tool-result' && entry.sessionId === sessionId
    && entry.tool === 'read' && entry.isError === true && /session guard lease revoked/.test(entry.text))
  check('p2s-revoke-blocks-tools', revokedRead !== undefined, JSON.stringify(revokedRead))
  const afterRevoke = await consumer({ action: 'establish', sessionId, consumer: 'p2-test-consumer', tools: ['read'] })
  check('p2s-revoked-lease-blocks-reestablish', afterRevoke.body?.ok === false && afterRevoke.body.error?.code === 'CONFLICT', JSON.stringify(afterRevoke.body))
  const closed = await consumer({ action: 'close', leaseId })
  check('p2s-close', closed.body?.ok === true && closed.body.value.state === 'closed', JSON.stringify(closed.body))
  const closedAgain = await consumer({ action: 'close', leaseId })
  check('p2s-close-idempotent', closedAgain.body?.ok === true && closedAgain.body.value.state === 'closed', JSON.stringify(closedAgain.body))
  // Re-arm the user Guard binding through the public status route, then prove
  // the consumer lease still blocks new calls until a new lease is established.
  const closedStatus = await page.evaluate(async id => {
    const response = await fetch('/dsh-session-guard/status', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'id=' + encodeURIComponent(id),
    })
    return response.json()
  }, sessionId)
  await send('P2S-READ-CLOSED')
  await page.getByText('P2S read closed done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  const closedObserver = readJsonl(observerLog)
  const closedRead = closedObserver.find(entry => entry.event === 'tool-result' && entry.sessionId === sessionId
    && entry.tool === 'read' && entry.isError === true && /lease closed/i.test(entry.text))
  check('p2s-close-blocks-tools', closedRead !== undefined, JSON.stringify({ closedStatus, closedRead }))
  const reestablished = await consumer({ action: 'establish', sessionId, consumer: 'p2-test-consumer', tools: ['read'] })
  const newLeaseId = reestablished.body?.value?.leaseId
  check('p2s-close-allows-reestablish', reestablished.body?.ok === true && typeof newLeaseId === 'string' && newLeaseId !== leaseId, JSON.stringify(reestablished.body))
  await send('P2S-READ-REESTABLISHED')
  await page.getByText('P2S read reestablished done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  const reObserver = readJsonl(observerLog)
  const reRead = reObserver.find(entry => entry.event === 'tool-result' && entry.sessionId === sessionId
    && entry.tool === 'read' && entry.isError === false && entry.text.includes('P2S_ALLOWED'))
  check('p2s-reestablished-lease-restores-read', reRead !== undefined, JSON.stringify(reRead))
  if (newLeaseId) await consumer({ action: 'close', leaseId: newLeaseId })
  const consumerLogRows = readJsonl(consumerLog)
  check('p2s-consumer-plugin-observed', consumerLogRows.filter(entry => entry.event === 'action').length >= 6, JSON.stringify(consumerLogRows.slice(-4)))
  await page.screenshot({ path: join(EVIDENCE, 'ui.png'), fullPage: true })
} catch (error) {
  check('p2s-fatal', false, error?.stack ?? String(error))
} finally {
  if (browser) await browser.close().catch(() => {})
  if (web) { const exit = await web.stop(); check('p2s-web-exit-zero', exit?.code === 0, JSON.stringify(exit)) }
  if (world) { const removed = world.cleanup(); check('p2s-cleanup', KEEP ? existsSync(world.root) : !existsSync(world.root), world.root) }
  const reportPath = join(EVIDENCE, 'report.json')
  report.finishedAt = new Date().toISOString(); report.ok = !failed
  const writeReport = () => { let text = JSON.stringify(report, null, 2) + '\n'; if (launchToken !== '') text = text.split(launchToken).join('<redacted>'); writeFileSync(reportPath, text) }
  writeReport()
  const textFiles = readdirSync(EVIDENCE).filter(name => /\.(log|json|txt|html|md|ya?ml)$/.test(name))
  const leaked = launchToken !== '' && textFiles.some(name => { try { return readFileSync(join(EVIDENCE, name), 'utf8').includes(launchToken) } catch { return false } })
  check('p2s-token-not-persisted', leaked === false, 'launch token absent from evidence text files')
  report.ok = !failed; writeReport()
  console.log(`\n${failed ? 'FAILED' : 'PASSED'} ${CHECKS.length} checks. Evidence: ${EVIDENCE}/report.json`)
  process.exit(failed ? 2 : 0)
}
