#!/usr/bin/env node
// P6 host-side model payload measurement: real Web host + scripted model,
// measuring the exact tools/messages the host hands to a provider. This is
// host-side evidence, not a real provider/tokenization acceptance.
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { HOST_BIN, pluginUrl } from '../p0/lib/host.mjs'
import { createEvidenceDir, createWorld, isolatedEnv, stamp, writePatch } from '../p0/lib/world.mjs'
import { launchFirefox, startWeb, redact } from '../p0/lib/web.mjs'
import { readJsonl } from '../p0/lib/sdk.mjs'

const EVIDENCE = createEvidenceDir('p6-schema-size', stamp())
const report = { phase: 'P6', experiment: 'schema-size', startedAt: new Date().toISOString(), evidenceDir: EVIDENCE, checks: [] }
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

let world, web, browser
try {
  const archive = latestGuardArchive()
  check('p6-schema-built-archive', archive !== undefined, archive ?? 'run npm run build first')
  if (archive === undefined) throw new Error('missing Guard build; run npm run build')
  report.archive = archive
  world = createWorld({ label: 'p6-schema', keep: false })
  chmodSync(world.home, 0o700)
  const help = spawnSync(process.execPath, [HOST_BIN, '--profile', 'web', '--help'], { cwd: world.workspace, env: isolatedEnv(world), encoding: 'utf8', timeout: 120_000 })
  check('p6-schema-web-profile-initialized', help.status === 0, help.stderr.slice(-300))
  const installed = spawnSync(process.execPath, [HOST_BIN, 'plugin', '--profile', 'web', 'add', '--offline', '--ignore-scripts', archive], { cwd: world.root, env: isolatedEnv(world), encoding: 'utf8', timeout: 180_000 })
  check('p6-schema-real-install', installed.status === 0, `${installed.stdout.slice(-200)}\n${installed.stderr.slice(-300)}`)

  const documents = join(world.root, 'documents')
  const workspace = join(documents, 'deepseek-harness', 'default-workspace')
  for (const dir of ['allowed', 'build', '.dsh-guard']) mkdirSync(join(workspace, dir), { recursive: true })
  const levels = Array.from({ length: 10 }, (_, index) => `l${index + 1}`)
  const deepDir = join(workspace, 'deep', ...levels)
  mkdirSync(deepDir, { recursive: true })
  const deepFiles = Array.from({ length: 100 }, (_, index) => `deep/${levels.join('/')}/file-${String(index).padStart(3, '0')}.txt`)
  for (const [index, file] of deepFiles.entries()) writeFileSync(join(workspace, file), `SCHEMA_READ_${index}\n`)
  writeFileSync(join(workspace, 'allowed', 'data.txt'), 'SCHEMA_ALLOWED\n')
  for (let index = 0; index < 10; index += 1) {
    const name = `p6-skill-${index}`
    mkdirSync(join(workspace, '.dsh', 'skills', name), { recursive: true })
    writeFileSync(join(workspace, '.dsh', 'skills', name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: Schema workspace skill ${index}.\n---\n\nSCHEMA_SKILL_BODY_${index}\n`)
  }
  const extraModes = {}
  for (let index = 0; index < 100; index += 1) extraModes[`p6_extra_${String(index).padStart(3, '0')}`] = index % 3 === 0 ? 'allow' : index % 3 === 1 ? 'ask' : 'deny'
  const mcpModes = {}
  const mcpServers = [16, 4]
  for (const [server, count] of mcpServers.entries()) {
    const tools = ['echo', 'label', ...Array.from({ length: Math.max(0, count - 2) }, (_, index) => `extra_${index}`)]
    for (const tool of tools) mcpModes[`mcp__poc${server}__${tool}`] = 'allow'
  }
  mcpModes['mcp__poc0__echo'] = 'ask'
  mcpModes['mcp__poc1__echo'] = 'deny'
  for (const name of ['mcp__late__echo', 'mcp__late__label', 'mcp__failed__echo', 'mcp__failed__label']) mcpModes[name] = 'allow'
  const skillModes = {}
  for (let index = 0; index < 10; index += 1) skillModes[`p6-skill-${index}`] = index === 8 ? 'deny' : index === 6 || index === 7 ? 'ask' : 'allow'
  const readRules = deepFiles.map(file => `        - ${file}`).join('\n')
  const external = { ...extraModes, ...mcpModes }
  writeFileSync(join(workspace, '.dsh-guard', 'policy.yaml'), `version: 1
sandboxBackend: landlock
tools:
  read:
    read:
      allow:
${readRules}
  bash:
    read:
      allow: [allowed]
    write:
      allow: [build]
    execute: allow
externalTools:
${Object.entries(external).map(([name, mode]) => `  ${name}: ${mode}`).join('\n')}
skills:
${Object.entries(skillModes).map(([name, mode]) => `  ${name}: ${mode}`).join('\n')}
`)

  check('p6-schema-fixture-external-124', Object.keys(external).length === 124, String(Object.keys(external).length))
  check('p6-schema-fixture-skills-10', Object.keys(skillModes).length === 10, String(Object.keys(skillModes).length))
  check('p6-schema-fixture-read-rules-100', deepFiles.length === 100, String(deepFiles.length))
  check('p6-schema-fixture-unavailable-4', ['mcp__late__echo', 'mcp__late__label', 'mcp__failed__echo', 'mcp__failed__label'].every(name => external[name] === 'allow'), 'late/failed fixture names')

  const script = join(EVIDENCE, 'script.json')
  writeFileSync(script, JSON.stringify({
    contextWindow: 100000,
    rules: [
      { contains: 'P6-SCHEMA-HELLO', responses: [{ text: 'p6 schema hello done' }] },
      { contains: 'P6-GUARD-HELLO', responses: [{ text: 'hello guard' }] },
    ],
  }) + '\n')
  const patch = join(EVIDENCE, 'p6-schema.patch.yml')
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
        script: '${script}'
        log: '${join(EVIDENCE, 'model.jsonl')}'
    - id: p6-extra-tools
      name: '${pathToFileURL(join(process.cwd(), 'tests', 'p6', 'plugins', 'extra-tools.mjs')).href}'
      config:
        count: 100
    - id: p6-mcp-mount
      name: '${pathToFileURL(join(process.cwd(), 'tests', 'p6', 'plugins', 'mcp-mount.mjs')).href}'
      config:
        count: 2
        toolCounts: [16, 4]
        prefix: poc
        cwd: '${workspace}'
        clientPath: '${join(process.cwd(), 'tests', 'homes', 'p0', 'install', 'node_modules', '@deepseek-ai', 'dsh-mcp-client', 'lib', 'index.js')}'
        serverPath: '${join(process.cwd(), 'tests', 'p6', 'plugins', 'mcp-server.mjs')}'
        log: '${join(EVIDENCE, 'mcp-mount.jsonl')}'
`)
  web = await startWeb({ world, patchPath: patch, evidenceDir: EVIDENCE, label: 'p6-schema', scriptPath: script, modelLog: join(EVIDENCE, 'model.jsonl') })
  launchToken = new URL(web.launchUrl).searchParams.get('token') ?? ''
  browser = await launchFirefox(join(EVIDENCE, 'browser-home'))
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } })
  const page = await context.newPage()
  page.on('pageerror', error => check('p6-schema-browser-uncaught-error', false, error.message))
  await page.goto(web.launchUrl, { waitUntil: 'load', timeout: 30_000 })
  await wait(1500)
  const cont = page.getByRole('button', { name: /Continue/i })
  if (await cont.count()) { await cont.first().click(); await wait(400) }
  await page.getByRole('button', { name: /Standard mode|受限会话/i }).first().click(); await wait(300)
  await page.getByText('受限会话', { exact: true }).first().click(); await wait(500)
  const send = async text => {
    await page.locator('[contenteditable="true"]').first().fill(text)
    await page.getByRole('button', { name: /Send message/i }).first().click()
  }
  await send('P6-GUARD-HELLO')
  const review = page.getByRole('button', { name: /Review permissions|查看权限/i })
  await review.first().waitFor({ state: 'visible', timeout: 15_000 })
  await review.first().click()
  const confirm = page.getByRole('button', { name: /Save to workspace and enable|保存到工作区并启用/i })
  await confirm.first().waitFor({ state: 'visible', timeout: 10_000 })
  await confirm.first().click()
  try {
    await page.getByText(/^(Trusted|已信任)$/).first().waitFor({ state: 'visible', timeout: 10_000 })
  } catch (error) {
    console.log('SCHEMA_UI_BODY', (await page.locator('body').innerText()).slice(-3000))
    await page.screenshot({ path: join(EVIDENCE, 'ui-failure.png'), fullPage: true })
    throw error
  }
  await wait(1500)
  await send('P6-SCHEMA-HELLO')
  await page.getByText('p6 schema hello done', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })

  const requests = readJsonl(join(EVIDENCE, 'model.jsonl')).filter(entry => entry.type === 'request')
  const full = requests.find(entry => entry.rule === 0 && entry.toolNames?.includes('skill') && entry.toolNames?.includes('p6_extra_000') && entry.toolNames?.includes('mcp__poc0__echo'))
  check('p6-schema-full-request-seen', full !== undefined, JSON.stringify(requests.map(entry => ({ rule: entry.rule, count: entry.toolNames?.length }))))
  if (full !== undefined) {
    check('p6-schema-post-trust-request', full.rule === 0, JSON.stringify(requests.map(entry => entry.rule)))
    const expected = ['read', 'bash', 'skill',
      ...Object.entries(extraModes).filter(([, mode]) => mode !== 'deny').map(([name]) => name),
      ...Object.entries(mcpModes).filter(([name, mode]) => mode !== 'deny' && !name.startsWith('mcp__late__') && !name.startsWith('mcp__failed__')).map(([name]) => name),
    ].sort()
    check('p6-schema-visible-tool-set', JSON.stringify([...full.toolNames].sort()) === JSON.stringify(expected), JSON.stringify({ actual: full.toolNames.length, expected: expected.length }))
    check('p6-schema-count', full.hostToolSchemaCount === expected.length, JSON.stringify({ count: full.hostToolSchemaCount, expected: expected.length }))
    check('p6-schema-bytes-and-hash', Number.isSafeInteger(full.hostToolSchemaBytes) && full.hostToolSchemaBytes > 0 && /^[0-9a-f]{64}$/.test(full.hostToolSchemaSha256 ?? ''), JSON.stringify({ bytes: full.hostToolSchemaBytes, sha256: full.hostToolSchemaSha256 }))
    check('p6-schema-message-and-system-bytes', full.hostMessageBytes > 0 && full.hostSystemMessageBytes > 0 && Number.isSafeInteger(full.hostSystemFieldBytes), JSON.stringify({ messages: full.hostMessageBytes, systemMessages: full.hostSystemMessageBytes, systemField: full.hostSystemFieldBytes, messageCount: full.messageCount }))
    report.hostPayload = {
      toolSchemaCount: full.hostToolSchemaCount, toolSchemaBytes: full.hostToolSchemaBytes,
      toolSchemaSha256: full.hostToolSchemaSha256, messageBytes: full.hostMessageBytes,
      systemMessageBytes: full.hostSystemMessageBytes, systemFieldBytes: full.hostSystemFieldBytes, messageCount: full.messageCount,
    }
    console.log('HOST_PAYLOAD', JSON.stringify(report.hostPayload))
  }
  await page.screenshot({ path: join(EVIDENCE, 'ui.png'), fullPage: true })
} catch (error) {
  check('p6-schema-fatal', false, error?.stack ?? String(error))
} finally {
  if (browser) await browser.close().catch(() => {})
  if (web) { const exit = await web.stop(); check('p6-schema-web-exit-zero', exit?.code === 0, JSON.stringify(exit)) }
  if (world) { const removed = world.cleanup(); check('p6-schema-cleanup', !existsSync(world.root), world.root) }
  report.finishedAt = new Date().toISOString(); report.ok = !failed
  const reportPath = join(EVIDENCE, 'report.json')
  const writeReport = () => { let text = JSON.stringify(report, null, 2) + '\n'; if (launchToken !== '') text = text.split(launchToken).join('<redacted>'); writeFileSync(reportPath, text) }
  writeReport()
  const textFiles = readdirSync(EVIDENCE).filter(name => /\.(log|jsonl?|txt|html|md|ya?ml)$/.test(name))
  const leaked = launchToken !== '' && textFiles.some(name => { try { return readFileSync(join(EVIDENCE, name), 'utf8').includes(launchToken) } catch { return false } })
  check('p6-schema-token-not-persisted', leaked === false, textFiles.join(', '))
  report.ok = !failed; writeReport()
  console.log(`\n${failed ? 'FAILED' : 'PASSED'} ${report.checks.length} checks. Evidence: ${EVIDENCE}/report.json`)
  process.exit(failed ? 2 : 0)
}
