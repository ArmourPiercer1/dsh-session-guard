#!/usr/bin/env node
// P6 real-host approval-card test: real Web host, real Firefox approval cards,
// real host approval waterfall; only the LLM and the tool bodies are scripted.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { HOST_BIN, pluginUrl } from '../p0/lib/host.mjs'
import { createEvidenceDir, createWorld, isolatedEnv, stamp, writePatch } from '../p0/lib/world.mjs'
import { launchFirefox, startWeb, redact } from '../p0/lib/web.mjs'
import { readJsonl } from '../p0/lib/sdk.mjs'

const EVIDENCE = createEvidenceDir('p6-approval-card', stamp())
const report = { phase: 'P6', experiment: 'approval-card', startedAt: new Date().toISOString(), evidenceDir: EVIDENCE, checks: [] }
let failed = false
let launchToken = ''
function check(id, condition, detail) {
  let text = detail === undefined ? '' : redact(String(detail))
  if (launchToken !== '') text = text.split(launchToken).join('<redacted>')
  const item = { id, ok: condition === true, detail: text.slice(0, 900) }
  report.checks.push(item)
  if (!item.ok) failed = true
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${id}${item.detail ? ` — ${item.detail}` : ''}`)
  return item.ok
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const latestGuardArchive = () => {
  const root = join(process.cwd(), '.artifacts', 'v040', 'packages')
  if (!existsSync(root)) return undefined
  const found = []
  for (const dir of readdirSync(root)) {
    if (!dir.startsWith('guard-')) continue
    const file = join(root, dir, 'dsh-session-guard.tgz')
    if (existsSync(file)) found.push({ file, mtime: statSync(file).mtimeMs })
  }
  return found.sort((a, b) => b.mtime - a.mtime)[0]?.file
}
const logLines = path => existsSync(path) ? readJsonl(path) : []
async function waitFor(predicate, timeoutMs = 10_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true
    await wait(100)
  }
  return false
}

let world, web, browser
try {
  const archive = latestGuardArchive()
  check('p6-card-built-archive', archive !== undefined, archive ?? 'run npm run build first')
  if (archive === undefined) throw new Error('missing Guard build; run npm run build')
  report.archive = archive
  world = createWorld({ label: 'p6-card', keep: false })
  chmodSync(world.home, 0o700)
  const help = spawnSync(process.execPath, [HOST_BIN, '--profile', 'web', '--help'], { cwd: world.workspace, env: isolatedEnv(world), encoding: 'utf8', timeout: 120_000 })
  check('p6-card-web-profile-initialized', help.status === 0, help.stderr.slice(-300))
  const installed = spawnSync(process.execPath, [HOST_BIN, 'plugin', '--profile', 'web', 'add', '--offline', '--ignore-scripts', archive], { cwd: world.root, env: isolatedEnv(world), encoding: 'utf8', timeout: 180_000 })
  check('p6-card-real-install', installed.status === 0, `${installed.stdout.slice(-200)}\n${installed.stderr.slice(-300)}`)

  const documents = join(world.root, 'documents')
  const workspace = join(documents, 'deepseek-harness', 'default-workspace')
  for (const dir of ['allowed', '.dsh-guard', '.dsh/skills/card-skill', '.dsh/skills/card-skill-deny']) mkdirSync(join(workspace, dir), { recursive: true })
  writeFileSync(join(workspace, 'allowed', 'data.txt'), 'P6_CARD_ALLOWED\n')
  writeFileSync(join(workspace, '.dsh-guard', 'policy.yaml'), `version: 1
sandboxBackend: landlock
tools:
  read:
    read:
      allow: [allowed]
externalTools:
  card_allow: allow
  card_ask: ask
  card_ask_repeat: ask
  card_deny: deny
  mcp__card0__echo: ask
  mcp__card0__label: allow
skills:
  card-skill: ask
  card-skill-deny: deny
`)
  writeFileSync(join(workspace, '.dsh/skills/card-skill/SKILL.md'),
    '---\nname: card-skill\ndescription: P6 approval card skill.\n---\n\nCARD_SKILL_BODY\n')
  writeFileSync(join(workspace, '.dsh/skills/card-skill-deny/SKILL.md'),
    '---\nname: card-skill-deny\ndescription: P6 denied approval card skill.\n---\n\nCARD_SKILL_DENIED_BODY\n')

  const markerLog = join(EVIDENCE, 'card-tools.jsonl')
  const observerLog = join(EVIDENCE, 'card-observer.jsonl')
  const mcpCallLog = join(EVIDENCE, 'mcp-call.jsonl')
  const mcpMountLog = join(EVIDENCE, 'mcp-mount.jsonl')
  const answererLog = join(EVIDENCE, 'answerer.jsonl')
  const modePath = join(EVIDENCE, 'answer-mode.txt')
  writeFileSync(modePath, 'pass\n')
  const patch = join(EVIDENCE, 'p6-card.patch.yml')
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
    - id: p6-card-tools
      name: '${pathToFileURL(join(process.cwd(), 'tests', 'p6', 'plugins', 'card-tools.mjs')).href}'
      config:
        log: '${markerLog}'
    - id: p6-card-observer
      name: '${pathToFileURL(join(process.cwd(), 'tests', 'p6', 'plugins', 'card-observer.mjs')).href}'
      config:
        log: '${observerLog}'
        watch: [skill, card_allow, card_ask, card_ask_repeat, card_deny, mcp__card0__echo]
    - id: p6-mcp-mount
      name: '${pathToFileURL(join(process.cwd(), 'tests', 'p6', 'plugins', 'mcp-mount.mjs')).href}'
      config:
        count: 1
        toolCounts: [2]
        prefix: card
        cwd: '${workspace}'
        clientPath: '${join(process.cwd(), 'tests', 'homes', 'p0', 'install', 'node_modules', '@deepseek-ai', 'dsh-mcp-client', 'lib', 'index.js')}'
        serverPath: '${join(process.cwd(), 'tests', 'p6', 'plugins', 'mcp-server.mjs')}'
        serverLog: '${mcpCallLog}'
        log: '${mcpMountLog}'
    - id: p2-approval-answerer
      name: '${pathToFileURL(join(process.cwd(), 'tests', 'p2', 'plugins', 'approval-answerer.mjs')).href}'
      config:
        log: '${answererLog}'
        mode: '${modePath}'
`)
  const script = join(EVIDENCE, 'script.json')
  writeFileSync(script, JSON.stringify({
    contextWindow: 100000,
    rules: [
      { contains: 'P6-CARD-TIMEOUT', responses: [{ tool: 'card_ask', args: { marker: 'EXT_TIMEOUT' } }, { text: 'p6 card timeout done' }] },
      { contains: 'P6-CARD-MCP-LABEL', responses: [{ tool: 'mcp__card0__label', args: {} }, { text: 'p6 card mcp label done' }] },
      { contains: 'P6-CARD-MCP-REJECT', responses: [{ tool: 'mcp__card0__echo', args: { text: 'mcp-reject' } }, { text: 'p6 card mcp reject done' }] },
      { contains: 'P6-CARD-MCP-ALLOW', responses: [{ tool: 'mcp__card0__echo', args: { text: 'mcp-allow' } }, { text: 'p6 card mcp allow done' }] },
      { contains: 'P6-CARD-LONG-TEXT', responses: [{ tool: 'card_ask', args: { marker: 'LONG_MARK_' + 'X'.repeat(2000) } }, { text: 'p6 card long text done' }] },
      { contains: 'P6-CARD-SAFE-TEXT', responses: [{ tool: 'card_ask', args: { marker: 'P6_SAFE\u202e\nLINE' } }, { text: 'p6 card safe text done' }] },
      { contains: 'P6-CARD-UNAVAILABLE', responses: [{ tool: 'skill', args: { name: 'card-skill' } }, { text: 'p6 card unavailable done' }] },
      { contains: 'P6-CARD-CANCEL', responses: [{ tool: 'card_ask', args: { marker: 'EXT_CANCEL' } }, { text: 'p6 card cancel done' }] },
      { contains: 'P6-CARD-DENY', responses: [{ tool: 'card_deny', args: { marker: 'EXT_DENY' } }, { text: 'p6 card deny done' }] },
      { contains: 'P6-CARD-SKILL-REJECT', responses: [{ tool: 'skill', args: { name: 'card-skill' } }, { text: 'p6 card skill reject done' }] },
      { contains: 'P6-CARD-SKILL-ALLOW', responses: [{ tool: 'skill', args: { name: 'card-skill' } }, { text: 'p6 card skill allow done' }] },
      { contains: 'P6-CARD-EXTERNAL-REJECT', responses: [{ tool: 'card_ask_repeat', args: { marker: 'EXT_REJECT' } }, { text: 'p6 card external reject done' }] },
      { contains: 'P6-CARD-EXTERNAL-REPEAT', responses: [{ tool: 'card_ask', args: { marker: 'EXT_REPEAT' } }, { text: 'p6 card external repeat done' }] },
      { contains: 'P6-CARD-EXTERNAL-ALLOW', responses: [{ tool: 'card_ask', args: { marker: 'EXT_ALLOW' } }, { text: 'p6 card external allow done' }] },
      { contains: 'P6-CARD-HELLO', responses: [{ text: 'hello p6 card' }] },
    ],
  }) + '\n')
  web = await startWeb({ world, patchPath: patch, evidenceDir: EVIDENCE, label: 'p6-card', scriptPath: script, modelLog: join(EVIDENCE, 'model.jsonl') })
  launchToken = new URL(web.launchUrl).searchParams.get('token') ?? ''
  browser = await launchFirefox(join(EVIDENCE, 'browser-home'))
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } })
  const page = await context.newPage()
  page.on('pageerror', error => check('p6-card-browser-uncaught-error', false, error.message))
  await page.goto(web.launchUrl, { waitUntil: 'load', timeout: 30_000 })
  await wait(1500)
  const mcpReady = await waitFor(() => logLines(mcpMountLog).some(entry => entry.event === 'tools' && entry.names?.includes('mcp__card0__echo')), 10_000)
  check('p6-card-mcp-registered', mcpReady, 'MCP server must register before human confirmation')
  const cont = page.getByRole('button', { name: /Continue/i })
  if (await cont.count()) { await cont.first().click(); await wait(400) }
  await page.getByRole('button', { name: /Standard mode|受限会话/i }).first().click(); await wait(300)
  await page.getByText('受限会话', { exact: true }).first().click(); await wait(500)
  const send = async text => {
    await page.locator('[contenteditable="true"]').first().fill(text)
    await page.getByRole('button', { name: /Send message/i }).first().click()
  }
  const done = async text => page.getByText(text, { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  const nextCard = async () => {
    const card = page.locator('[data-approval-key]').first()
    await card.waitFor({ state: 'visible', timeout: 15_000 })
    return { card, text: await card.innerText(), key: await card.getAttribute('data-approval-key') }
  }
  await send('P6-CARD-HELLO')
  const review = page.getByRole('button', { name: /Review permissions|查看权限/i })
  await review.first().waitFor({ state: 'visible', timeout: 15_000 })
  await review.first().click()
  const confirm = page.getByRole('button', { name: /Save to workspace and enable|保存到工作区并启用/i })
  await confirm.first().waitFor({ state: 'visible', timeout: 10_000 })
  await confirm.first().click()
  await page.getByText(/^(Trusted|已信任)$/).first().waitFor({ state: 'visible', timeout: 10_000 })

  // External-tool ask: card text, no execution before click, then Allow once.
  await send('P6-CARD-EXTERNAL-ALLOW')
  const first = await nextCard()
  check('p6-card-external-shows-tool', /card_ask/.test(first.text) && /EXT_ALLOW/.test(first.text) && /external tool|外部工具/i.test(first.text) && /not effect-analyzed|不分析/i.test(first.text), first.text)
  check('p6-card-external-not-before-allow', !existsSync(markerLog) || !logLines(markerLog).some(entry => entry.event === 'execute' && entry.marker === 'EXT_ALLOW'))
  await first.card.getByRole('button', { name: /Allow once|允许一次/i }).click()
  await done('p6 card external allow done')
  await wait(300)
  check('p6-card-external-card-dismissed', await page.locator('[data-approval-key]:visible').count() === 0)
  check('p6-card-external-allowed-executes', logLines(markerLog).some(entry => entry.event === 'execute' && entry.marker === 'EXT_ALLOW'))

  // A second call must raise a fresh card, not reuse the prior Allow once.
  await send('P6-CARD-EXTERNAL-REPEAT')
  const second = await nextCard()
  check('p6-card-external-repeat-new-card', typeof first.key === 'string' && typeof second.key === 'string' && first.key !== second.key, JSON.stringify({ first: first.key, second: second.key }))
  await second.card.getByRole('button', { name: /Allow once|允许一次/i }).click()
  await done('p6 card external repeat done')
  check('p6-card-external-repeat-executes', logLines(markerLog).some(entry => entry.event === 'execute' && entry.marker === 'EXT_REPEAT'))

  // Reject: no side effect.
  await send('P6-CARD-EXTERNAL-REJECT')
  const rejectCard = await nextCard()
  await rejectCard.card.getByRole('button', { name: /^(Reject|拒绝)$/i }).click()
  await done('p6 card external reject done')
  check('p6-card-external-reject-no-execute', !logLines(markerLog).some(entry => entry.event === 'execute' && entry.marker === 'EXT_REJECT'))

  // Skill ask: card names the skill, does not expose its body; Allow loads it.
  const observerBeforeSkill = logLines(observerLog).filter(entry => entry.event === 'tool-result' && entry.tool === 'skill' && entry.isError === false).length
  await send('P6-CARD-SKILL-ALLOW')
  const skillCard = await nextCard()
  check('p6-card-skill-card-names-skill', /card-skill/.test(skillCard.text) && /workspace skill|工作区技能/i.test(skillCard.text), skillCard.text)
  check('p6-card-skill-card-no-body', !skillCard.text.includes('CARD_SKILL_BODY') && !skillCard.text.includes('P6 approval card skill.'), skillCard.text)
  check('p6-card-skill-not-loaded-before-allow', !logLines(observerLog).some(entry => entry.event === 'tool-result' && entry.tool === 'skill' && (entry.isError === false || String(entry.text ?? '').includes('CARD_SKILL_BODY'))), JSON.stringify(logLines(observerLog).filter(entry => entry.tool === 'skill')))
  await skillCard.card.getByRole('button', { name: /Allow once|允许一次/i }).click()
  await done('p6 card skill allow done')
  const skillResults = logLines(observerLog).filter(entry => entry.event === 'tool-result' && entry.tool === 'skill' && entry.isError === false)
  check('p6-card-skill-allowed-loads', skillResults.length > observerBeforeSkill && skillResults.some(entry => entry.text.includes('CARD_SKILL_BODY')), JSON.stringify(skillResults.slice(-1)))

  // Skill reject: no new successful skill load, and an error result appears.
  const allowedSkillCount = skillResults.length
  const skillErrorBefore = logLines(observerLog).filter(entry => entry.event === 'tool-result' && entry.tool === 'skill' && entry.isError === true).length
  await send('P6-CARD-SKILL-REJECT')
  const skillReject = await nextCard()
  check('p6-card-skill-repeat-new-card', typeof skillCard.key === 'string' && typeof skillReject.key === 'string' && skillCard.key !== skillReject.key, JSON.stringify({ allow: skillCard.key, reject: skillReject.key }))
  await skillReject.card.getByRole('button', { name: /^(Reject|拒绝)$/i }).click()
  await done('p6 card skill reject done')
  const rejectedSkillResults = logLines(observerLog).filter(entry => entry.event === 'tool-result' && entry.tool === 'skill' && entry.isError === false)
  check('p6-card-skill-reject-does-not-load', rejectedSkillResults.length === allowedSkillCount, JSON.stringify(rejectedSkillResults.slice(allowedSkillCount)))
  const skillErrorsAfterReject = logLines(observerLog).filter(entry => entry.event === 'tool-result' && entry.tool === 'skill' && entry.isError === true)
  check('p6-card-skill-reject-error-present', skillErrorsAfterReject.length > skillErrorBefore, JSON.stringify(skillErrorsAfterReject))
  check('p6-card-skill-reject-error-no-body', skillErrorsAfterReject.every(entry => !String(entry.text ?? '').includes('CARD_SKILL_BODY')))
  await wait(300)
  check('p6-card-skill-reject-card-dismissed', await page.locator('[data-approval-key]:visible').count() === 0)

  // Deny: no card, no approval request, no execution.
  const answerBeforeDeny = logLines(answererLog).filter(entry => entry.event === 'request').length
  await send('P6-CARD-DENY')
  await done('p6 card deny done')
  await wait(500)
  check('p6-card-deny-no-approval', logLines(answererLog).filter(entry => entry.event === 'request').length === answerBeforeDeny, 'deny must not reach human approval')
  check('p6-card-deny-no-execution', !logLines(markerLog).some(entry => entry.event === 'execute' && entry.marker === 'EXT_DENY'))

  // Host cancellation/unavailability fail closed (not a card-button claim).
  writeFileSync(modePath, 'cancel\n')
  await send('P6-CARD-CANCEL')
  await done('p6 card cancel done')
  check('p6-card-cancel-no-execution', !logLines(markerLog).some(entry => entry.event === 'execute' && entry.marker === 'EXT_CANCEL'))
  writeFileSync(modePath, 'unavailable\n')
  const skillCountBeforeUnavailable = logLines(observerLog).filter(entry => entry.event === 'tool-result' && entry.tool === 'skill' && entry.isError === false).length
  const skillErrorBeforeUnavailable = logLines(observerLog).filter(entry => entry.event === 'tool-result' && entry.tool === 'skill' && entry.isError === true).length
  await send('P6-CARD-UNAVAILABLE')
  await done('p6 card unavailable done')
  check('p6-card-unavailable-no-load', logLines(observerLog).filter(entry => entry.event === 'tool-result' && entry.tool === 'skill' && entry.isError === false).length === skillCountBeforeUnavailable)
  const skillErrorsAfterUnavailable = logLines(observerLog).filter(entry => entry.event === 'tool-result' && entry.tool === 'skill' && entry.isError === true)
  check('p6-card-unavailable-error-present', skillErrorsAfterUnavailable.length > skillErrorBeforeUnavailable, JSON.stringify(skillErrorsAfterUnavailable))
  check('p6-card-unavailable-error-no-body', skillErrorsAfterUnavailable.every(entry => !String(entry.text ?? '').includes('CARD_SKILL_BODY')))

  // Control/bidi/long text is escaped in the human-facing approval summary.
  writeFileSync(modePath, 'pass\n')
  await send('P6-CARD-SAFE-TEXT')
  const safeCard = await nextCard()
  check('p6-card-safe-bidi-escaped', safeCard.text.includes('[U+202E]') && !safeCard.text.includes('\u202e'), safeCard.text)
  await safeCard.card.getByRole('button', { name: /^(Reject|拒绝)$/i }).click()
  await done('p6 card safe text done')
  check('p6-card-safe-text-no-execution', !logLines(markerLog).some(entry => entry.event === 'execute' && typeof entry.marker === 'string' && entry.marker.includes('P6_SAFE')))

  await send('P6-CARD-LONG-TEXT')
  const longCard = await nextCard()
  check('p6-card-long-text-truncated', /\[truncated; \d+ chars total\]/.test(longCard.text), longCard.text.slice(-400))
  await longCard.card.getByRole('button', { name: /^(Reject|拒绝)$/i }).click()
  await done('p6 card long text done')
  check('p6-card-long-text-no-execution', !logLines(markerLog).some(entry => entry.event === 'execute' && typeof entry.marker === 'string' && entry.marker.startsWith('LONG_MARK_')))

  // Real MCP ask card: Allow reaches the MCP server; Reject does not.
  const mcpCallsBefore = logLines(mcpCallLog).filter(entry => entry.event === 'call').length
  const mcpSuccessBefore = logLines(observerLog).filter(entry => entry.event === 'tool-result' && entry.tool === 'mcp__card0__echo' && entry.isError === false).length
  await send('P6-CARD-MCP-ALLOW')
  const mcpCard = await nextCard()
  check('p6-card-mcp-card-shows-tool', /mcp__card0__echo/.test(mcpCard.text) && /mcp-allow/.test(mcpCard.text) && /external tool|外部工具/i.test(mcpCard.text) && /not effect-analyzed|不分析/i.test(mcpCard.text), mcpCard.text)
  check('p6-card-mcp-no-call-before-allow', logLines(mcpCallLog).filter(entry => entry.event === 'call').length === mcpCallsBefore, 'MCP calls must not run before Allow')
  await mcpCard.card.getByRole('button', { name: /Allow once|允许一次/i }).click()
  await done('p6 card mcp allow done')
  await wait(300)
  check('p6-card-mcp-allow-card-dismissed', await page.locator('[data-approval-key]:visible').count() === 0)
  check('p6-card-mcp-allow-executes', logLines(mcpCallLog).some(entry => entry.event === 'call' && entry.label === 'card0' && entry.name === 'echo' && entry.args?.text === 'mcp-allow'), JSON.stringify(logLines(mcpCallLog).slice(-3)))
  const mcpResult = logLines(observerLog).filter(entry => entry.event === 'tool-result' && entry.tool === 'mcp__card0__echo' && entry.isError === false).at(-1)
  check('p6-card-mcp-allow-result', mcpResult?.text?.includes('P6_MCP_ECHO:card0:mcp-allow') === true, JSON.stringify(mcpResult))
  await send('P6-CARD-MCP-REJECT')
  const mcpReject = await nextCard()
  check('p6-card-mcp-repeat-new-card', typeof mcpCard.key === 'string' && typeof mcpReject.key === 'string' && mcpCard.key !== mcpReject.key, JSON.stringify({ allow: mcpCard.key, reject: mcpReject.key }))
  await mcpReject.card.getByRole('button', { name: /^(Reject|拒绝)$/i }).click()
  await done('p6 card mcp reject done')
  check('p6-card-mcp-reject-no-execute', logLines(mcpCallLog).some(entry => entry.event === 'call' && entry.label === 'card0' && entry.name === 'echo' && entry.args?.text === 'mcp-reject') === false)
  check('p6-card-mcp-reject-no-success', logLines(observerLog).filter(entry => entry.event === 'tool-result' && entry.tool === 'mcp__card0__echo' && entry.isError === false).length === mcpSuccessBefore + 1, 'the one approved MCP call must be the only successful call')
  const mcpRequests = logLines(answererLog).filter(entry => entry.event === 'request' && entry.tool === 'mcp__card0__echo')
  check('p6-card-mcp-answerer-saw-it', mcpRequests.length === 2 && mcpRequests.every(entry => entry.mode === 'pass'), JSON.stringify(mcpRequests.map(entry => entry.mode)))
  const mcpRequest = mcpRequests.find(entry => entry.mode === 'pass')
  check('p6-card-mcp-answerer-reason', mcpRequest?.reason?.includes('external tool mcp__card0__echo') === true, JSON.stringify(mcpRequest))

  // Per-tool policy: the allow-mode label tool on the same MCP server must not
  // raise a card or approval request.
  const approvalBeforeLabel = logLines(answererLog).filter(entry => entry.event === 'request').length
  await send('P6-CARD-MCP-LABEL')
  await done('p6 card mcp label done')
  await wait(300)
  check('p6-card-mcp-label-no-card', await page.locator('[data-approval-key]:visible').count() === 0)
  check('p6-card-mcp-label-no-approval', logLines(answererLog).filter(entry => entry.event === 'request').length === approvalBeforeLabel)
  check('p6-card-mcp-label-executes', logLines(mcpCallLog).some(entry => entry.event === 'call' && entry.label === 'card0' && entry.name === 'label'), JSON.stringify(logLines(mcpCallLog).slice(-2)))

  // A human card left untouched must expire after the Guard approval window:
  // the tool does not execute and the model receives a failure.
  const timeoutStarted = Date.now()
  await send('P6-CARD-TIMEOUT')
  const timeoutCard = await nextCard()
  check('p6-card-timeout-card-shown', /EXT_TIMEOUT/.test(timeoutCard.text), timeoutCard.text)
  await page.getByText('p6 card timeout done', { exact: true }).waitFor({ state: 'visible', timeout: 180_000 })
  const timeoutElapsed = Date.now() - timeoutStarted
  check('p6-card-timeout-window', timeoutElapsed >= 115_000 && timeoutElapsed <= 160_000, String(timeoutElapsed))
  check('p6-card-timeout-no-execution', !logLines(markerLog).some(entry => entry.event === 'execute' && entry.marker === 'EXT_TIMEOUT'))
  await wait(300)
  check('p6-card-timeout-card-dismissed', await page.locator('[data-approval-key]:visible').count() === 0)

  const requests = logLines(answererLog).filter(entry => entry.event === 'request')
  const externalRequest = requests.find(entry => entry.tool === 'card_ask' && entry.mode === 'pass')
  check('p6-card-external-answerer-reason', externalRequest?.reason?.includes('external tool card_ask') === true && externalRequest?.displayReason?.en?.includes('not effect-analyzed') === true, JSON.stringify(externalRequest))
  check('p6-card-answerer-saw-external', requests.some(entry => entry.tool === 'card_ask'))
  check('p6-card-answerer-saw-skill', requests.some(entry => entry.tool === 'skill'))
  check('p6-card-answerer-modes', requests.some(entry => entry.mode === 'pass') && requests.some(entry => entry.mode === 'cancel') && requests.some(entry => entry.mode === 'unavailable'), JSON.stringify(requests.map(entry => [entry.tool, entry.mode])))
  await page.screenshot({ path: join(EVIDENCE, 'ui.png'), fullPage: true })
} catch (error) {
  check('p6-card-fatal', false, error?.stack ?? String(error))
} finally {
  if (browser) await browser.close().catch(() => {})
  if (web) { const exit = await web.stop(); check('p6-card-web-exit-zero', exit?.code === 0, JSON.stringify(exit)) }
  if (world) { const removed = world.cleanup(); check('p6-card-cleanup', !existsSync(world.root), world.root) }
  report.finishedAt = new Date().toISOString(); report.ok = !failed
  const reportPath = join(EVIDENCE, 'report.json')
  const writeReport = () => { let text = JSON.stringify(report, null, 2) + '\n'; if (launchToken !== '') text = text.split(launchToken).join('<redacted>'); writeFileSync(reportPath, text) }
  writeReport()
  const textFiles = readdirSync(EVIDENCE).filter(name => /\.(log|jsonl?|txt|html|md|ya?ml)$/.test(name))
  const leaked = launchToken !== '' && textFiles.some(name => { try { return readFileSync(join(EVIDENCE, name), 'utf8').includes(launchToken) } catch { return false } })
  check('p6-card-token-not-persisted', leaked === false, textFiles.join(', '))
  report.ok = !failed; writeReport()
  console.log(`\n${failed ? 'FAILED' : 'PASSED'} ${report.checks.length} checks. Evidence: ${EVIDENCE}/report.json`)
  process.exit(failed ? 2 : 0)
}
