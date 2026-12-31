// P6 package-level lifecycle: real DSH CLI install, host restart, package
// removal, restart without Guard, reinstall and restart with Guard. This is
// the Guard-only install/restart/uninstall baseline; cross-repo/Team and
// upgrade/rollback remain release-matrix work.
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { HOST_BIN, pluginUrl } from '../p0/lib/host.mjs'
import { createEvidenceDir, createWorld, isolatedEnv, stamp, writePatch } from '../p0/lib/world.mjs'
import { launchFirefox, startWeb } from '../p0/lib/web.mjs'

const EVIDENCE = createEvidenceDir('p6-release-lifecycle', stamp())
const report = { phase: 'P6', experiment: 'release-lifecycle', startedAt: new Date().toISOString(), checks: [] }
let failed = false
function check(id, condition, detail) {
  const item = { id, ok: condition === true, detail: detail === undefined ? '' : String(detail).slice(0, 700) }
  report.checks.push(item)
  if (!item.ok) failed = true
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${id}${item.detail ? ` — ${item.detail}` : ''}`)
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
const profile = world => {
  const path = join(world.home, 'profiles', 'web', 'package.json')
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined
}
const hasGuard = world => {
  const pkg = profile(world)
  return pkg?.dependencies?.['dsh-session-guard'] !== undefined && pkg?.dsh?.profile?.bundles?.includes('dsh-session-guard') === true
}
const command = world => spawnSync(process.execPath, [HOST_BIN, 'plugin', '--profile', 'web', 'remove', 'dsh-session-guard'], {
  cwd: world.root, env: isolatedEnv(world), encoding: 'utf8', timeout: 180_000,
})

let world, browser, web
try {
  const archive = latestGuardArchive()
  check('p6-release-archive', archive !== undefined, archive ?? 'run npm run build first')
  if (archive === undefined) throw new Error('missing Guard build; run npm run build')
  world = createWorld({ label: 'p6-release-lifecycle', keep: false })
  chmodSync(world.home, 0o700)
  const help = spawnSync(process.execPath, [HOST_BIN, '--profile', 'web', '--help'], { cwd: world.workspace, env: isolatedEnv(world), encoding: 'utf8', timeout: 120_000 })
  check('p6-release-web-profile', help.status === 0, help.stderr.slice(-300))
  const documents = join(world.root, 'documents')
  mkdirSync(join(documents, 'deepseek-harness', 'default-workspace', '.dsh-guard'), { recursive: true })
  writeFileSync(join(documents, 'deepseek-harness', 'default-workspace', '.dsh-guard', 'policy.yaml'), `version: 1
sandboxBackend: landlock
tools:
  read:
    read:
      allow: [allowed]
`)
  const patch = join(EVIDENCE, 'release.patch.yml')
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
`)
  const script = join(EVIDENCE, 'script.json')
  writeFileSync(script, JSON.stringify({ contextWindow: 100000, rules: [] }) + '\n')
  const scriptPath = script

  const installed = spawnSync(process.execPath, [HOST_BIN, 'plugin', '--profile', 'web', 'add', '--offline', '--ignore-scripts', archive], {
    cwd: world.root, env: isolatedEnv(world), encoding: 'utf8', timeout: 180_000,
  })
  check('p6-release-install', installed.status === 0, `${installed.stdout.slice(-200)}\n${installed.stderr.slice(-300)}`)
  check('p6-release-installed-bundle', hasGuard(world), JSON.stringify(profile(world)?.dsh?.profile?.bundles))

  browser = await launchFirefox(join(EVIDENCE, 'browser-home'))
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } })
  const page = await context.newPage()
  const guardOffered = async label => {
    await page.goto(web.launchUrl, { waitUntil: 'load', timeout: 30_000 })
    await wait(1800)
    const cont = page.getByRole('button', { name: /Continue/i })
    if (await cont.count()) { await cont.first().click(); await wait(400) }
    await page.getByRole('button', { name: /Standard mode|受限会话/i }).first().click()
    await wait(400)
    return (await page.getByText('受限会话', { exact: true }).count()) > 0
  }

  web = await startWeb({ world, patchPath: patch, evidenceDir: EVIDENCE, label: 'installed', scriptPath, modelLog: join(EVIDENCE, 'model-installed.jsonl') })
  check('p6-release-installed-preset', await guardOffered('installed'), 'Guard preset must be offered after real install')
  await web.stop(); web = undefined

  // Restart the real Host on the same DSH_HOME and workspace.
  web = await startWeb({ world, patchPath: patch, evidenceDir: EVIDENCE, label: 'restart', scriptPath, modelLog: join(EVIDENCE, 'model-restart.jsonl') })
  check('p6-release-restart-preset', await guardOffered('restart'), 'Guard preset must remain offered after a Host restart')
  await web.stop(); web = undefined

  const removed = command(world)
  check('p6-release-remove', removed.status === 0, `${removed.stdout.slice(-200)}\n${removed.stderr.slice(-300)}`)
  check('p6-release-removed-bundle', !hasGuard(world), JSON.stringify(profile(world)?.dsh?.profile?.bundles))
  web = await startWeb({ world, patchPath: patch, evidenceDir: EVIDENCE, label: 'removed', scriptPath, modelLog: join(EVIDENCE, 'model-removed.jsonl') })
  check('p6-release-removed-preset', (await guardOffered('removed')) === false, 'Guard preset must be absent after package removal and a fresh Host')
  await web.stop(); web = undefined

  const again = spawnSync(process.execPath, [HOST_BIN, 'plugin', '--profile', 'web', 'add', '--offline', '--ignore-scripts', archive], {
    cwd: world.root, env: isolatedEnv(world), encoding: 'utf8', timeout: 180_000,
  })
  check('p6-release-reinstall', again.status === 0, `${again.stdout.slice(-200)}\n${again.stderr.slice(-300)}`)
  check('p6-release-reinstalled-bundle', hasGuard(world), JSON.stringify(profile(world)?.dsh?.profile?.bundles))
  web = await startWeb({ world, patchPath: patch, evidenceDir: EVIDENCE, label: 'reinstalled', scriptPath, modelLog: join(EVIDENCE, 'model-reinstalled.jsonl') })
  check('p6-release-reinstalled-preset', await guardOffered('reinstalled'), 'Guard preset must return after reinstall and restart')
  await page.screenshot({ path: join(EVIDENCE, 'ui.png'), fullPage: true })
  await web.stop(); web = undefined
} catch (error) {
  check('p6-release-fatal', false, error?.stack ?? String(error))
} finally {
  if (web) { const exit = await web.stop(); check('p6-release-web-exit-zero', exit?.code === 0, JSON.stringify(exit)) }
  if (browser) await browser.close().catch(() => {})
  if (world) { world.cleanup(); check('p6-release-cleanup', !existsSync(world.root), world.root) }
  report.finishedAt = new Date().toISOString(); report.ok = !failed
  const reportPath = join(EVIDENCE, 'report.json')
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n')
  console.log(`\n${failed ? 'FAILED' : 'PASSED'} ${report.checks.length} checks. Evidence: ${EVIDENCE}/report.json`)
  process.exit(failed ? 2 : 0)
}
