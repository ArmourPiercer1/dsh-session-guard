#!/usr/bin/env node
// Install and fingerprint the pinned real DSH host for P0 experiments.
//   node scripts/p0-host.mjs install
//   node scripts/p0-host.mjs fingerprint
// The installation lives under the ignored tests/homes/ tree; nothing here
// touches the operator's daily DSH home or credentials.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const HOST_VERSION = '0.3.0-rc.1'
const HOST_SOURCE_COMMIT = 'bb6cdc38265d7e445b9ae6e18ff025cc918a9b87'
const HOMES = join(ROOT, 'tests', 'homes', 'p0')
const INSTALL = join(HOMES, 'install')
const PACKAGE = '@deepseek-ai/dsh'
const HOST_LOCK = join(ROOT, 'tests', 'p0', 'host-lock.json')
const BIN = join(INSTALL, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')

function toolingEnv() {
  const home = join(HOMES, 'tool-home')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, '.npmrc'), '')
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: home,
    npm_config_cache: join(HOMES, 'npm-cache'),
    npm_config_registry: 'https://registry.npmjs.org/',
    npm_config_userconfig: join(home, '.npmrc'),
    LANG: 'C.UTF-8',
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 600_000, ...options })
  if (result.error) throw new Error(`${command} failed to start: ${result.error.message}`)
  return result
}

function install() {
  mkdirSync(INSTALL, { recursive: true })
  mkdirSync(join(HOMES, 'npm-cache'), { recursive: true })
  const manifestPath = join(INSTALL, 'package.json')
  writeFileSync(manifestPath, JSON.stringify({
    name: 'dsh-p0-installation',
    private: true,
    dependencies: { [PACKAGE]: HOST_VERSION },
  }, null, 2) + '\n')
  if (!existsSync(HOST_LOCK)) throw new Error(`missing pinned host lock ${HOST_LOCK}`)
  const lockDigest = sha256(HOST_LOCK)
  const stampPath = join(INSTALL, '.p0-host-lock.json')
  const installed = version()
  let stamp
  try { stamp = JSON.parse(readFileSync(stampPath, 'utf8')) } catch {}
  if (installed === HOST_VERSION && stamp?.lockSha256 === lockDigest) {
    console.log(`P0 host already installed from pinned lock: ${PACKAGE}@${installed}`)
    return
  }
  console.log(`Installing ${PACKAGE}@${HOST_VERSION} from pinned lock into ${INSTALL}`)
  writeFileSync(join(INSTALL, 'package-lock.json'), readFileSync(HOST_LOCK))
  const result = run('npm', [
    'ci', '--ignore-scripts', '--no-audit', '--no-fund',
    '--cache', join(HOMES, 'npm-cache'),
  ], { cwd: INSTALL, stdio: 'pipe', env: toolingEnv() })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.status !== 0) throw new Error(`npm install exited ${String(result.status)}`)
  const actual = version()
  if (actual !== HOST_VERSION) throw new Error(`installed version is ${actual}, expected ${HOST_VERSION}`)
  const lockSha256 = sha256(join(INSTALL, 'package-lock.json'))
  if (lockSha256 !== lockDigest) throw new Error(`installed lock hash ${lockSha256} does not match pinned lock ${lockDigest}`)
  writeFileSync(stampPath, JSON.stringify({ version: HOST_VERSION, lockSha256: lockDigest, sourceCommit: HOST_SOURCE_COMMIT }, null, 2) + '\n')
  console.log(`P0 host installed: ${PACKAGE}@${actual}, lock ${lockDigest}`)
}

function version() {
  if (!existsSync(BIN)) return undefined
  const result = run(process.execPath, [BIN, '--version'], {
    env: { PATH: process.env.PATH ?? '', HOME: join(HOMES, 'fp-home'), DSH_HOME: join(HOMES, 'fp-home'), DSH_TELEMETRY_DISABLED: '1' },
  })
  return result.status === 0 ? result.stdout.trim().split('\n').at(-1) : undefined
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function packages() {
  const dir = join(INSTALL, 'node_modules', '@deepseek-ai')
  if (!existsSync(dir)) throw new Error('P0 host is not installed; run node scripts/p0-host.mjs install')
  const entries = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const manifestPath = join(dir, entry.name, 'package.json')
    if (!existsSync(manifestPath)) continue
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    entries.push({
      name: manifest.name,
      version: manifest.version,
      exports: manifest.exports ? Object.keys(manifest.exports).sort() : [],
      bin: manifest.bin,
    })
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  return entries
}

function fingerprint() {
  if (!existsSync(BIN)) throw new Error('P0 host is not installed; run node scripts/p0-host.mjs install')
  const lockPath = join(INSTALL, 'package-lock.json')
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
  const lockEntry = lock.packages?.['node_modules/@deepseek-ai/dsh']
  if (!lockEntry || lockEntry.version !== HOST_VERSION) {
    throw new Error(`package-lock does not pin ${PACKAGE}@${HOST_VERSION}`)
  }
  const pkgs = packages()
  const result = run(process.execPath, [BIN, '--version'], {
    env: { PATH: process.env.PATH ?? '', HOME: join(HOMES, 'fp-home'), DSH_HOME: join(HOMES, 'fp-home'), DSH_TELEMETRY_DISABLED: '1' },
  })
  const report = {
    generatedAt: new Date().toISOString(),
    source: { version: HOST_VERSION, commit: HOST_SOURCE_COMMIT },
    command: [PACKAGE],
    versionOutput: result.status === 0 ? result.stdout.trim() : null,
    runtime: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      npm: run('npm', ['--version']).stdout.trim(),
      hostEngine: JSON.parse(readFileSync(join(INSTALL, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), 'utf8')).engines,
    },
    installation: {
      directory: 'tests/homes/p0/install',
      lockSha256: sha256(lockPath),
      dshPackageSha256: sha256(join(INSTALL, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')),
      dshBinSha256: sha256(BIN),
      dshLock: { version: lockEntry.version, resolved: lockEntry.resolved, integrity: lockEntry.integrity },
      installedPackages: pkgs.length,
    },
    publicExports: pkgs,
  }
  const out = join(HOMES, 'evidence', 'host-fingerprint.json')
  mkdirSync(join(HOMES, 'evidence'), { recursive: true })
  writeFileSync(out, JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify({
    version: report.source.version, commit: report.source.commit, versionOutput: report.versionOutput,
    node: report.runtime.node, packages: report.installation.installedPackages,
    lockSha256: report.installation.lockSha256, dshBinSha256: report.installation.dshBinSha256,
    integrity: report.installation.dshLock.integrity, output: out,
  }, null, 2))
}

const command = process.argv[2]
try {
  if (command === 'install') install()
  else if (command === 'fingerprint') fingerprint()
  else {
    console.error('usage: node scripts/p0-host.mjs install|fingerprint')
    process.exit(1)
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
