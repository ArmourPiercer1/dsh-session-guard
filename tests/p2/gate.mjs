#!/usr/bin/env node
// P2 approval gate integration: real built Guard, real host approval waterfall,
// real approval answerer, real controlled tools; only the LLM is scripted.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { HOST_BIN, pluginUrl } from '../p0/lib/host.mjs'
import { createEvidenceDir, createWorld, isolatedEnv, stamp, writePatch } from '../p0/lib/world.mjs'
import { launchFirefox, startWeb, redact } from '../p0/lib/web.mjs'
import { readJsonl } from '../p0/lib/sdk.mjs'

const KEEP = process.argv.includes('--keep')
const EVIDENCE = createEvidenceDir('p2-gate', stamp())
const CHECKS = []
let failed = false
let launchToken = ''
const report = { phase: 'P2', experiment: 'approval-gate', startedAt: new Date().toISOString(), evidenceDir: EVIDENCE, checks: [] }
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

let world, web, browser, http
try {
  const archive = latestGuardArchive()
  check('p2-built-archive', archive !== undefined, archive ?? 'run npm run build first')
  if (archive === undefined) throw new Error('missing Guard build; run npm run build')
  report.archive = archive
  world = createWorld({ label: 'p2-gate', keep: KEEP })
  chmodSync(world.home, 0o700)
  const help = spawnSync(process.execPath, [HOST_BIN, '--profile', 'web', '--help'], { cwd: world.workspace, env: isolatedEnv(world), encoding: 'utf8', timeout: 120_000 })
  check('p2-web-profile-initialized', help.status === 0, help.stderr.slice(-300))
  const installed = spawnSync(process.execPath, [HOST_BIN, 'plugin', '--profile', 'web', 'add', '--offline', '--ignore-scripts', archive], { cwd: world.root, env: isolatedEnv(world), encoding: 'utf8', timeout: 180_000 })
  check('p2-real-install', installed.status === 0, `${installed.stdout.slice(-200)}\n${installed.stderr.slice(-300)}`)

  const documents = join(world.root, 'documents')
  const workspace = join(documents, 'deepseek-harness', 'default-workspace')
  for (const dir of ['allowed', 'secret', 'build', '.dsh-guard']) mkdirSync(join(workspace, dir), { recursive: true })
  const allowedFile = join(workspace, 'allowed', 'data.txt')
  writeFileSync(allowedFile, 'P2_ALLOWED_LINE\nP2_GREP_LINE\n')
  const deniedFile = join(workspace, 'secret', 'data.txt')
  writeFileSync(deniedFile, 'P2_ASKED_SECRET\n')
  const policy = join(workspace, '.dsh-guard', 'policy.yaml')
  writeFileSync(policy, `version: 1
sandboxBackend: landlock
tools:
  read:
    read:
      allow: [allowed]
      ask: [secret]
  grep:
    read:
      allow: [allowed]
    execute: ask
  bash:
    read:
      allow: [allowed]
    write:
      allow: [build]
    execute: ask
  web_fetch:
    web: ask
`)
  http = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('P2_WEB_FETCH_MARKER\n')
  })
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve))
  const httpPort = http.address().port
  const webUrl = `http://127.0.0.1:${httpPort}/marker`
  const answererLog = join(EVIDENCE, 'answerer.jsonl')
  const modePath = join(EVIDENCE, 'answer-mode.txt')
  writeFileSync(modePath, 'allow\n')
  const preModePath = join(EVIDENCE, 'pre-execute-mode.txt')
  writeFileSync(preModePath, 'pass\n')
  const observerLog = join(EVIDENCE, 'observer.jsonl')
  const patch = join(EVIDENCE, 'p2.patch.yml')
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
    - id: p2-approval-answerer
      name: '${pathToFileURL(join(process.cwd(), 'tests', 'p2', 'plugins', 'approval-answerer.mjs')).href}'
      config:
        log: '${answererLog}'
        mode: '${modePath}'
    - id: p2-pre-execute-allow
      name: '${pathToFileURL(join(process.cwd(), 'tests', 'p2', 'plugins', 'pre-execute-allow.mjs')).href}'
      config:
        mode: '${preModePath}'
`)
  const script = join(EVIDENCE, 'script.json')
  writeFileSync(script, JSON.stringify({
    contextWindow: 100000,
    rules: [
      { contains: 'P2-BYPASS-PRE', responses: [
        { tool: 'bash', args: { command: "printf 'P2_BYPASS\n' > build/bypass.txt", description: 'write bypass marker' } },
        { text: 'P2 bypass prevented done' },
      ] },
      { contains: 'P2-SHELL-UNAVAILABLE', responses: [
        { tool: 'bash', args: { command: "printf 'P2_UNAVAILABLE\n' > build/unavailable.txt", description: 'write unavailable marker' } },
        { text: 'P2 shell unavailable done' },
      ] },
      { contains: 'P2-SHELL-CANCEL', responses: [
        { tool: 'bash', args: { command: "printf 'P2_CANCELLED\n' > build/cancel.txt", description: 'write cancel marker' } },
        { text: 'P2 shell cancel done' },
      ] },
      { contains: 'P2-SHELL-ALLOW-2', responses: [
        { tool: 'bash', args: { command: "printf 'P2_SHELL_ALLOW_2\n' > build/shell2.txt", description: 'write second approved marker' } },
        { text: 'P2 shell allow2 done' },
      ] },
      { contains: 'P2-WEB-ASK', responses: [
        { tool: 'web_fetch', args: { url: webUrl } }, { text: 'P2 web done' },
      ] },
      { contains: 'P2-GREP-ASK', responses: [
        { tool: 'grep', args: { pattern: 'P2_GREP_LINE', path: 'allowed' } }, { text: 'P2 grep done' },
      ] },
      { contains: 'P2-FS-ASK', responses: [
        { tool: 'read', args: { file_path: deniedFile } }, { text: 'P2 fs done' },
      ] },
      { contains: 'P2-SHELL-ALLOW', responses: [
        { tool: 'bash', args: { command: "printf 'P2_SHELL_APPROVED\\n' > build/shell.txt", description: 'write approved shell marker' } },
        { text: 'P2 shell allow done' },
      ] },
      { contains: 'P2-SHELL-REJECT', responses: [
        { tool: 'bash', args: { command: "printf 'P2_SHELL_REJECTED\\n' > build/rejected.txt", description: 'write rejected shell marker' } },
        { text: 'P2 shell reject done' },
      ] },
      { contains: 'P2-SHELL-HUMAN-REJECT', responses: [
        { tool: 'bash', args: { command: "printf 'P2_HUMAN_REJECTED\\n' > build/human-rejected.txt", description: 'write human rejected marker' } },
        { text: 'P2 human reject done' },
      ] },
      { contains: 'P2-SHELL-HUMAN-ALLOW', responses: [
        { tool: 'bash', args: { command: "printf 'P2_HUMAN_APPROVED\\n' > build/human-allowed.txt", description: 'write human approved marker' } },
        { text: 'P2 human allow done' },
      ] },
      { contains: 'P2-GUARD-HELLO', responses: [{ text: 'hello guard' }] },
    ],
  }) + '\n')
  web = await startWeb({ world, patchPath: patch, evidenceDir: EVIDENCE, label: 'p2', scriptPath: script, modelLog: join(EVIDENCE, 'model.jsonl') })
  launchToken = new URL(web.launchUrl).searchParams.get('token') ?? ''
  browser = await launchFirefox(join(EVIDENCE, 'browser-home'))
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } })
  const page = await context.newPage()
  page.on('pageerror', error => check('p2-browser-uncaught-error', false, error.message))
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
  await send('P2-GUARD-HELLO')
  const review = page.getByRole('button', { name: /Review permissions|查看权限/i })
  await review.first().waitFor({ state: 'visible', timeout: 15_000 })
  await review.first().click()
  const confirm = page.getByRole('button', { name: /Save to workspace and enable|保存到工作区并启用/i })
  await confirm.first().waitFor({ state: 'visible', timeout: 10_000 })
  await confirm.first().click()
  const trusted = page.getByText(/^(Trusted|已信任)$/).first()
  await trusted.waitFor({ state: 'visible', timeout: 10_000 })
  check('p2-policy-trusted', await trusted.isVisible(), 'Guard policy confirmed and previewed')
  // Real host approval card, not the test answerer: answer Allow once.
  writeFileSync(modePath, 'pass\n')
  await send('P2-SHELL-HUMAN-ALLOW')
  const approvalCard = page.locator('[data-approval-key]').first()
  await approvalCard.waitFor({ state: 'visible', timeout: 15_000 })
  const humanCardText = await approvalCard.innerText()
  check('p2-human-card-shows-command', humanCardText.includes('P2_HUMAN_APPROVED'), humanCardText)
  await approvalCard.getByRole('button', { name: /Allow once|允许一次/i }).click()
  await page.getByText('P2 human allow done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  check('p2-human-allowed-shell-side-effect', readFileSync(join(workspace, 'build', 'human-allowed.txt'), 'utf8') === 'P2_HUMAN_APPROVED\n', 'human-allowed.txt written after UI allow')
  // Real host approval card: answer Reject and prove no shell side effect.
  await send('P2-SHELL-HUMAN-REJECT')
  const rejectCard = page.locator('[data-approval-key]').first()
  await rejectCard.waitFor({ state: 'visible', timeout: 15_000 })
  await rejectCard.getByRole('button', { name: /^(Reject|拒绝)$/i }).click()
  await page.getByText('P2 human reject done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  check('p2-human-rejected-shell-no-side-effect', !existsSync(join(workspace, 'build', 'human-rejected.txt')), 'human-rejected.txt must not exist')

  // Rejected shell: the approval channel refuses; no shell-side marker may exist.
  writeFileSync(modePath, 'reject\n')
  await send('P2-SHELL-REJECT')
  await page.getByText('P2 shell reject done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  check('p2-rejected-shell-no-side-effect', !existsSync(join(workspace, 'build', 'rejected.txt')), 'build/rejected.txt must not exist')

  // Approved shell: one allow-once grant lets the real controlled bash run.
  writeFileSync(modePath, 'allow\n')
  await send('P2-SHELL-ALLOW')
  await page.getByText('P2 shell allow done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  const shellMarker = join(workspace, 'build', 'shell.txt')
  check('p2-approved-shell-side-effect', existsSync(shellMarker) && readFileSync(shellMarker, 'utf8') === 'P2_SHELL_APPROVED\n', shellMarker)

  // Approved FS read through the ask path.
  await send('P2-FS-ASK')
  await page.getByText('P2 fs done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  // Approved subprocess (grep) through the execute ask path.
  await send('P2-GREP-ASK')
  await page.getByText('P2 grep done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  // Approved Web tool through the web ask path.
  await send('P2-WEB-ASK')
  await page.getByText('P2 web done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  // A second shell call must ask again rather than reuse a prior grant.
  writeFileSync(modePath, 'allow\n')
  await send('P2-SHELL-ALLOW-2')
  await page.getByText('P2 shell allow2 done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  // Cancel and unavailable channels fail closed.
  writeFileSync(modePath, 'cancel\n')
  await send('P2-SHELL-CANCEL')
  await page.getByText('P2 shell cancel done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  writeFileSync(modePath, 'unavailable\n')
  await send('P2-SHELL-UNAVAILABLE')
  await page.getByText('P2 shell unavailable done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  // Hostile pre-execute short-circuit: the Guard pre-execute handler is not
  // called, so the owned reader's guard must deny the ask tool.
  const requestsBeforeBypass = readJsonl(answererLog).filter(entry => entry.event === 'request').length
  writeFileSync(preModePath, 'allow\n')
  await send('P2-BYPASS-PRE')
  await page.getByText('P2 bypass prevented done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  await wait(300)

  const answerer = readJsonl(answererLog)
  const observer = readJsonl(observerLog)
  const model = readJsonl(join(EVIDENCE, 'model.jsonl'))
  const requests = answerer.filter(entry => entry.event === 'request')
  check('p2-human-approval-requests-used', requests.some(entry => entry.tool === 'bash' && entry.mode === 'pass' && entry.reason?.includes('P2_HUMAN_APPROVED'))
    && requests.some(entry => entry.tool === 'bash' && entry.mode === 'pass' && entry.reason?.includes('P2_HUMAN_REJECTED')), JSON.stringify(requests.filter(entry => entry.mode === 'pass')))
  check('p2-answerer-asked', requests.some(entry => entry.tool === 'bash' && entry.mode === 'reject')
    && requests.some(entry => entry.tool === 'read' && entry.mode === 'allow')
    && requests.some(entry => entry.tool === 'grep' && entry.mode === 'allow')
    && requests.some(entry => entry.tool === 'web_fetch' && entry.mode === 'allow'), JSON.stringify(requests))
  const bashAllowOne = requests.find(entry => entry.tool === 'bash' && entry.reason?.includes('P2_SHELL_APPROVED'))
  const bashAllowTwo = requests.find(entry => entry.tool === 'bash' && entry.reason?.includes('P2_SHELL_ALLOW_2'))
  const readRequest = requests.find(entry => entry.tool === 'read')
  const grepRequest = requests.find(entry => entry.tool === 'grep')
  const webRequest = requests.find(entry => entry.tool === 'web_fetch')
  check('p2-approval-reason-shows-command', bashAllowOne?.reason?.includes('command:') === true
    && bashAllowOne.displayReason?.en?.includes('P2_SHELL_APPROVED') === true
    && bashAllowOne.displayReason?.zh?.includes('P2_SHELL_APPROVED') === true, JSON.stringify(bashAllowOne))
  check('p2-approval-reason-shows-second-command', bashAllowTwo?.reason?.includes('P2_SHELL_ALLOW_2') === true, JSON.stringify(bashAllowTwo))
  check('p2-approval-reason-shows-read-path', readRequest?.reason?.includes('secret/data.txt') === true, JSON.stringify(readRequest))
  check('p2-approval-reason-shows-grep-pattern', grepRequest?.reason?.includes('P2_GREP_LINE') === true, JSON.stringify(grepRequest))
  check('p2-approval-reason-shows-web-url', webRequest?.reason?.includes(webUrl) === true, JSON.stringify(webRequest))
  const guardSession = requests.find(entry => entry.sessionId)?.sessionId
  const results = observer.filter(entry => entry.event === 'tool-result' && entry.sessionId === guardSession)
  const shellResults = results.filter(entry => entry.tool === 'bash')
  check('p2-repeat-call-asks-again', requests.filter(entry => entry.tool === 'bash' && entry.mode === 'allow').length >= 2
    && existsSync(join(workspace, 'build', 'shell2.txt')), JSON.stringify(requests.filter(entry => entry.tool === 'bash')))
  const cancelBash = shellResults.find(entry => entry.arguments?.command?.includes('P2_CANCELLED'))
  const unavailableBash = shellResults.find(entry => entry.arguments?.command?.includes('P2_UNAVAILABLE'))
  check('p2-cancel-shell-denied', cancelBash?.isError === true && !existsSync(join(workspace, 'build', 'cancel.txt')), JSON.stringify(cancelBash))
  check('p2-unavailable-shell-denied', unavailableBash?.isError === true && !existsSync(join(workspace, 'build', 'unavailable.txt')), JSON.stringify(unavailableBash))
  const bypassBash = shellResults.find(entry => entry.arguments?.command?.includes('P2_BYPASS'))
  check('p2-pre-execute-bypass-blocked', bypassBash?.isError === true && /managed approval required/.test(bypassBash.text)
    && !existsSync(join(workspace, 'build', 'bypass.txt')), JSON.stringify(bypassBash))
  check('p2-bypass-produces-no-approval-request', requests.length === requestsBeforeBypass + 0 && requestsBeforeBypass > 0, JSON.stringify({ requestsBeforeBypass, total: requests.length }))
  const rejectedBash = results.find(entry => entry.tool === 'bash' && entry.arguments?.command?.includes('rejected') && entry.isError === true)
  const approvedBash = results.find(entry => entry.tool === 'bash' && entry.arguments?.command?.includes('shell.txt') && entry.isError === false)
  const secretRead = results.find(entry => entry.tool === 'read' && entry.text.includes('P2_ASKED_SECRET'))
  const grep = results.find(entry => entry.tool === 'grep' && entry.text.includes('P2_GREP_LINE'))
  const webFetch = results.find(entry => entry.tool === 'web_fetch' && entry.text.includes('P2_WEB_FETCH_MARKER'))
  check('p2-rejected-bash-denied', rejectedBash !== undefined, JSON.stringify(rejectedBash))
  check('p2-approved-bash-result', approvedBash !== undefined, JSON.stringify(approvedBash))
  const bashOneRequest = requests.find(entry => entry.tool === 'bash' && entry.reason?.includes('P2_SHELL_APPROVED'))
  check('p2-approval-call-correlated', approvedBash?.callId !== undefined && approvedBash.callId === bashOneRequest?.callId, JSON.stringify({ requestCallId: bashOneRequest?.callId, resultCallId: approvedBash?.callId }))
  check('p2-approved-fs-result', secretRead !== undefined, JSON.stringify(secretRead))
  check('p2-approved-grep-result', grep !== undefined, JSON.stringify(grep))
  check('p2-approved-web-result', webFetch !== undefined, JSON.stringify(webFetch))
  const guardRequests = model.filter(entry => entry.type === 'request' && entry.sessionId === guardSession)
  check('p2-guard-model-requests', guardRequests.length >= 6, JSON.stringify(guardRequests.map(entry => ({ rule: entry.rule, tools: entry.toolNames }))))
  await page.screenshot({ path: join(EVIDENCE, 'ui.png'), fullPage: true })
} catch (error) {
  check('p2-fatal', false, error?.stack ?? String(error))
} finally {
  if (http) await new Promise(resolve => http.close(resolve))
  if (browser) await browser.close().catch(() => {})
  if (web) { const exit = await web.stop(); check('p2-web-exit-zero', exit?.code === 0, JSON.stringify(exit)) }
  if (world) { const removed = world.cleanup(); check('p2-cleanup', KEEP ? existsSync(world.root) : !existsSync(world.root), world.root) }
  const reportPath = join(EVIDENCE, 'report.json')
  report.finishedAt = new Date().toISOString(); report.ok = !failed
  const writeReport = () => { let text = JSON.stringify(report, null, 2) + '\n'; if (launchToken !== '') text = text.split(launchToken).join('<redacted>'); writeFileSync(reportPath, text) }
  writeReport()
  const textFiles = readdirSync(EVIDENCE).filter(name => /\.(log|json|txt|html|md|ya?ml)$/.test(name))
  const leaked = launchToken !== '' && textFiles.some(name => { try { return readFileSync(join(EVIDENCE, name), 'utf8').includes(launchToken) } catch { return false } })
  check('p2-token-not-persisted', leaked === false, 'launch token absent from evidence text files')
  report.ok = !failed; writeReport()
  console.log(`\n${failed ? 'FAILED' : 'PASSED'} ${CHECKS.length} checks. Evidence: ${EVIDENCE}/report.json`)
  process.exit(failed ? 2 : 0)
}
