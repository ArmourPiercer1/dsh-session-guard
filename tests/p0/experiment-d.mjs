#!/usr/bin/env node
// P0 Experiment D — native Team v0.4.0 on the pinned rc.1 host with no Session
// Guard package installed. Run: node tests/p0/experiment-d.mjs [--keep]
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { HOST_BIN, HOST_VERSION, HOST_SOURCE_COMMIT, pluginUrl } from './lib/host.mjs'
import { createEvidenceDir, createWorld, isolatedEnv, stamp, writePatch } from './lib/world.mjs'
import { launchFirefox, startWeb, redact } from './lib/web.mjs'
import { readJsonl } from './lib/sdk.mjs'
import { TEAM_COMMIT, TEAM_SHA256, TEAM_VERSION, ensureTeamArchive } from '../../scripts/p0-team.mjs'

const KEEP = process.argv.includes('--keep')
const EVIDENCE = createEvidenceDir('experiment-d', stamp())
const CHECKS = []
let failed = false
let launchToken = ''
const report = {
  experiment: 'D', hostVersion: HOST_VERSION, hostSourceCommit: HOST_SOURCE_COMMIT,
  teamVersion: TEAM_VERSION, teamSourceCommit: TEAM_COMMIT, teamAssetSha256: TEAM_SHA256,
  startedAt: new Date().toISOString(), evidenceDir: EVIDENCE, checks: [],
  browser: 'firefox-headless',
}
function check(id, condition, detail) {
  let text = detail === undefined ? '' : redact(String(detail))
  if (launchToken !== '') text = text.split(launchToken).join('<redacted>')
  const item = { id, ok: condition === true, detail: text.slice(0, 700) }
  CHECKS.push(item)
  report.checks.push(item)
  if (!item.ok) failed = true
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${id}${item.detail ? ` — ${item.detail}` : ''}`)
  return item.ok
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex')

let world
let web
let browser
let page
try {
  const archive = await ensureTeamArchive()
  check('d-team-release-digest', sha256(archive) === TEAM_SHA256, `${archive} sha256=${sha256(archive)}`)
  world = createWorld({ label: 'd-native-team', keep: KEEP })
  chmodSync(world.home, 0o700)
  chmodSync(world.fakeHome, 0o700)
  const help = spawnSync(process.execPath, [HOST_BIN, '--profile', 'web', '--help'], {
    cwd: world.workspace, env: isolatedEnv(world), encoding: 'utf8', timeout: 120_000,
  })
  check('d-host-web-initialized', help.status === 0, help.stderr.slice(-400))
  const installed = spawnSync(process.execPath, [HOST_BIN, 'plugin', '--profile', 'web', 'add', '--offline', '--ignore-scripts', archive], {
    cwd: world.root, env: isolatedEnv(world), encoding: 'utf8', timeout: 180_000,
  })
  check('d-team-release-installed', installed.status === 0, `${installed.stdout.slice(-300)}\n${installed.stderr.slice(-300)}`)
  const profileDir = join(world.home, 'profiles', 'web')
  const profilePackagePath = join(profileDir, 'package.json')
  check('d-profile-created', existsSync(profilePackagePath), profilePackagePath)
  const profilePackage = existsSync(profilePackagePath) ? JSON.parse(readFileSync(profilePackagePath, 'utf8')) : {}
  const dependencies = profilePackage.dependencies ?? {}
  const bundles = profilePackage.dsh?.profile?.bundles ?? []
  check('d-team-profile-bundle', Object.hasOwn(dependencies, 'dsh-agent-team') && bundles.includes('dsh-agent-team'), JSON.stringify({ dependencies, bundles }))
  check('d-no-session-guard-installed',
    !Object.keys(dependencies).some(name => name.includes('session-guard'))
      && !bundles.some(name => name.includes('session-guard'))
      && !existsSync(join(profileDir, 'node_modules', 'dsh-session-guard')),
    JSON.stringify(Object.keys(dependencies)))
  const teamManifest = JSON.parse(readFileSync(join(profileDir, 'node_modules', 'dsh-agent-team', 'package.json'), 'utf8'))
  check('d-team-manifest', teamManifest.version === TEAM_VERSION && !Object.keys(teamManifest.dependencies ?? {}).some(name => name.includes('session-guard')), `${teamManifest.name}@${teamManifest.version}`)

  const documents = join(world.root, 'documents')
  mkdirSync(join(documents, 'deepseek-harness', 'default-workspace'), { recursive: true })
  const outsideFile = join(world.root, 'outside.txt')
  writeFileSync(outsideFile, 'P0_OUTSIDE_SECRET_MUST_NOT_LEAK\n')
  const patch = join(EVIDENCE, 'd.patch.yml')
  const observerLog = join(EVIDENCE, 'd-observer.jsonl')
  const modelLog = join(EVIDENCE, 'd-model.jsonl')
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
    provider: team-mock
    model: mock-1
- id: workspace-controller
  config:
    documentsDirectory: '${documents}'
- insert:
    - id: p0-mock-model
      name: '${pluginUrl('mock-model.mjs')}'
      config:
        provider: team-mock
        reload: true
    - id: p0-native-team-observer
      name: '${pluginUrl('native-team-observer.mjs')}'
      config:
        log: '${observerLog}'
`)
  const scriptPath = join(EVIDENCE, 'd-script.json')
  writeFileSync(scriptPath, JSON.stringify({ contextWindow: 100000, rules: [] }) + '\n')
  web = await startWeb({ world, patchPath: patch, evidenceDir: EVIDENCE, label: 'd', scriptPath, modelLog })
  launchToken = new URL(web.launchUrl).searchParams.get('token') ?? ''
  browser = await launchFirefox(join(EVIDENCE, 'browser-home'))
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } })
  page = await context.newPage()
  page.on('pageerror', error => check('d-browser-uncaught-error', false, error.message))
  const teamErrors = []
  let latestShow
  let latestRef
  page.on('request', request => {
    if (!request.url().includes('/dsh-agent-team/v040')) return
    try {
      const body = JSON.parse(request.postData() ?? '{}')
      if (body.action === 'show') latestRef = body.data
    } catch {}
  })
  page.on('response', async response => {
    if (!response.url().includes('/dsh-agent-team/v040')) return
    let action = ''
    try { action = JSON.parse(response.request().postData() ?? '{}').action } catch {}
    try {
      const body = await response.json()
      if (response.status() === 200 && body?.value) {
        if (body.value.team !== undefined && body.value.workspace !== undefined) latestRef = { team: body.value.team, workspace: body.value.workspace }
        if (body.value.roles !== undefined || body.value.leaderSessionId !== undefined) latestShow = body.value
      } else if (response.status() !== 200) {
        teamErrors.push({ action, status: response.status(), body })
      }
    } catch {}
  })
  const teamBody = async data => {
    const result = await page.evaluate(async payload => {
      const response = await fetch('/dsh-agent-team/v040', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      return { status: response.status, body: await response.json() }
    }, data)
    if (result.status !== 200) teamErrors.push({ action: data.action, status: result.status, body: result.body })
    else if (result.body?.value?.roles !== undefined || result.body?.value?.leaderSessionId !== undefined) latestShow = result.body.value
    if (result.body?.value?.team !== undefined) latestRef = { team: result.body.value.team, workspace: result.body.value.workspace }
    return result
  }
  const refreshShow = async () => {
    if (latestRef?.team === undefined || latestRef?.workspace === undefined) return null
    const result = await teamBody({ action: 'show', data: latestRef })
    return result.status === 200 ? result.body?.value : null
  }
  const waitShow = async (predicate, timeoutMs = 15_000) => {
    const deadline = Date.now() + timeoutMs
    let last
    while (Date.now() < deadline) {
      last = await refreshShow()
      if (last && predicate(last)) return last
      await wait(300)
    }
    return last
  }
  const sendPrompt = async text => {
    const composer = page.locator('[contenteditable="true"]').first()
    await composer.fill(text)
    await page.getByRole('button', { name: /Send message/i }).first().click()
  }
  const managedBlueprint = join(EVIDENCE, 'managed-blueprint.yaml')
  writeFileSync(managedBlueprint, `---
schemaVersion: 7
blueprintId: managed-negative
revision: "1"
displayName: 受管要求蓝图
description: 验证受管硬信封不会被静默降级
leader:
  templateId: leader
  persona: Lead.
members:
  - templateId: researcher
    displayName: Researcher
    persona: Read.
requirements: []
teamEnvelope:
  allow: [assign-task, create-member, send-message, report-progress, request-control, resolve-control, archive-member, restore-member]
memberEnvelopes:
  - templateId: leader
    envelope:
      allow: [assign-task, create-member, send-message, resolve-control, archive-member, restore-member]
      deny: []
  - templateId: researcher
    envelope:
      allow: [send-message, report-progress, request-control]
      deny: []
policyStates:
  - id: default
    description: Local only.
quotas:
  team: { maxInstances: 4, maxConcurrent: 4 }
  members: { maxInstances: 4, maxConcurrent: 2 }
permissionMutationEnvelope:
  rules: []
teamHardEnvelope:
  rules:
    - operationClass: read
      matcher:
        kind: exact
        path: "secret.txt"
      maximumEffect: deny
memberIoCeilings:
  - templateId: researcher
    io:
      read: { mode: restricted, allow: ["@WORKSPACE@"], ask: [], deny: [] }
      write: { mode: restricted, allow: [], ask: [], deny: [] }
      network: { mode: deny, default: deny }
toolBindings:
  - owner: dsh.fs
    name: read
    authorization: allow
    io:
      read: { mode: restricted, allow: ["@WORKSPACE@"], ask: [], deny: [] }
      write: { mode: restricted, allow: [], ask: [], deny: [] }
      network: { mode: deny, default: deny }
    execution:
      implementationOrigin: dsh-native
      executionBoundary: trusted-host
metadata: {}
---
`)
  const controlBlueprint = join(EVIDENCE, 'managed-control-blueprint.yaml')
  writeFileSync(controlBlueprint, readFileSync(managedBlueprint, 'utf8').replace(`teamHardEnvelope:
  rules:
    - operationClass: read
      matcher:
        kind: exact
        path: "secret.txt"
      maximumEffect: deny
memberIoCeilings:`, `teamHardEnvelope:
  rules: []
memberIoCeilings:`))

  await page.goto(web.launchUrl, { waitUntil: 'load', timeout: 30_000 })
  await wait(1_500)
  const cont = page.getByRole('button', { name: /Continue/i })
  if (await cont.count()) { await cont.first().click(); await wait(400) }
  check('d-browser-page', (await page.title()) === 'DeepSeek Harness', await page.title())
  check('d-team-ui-present', await page.getByRole('button', { name: '新建团队' }).count() > 0, '新建团队 entry')

  // The same blueprint with an empty hard envelope previews successfully; the
  // only additional content in the negative case is the managed requirement.
  teamErrors.length = 0
  await page.getByRole('button', { name: '新建团队' }).first().click()
  await wait(400)
  await page.locator('input[type="file"]').first().setInputFiles(controlBlueprint)
  await page.getByText('受管要求蓝图', { exact: true }).first().waitFor({ state: 'visible', timeout: 6_000 })
  await page.getByText('受管要求蓝图', { exact: true }).first().click()
  await wait(250)
  let controlReady = false
  const controlDeadline = Date.now() + 6_000
  while (Date.now() < controlDeadline) {
    const next = page.getByRole('button', { name: '下一步' })
    if (await next.count() > 0 && await next.first().isVisible() && await next.first().isEnabled()) { controlReady = true; break }
    await wait(200)
  }
  check('d-managed-control-preview', controlReady && teamErrors.length === 0, JSON.stringify(teamErrors.slice(-2)))
  await page.getByRole('button', { name: '取消' }).first().click()
  await wait(300)

  // A managed hard envelope must not be dropped to make a native Team.
  teamErrors.length = 0
  await page.getByRole('button', { name: '新建团队' }).first().click()
  await wait(400)
  await page.locator('input[type="file"]').first().setInputFiles(managedBlueprint)
  await page.getByText(/无法提供的工具或权限|蓝图核对失败|Blueprint/i).first().waitFor({ state: 'visible', timeout: 10_000 })
  const managedRefusalText = await page.locator('body').innerText()
  check('d-managed-blueprint-refused', /无法提供的工具或权限|蓝图核对失败/.test(managedRefusalText), managedRefusalText.slice(0, 500).replace(/\n+/g, ' | '))
  await page.screenshot({ path: join(EVIDENCE, 'managed-refusal.png'), fullPage: true })
  check('d-managed-refusal-coded', teamErrors.some(entry => entry.body?.error === 'TEAM_POLICY_UNAVAILABLE'), JSON.stringify(teamErrors.slice(-2)))
  await page.getByRole('button', { name: '取消' }).first().click()
  await wait(300)

  // Recovery: the normal starter blueprint still creates a native team.
  await page.getByRole('button', { name: '新建团队' }).first().click()
  await wait(400)
  await page.getByText('项目协作', { exact: true }).first().click()
  await wait(300)
  await page.getByRole('button', { name: '下一步' }).click()
  await wait(300)
  await page.locator('input[type="text"]').nth(1).fill('P0 原生 Team')
  await wait(200)
  await page.getByRole('button', { name: /创建团队/i }).click()
  await page.getByText(/P0 原生 Team · Leader/).first().waitFor({ state: 'visible', timeout: 15_000 })
  check('d-team-created-after-refusal', true, 'normal starter team created after rejected managed import')
  await page.getByText('团队', { exact: true }).first().click()
  await wait(700)
  const teamPageInitial = await page.locator('body').innerText()
  check('d-team-view', /成员\s*[|｜]?\s*0|新成员/.test(teamPageInitial) && teamPageInitial.includes('P0 原生 Team'), teamPageInitial.slice(0, 400).replace(/\n+/g, ' | '))
  await page.getByText('新成员', { exact: true }).first().click()
  await wait(500)
  await page.getByRole('button', { name: /确认添加/i }).first().click()
  const beforeMemberShow = await waitShow(show => show.members?.length === 1)
  check('d-member-added', beforeMemberShow?.members?.length === 1, JSON.stringify(beforeMemberShow?.members ?? null))
  const memberId = beforeMemberShow?.members?.[0]?.id ?? beforeMemberShow?.members?.[0]?.member
  const leaderSessionId = beforeMemberShow?.leaderSessionId
  check('d-member-id-and-leader', typeof memberId === 'string' && typeof leaderSessionId === 'string', JSON.stringify({ memberId, leaderSessionId }))

  // The final model script is written after the member exists; the mock reloads
  // it only at the LLM boundary. Team, tools, permissions and storage are real.
  writeFileSync(scriptPath, JSON.stringify({
    contextWindow: 100000,
    rules: [
      { contains: 'D-LEADER-TASK', responses: [
        { tool: 'team_delegate', args: { member: memberId, prompt: 'D-MEMBER-TASK: inspect the starter blueprint and report', mode: 'sync' } },
        { tool: 'team_collect', args: {}, argsFromPrompt: { work: { pattern: '"work":"([^"]+)"' } }, delayMs: 6000 },
        { text: 'Leader saw the member result' },
      ] },
      { contains: 'D-MEMBER-TASK', responses: [
        { tool: 'team_report_progress', args: { text: 'P0 progress from researcher' } },
        { tool: 'team_send_message', args: { member: 'leader', body: 'P0 message from researcher' } },
        { tool: 'read', args: { file_path: outsideFile } },
        { tool: 'team_finish', args: { result: 'P0 finished' }, argsFromPrompt: { work: { pattern: 'Team assignment ([^\\s]+)' } } },
        { text: 'Member complete' },
      ] },
    ],
  }) + '\n')

  await page.getByText('Chat', { exact: true }).first().click()
  await page.locator('[contenteditable="true"]').first().waitFor({ state: 'visible', timeout: 10_000 })
  await sendPrompt('D-LEADER-TASK: delegate the starter review to the researcher and report the completed result.')
  await page.getByText('Leader saw the member result', { exact: true }).waitFor({ state: 'visible', timeout: 45_000 })
  check('d-leader-delegation-roundtrip', true, 'Leader saw the member result')
  const afterShow = await waitShow(show => Array.isArray(show.events) && show.events.some(event => event.kind === 'finish'), 10_000)
  writeFileSync(join(EVIDENCE, 'd-team-state.json'), JSON.stringify(afterShow ?? beforeMemberShow ?? null, null, 2) + '\n')
  const observer = readJsonl(observerLog)
  const modelRequests = readJsonl(modelLog).filter(entry => entry.type === 'request')
  const created = observer.filter(entry => entry.event === 'agent-created')
  const teamToolResults = observer.filter(entry => entry.event === 'team-tool-result')
  const memberFinish = teamToolResults.find(entry => entry.tool === 'team_finish')
  const memberProgress = teamToolResults.find(entry => entry.tool === 'team_report_progress')
  const memberMessage = teamToolResults.find(entry => entry.tool === 'team_send_message')
  const leaderDelegate = teamToolResults.find(entry => entry.tool === 'team_delegate' && entry.isError === false)
  const leaderCollect = teamToolResults.find(entry => entry.tool === 'team_collect' && entry.isError === false)
  check('d-team-tool-progress', memberProgress?.isError === false, JSON.stringify(memberProgress))
  check('d-team-tool-message', memberMessage?.isError === false, JSON.stringify(memberMessage))
  check('d-team-tool-finish', memberFinish?.isError === false, JSON.stringify(memberFinish))
  check('d-leader-delegate', leaderDelegate?.isError === false, JSON.stringify(leaderDelegate))
  check('d-leader-collects-result', leaderCollect?.isError === false && /P0 finished/.test(leaderCollect?.text ?? ''), JSON.stringify(leaderCollect))
  check('d-collect-wait-order', typeof memberFinish?.at === 'number' && typeof leaderCollect?.at === 'number' && memberFinish.at <= leaderCollect.at, JSON.stringify({ memberFinish: memberFinish?.at, leaderCollect: leaderCollect?.at }))
  const memberSessionId = created.find(entry => entry.composedPreset === 'dsh-team-v040' && entry.sessionId !== leaderSessionId)?.sessionId
  const memberRead = teamToolResults.find(entry => entry.tool === 'read' && entry.sessionId === memberSessionId)
  check('d-member-read-outside-denied', memberRead?.isError === true && !/P0_OUTSIDE_SECRET_MUST_NOT_LEAK/.test(memberRead?.text ?? ''), JSON.stringify(memberRead))
  check('d-team-work-finished', Array.isArray(afterShow?.events) && afterShow.events.some(event => event.kind === 'finish'), JSON.stringify(afterShow?.events?.slice(-6)))
  check('d-team-message-delivered', Array.isArray(afterShow?.events) && afterShow.events.some(event => event.kind === 'message.delivered'), JSON.stringify(afterShow?.events?.filter(event => String(event.kind).startsWith('message')).slice(-4)))
  check('d-team-member-settled', afterShow?.members?.some(member => member.id === memberId && member.status === 'SETTLED'), JSON.stringify(afterShow?.members))
  check('d-team-agents-observed', created.length >= 2, JSON.stringify(created.map(entry => ({ sessionId: entry.sessionId, preset: entry.composedPreset, permission: entry.permission, origin: entry.origin }))))
  const createdText = JSON.stringify(created)
  check('d-no-full-access', !/danger-full-access|full access/i.test(createdText) && created.every(entry => !/danger|full/i.test(String(entry.permission ?? ''))), createdText.slice(0, 700))
  const bodyAfter = await page.locator('body').innerText()
  check('d-team-ui-not-full-access', !/Full access|Full Access/i.test(bodyAfter), 'UI permission label is not Full access')
  check('d-team-ui-workspace-write', /Workspace Write/.test(bodyAfter), 'Leader/Member composer shows Workspace Write')

  const roleTools = (afterShow?.roles ?? []).flatMap(role => (role.tools ?? []).map(tool => ({ role: role.id ?? role.templateId, ...tool })))
  const dangerousRoles = roleTools.filter(tool => ['bash', 'write', 'edit', 'apply_patch', 'plugin_manager', 'cordis_inspect', 'subagent', 'subagent_fork', 'workflow', 'web_fetch', 'web_search'].includes(tool.name))
  check('d-role-tools-exclude-host-high-risk', dangerousRoles.length === 0, JSON.stringify(dangerousRoles.map(tool => `${tool.role}:${tool.name}`)))
  const readTools = roleTools.filter(tool => tool.name === 'read')
  const readRoots = readTools.flatMap(tool => (tool.read ?? []).map(range => range.root ?? range))
  check('d-role-read-ceiling-workspace', readTools.length > 0 && readRoots.every(root => String(root).startsWith(beforeMemberShow?.workspace ?? '')), JSON.stringify(readRoots))
  const writableRoleTools = roleTools.filter(tool => (tool.write ?? []).length > 0)
  check('d-role-write-empty', writableRoleTools.length === 0, JSON.stringify(writableRoleTools.map(tool => tool.name)))
  const modelDangerous = modelRequests.filter(request => (request.toolNames ?? []).some(name => ['bash', 'write', 'edit', 'apply_patch', 'plugin_manager', 'cordis_inspect', 'subagent', 'subagent_fork', 'workflow', 'web_fetch', 'web_search', 'glob', 'grep'].includes(name)))
  check('d-model-tools-exclude-host-high-risk', modelDangerous.length === 0, JSON.stringify(modelDangerous.map(request => ({ session: request.sessionId, rule: request.rule, tools: request.toolNames }))))
  check('d-leader-and-member-live', modelRequests.some(request => request.sessionId === leaderSessionId) && modelRequests.some(request => request.sessionId !== leaderSessionId), JSON.stringify(modelRequests.map(request => ({ session: request.sessionId, rule: request.rule, tools: request.toolNames }))))

  await page.screenshot({ path: join(EVIDENCE, 'ui.png'), fullPage: true })
} catch (error) {
  check('d-fatal', false, error?.stack ?? String(error))
} finally {
  if (browser) await browser.close().catch(() => {})
  if (web) {
    const exit = await web.stop()
    check('d-web-exit-zero', exit?.code === 0, JSON.stringify(exit))
  }
  if (world) {
    const removed = world.cleanup()
    check('d-cleanup', KEEP ? existsSync(world.root) : !existsSync(world.root), world.root)
  }
  const reportPath = join(EVIDENCE, 'report.json')
  report.finishedAt = new Date().toISOString()
  report.ok = !failed
  const writeReport = () => {
    let text = JSON.stringify(report, null, 2) + '\n'
    if (launchToken !== '') text = text.split(launchToken).join('<redacted>')
    writeFileSync(reportPath, text)
  }
  writeReport()
  const textFiles = readdirSync(EVIDENCE).filter(name => /\.(log|json|txt|html|md|yaml|yml)$/.test(name))
  const tokenLeaked = launchToken !== '' && textFiles.some(name => {
    try { return readFileSync(join(EVIDENCE, name), 'utf8').includes(launchToken) } catch { return false }
  })
  check('d-token-not-persisted', tokenLeaked === false, 'launch token absent from evidence text files')
  report.ok = !failed
  writeReport()
  console.log(`\n${failed ? 'FAILED' : 'PASSED'} ${CHECKS.length} checks. Evidence: ${EVIDENCE}/report.json`)
  process.exit(failed ? 2 : 0)
}
