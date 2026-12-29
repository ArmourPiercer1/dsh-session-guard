#!/usr/bin/env node
// Install the isolated P0 browser tooling (Playwright + Firefox) under the
// ignored tests/homes tree. Local runtime libraries are extracted beside it so
// no user or system package is modified.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const HOMES = join(ROOT, 'tests', 'homes', 'p0')
const TOOLS = join(HOMES, 'browser-tools')
const BROWSERS = join(HOMES, 'browser')
const LIBS = join(HOMES, 'browser-libs')
const DEBS = join(HOMES, 'debs')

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

function installTools() {
  mkdirSync(TOOLS, { recursive: true })
  writeFileSync(join(TOOLS, 'package.json'), JSON.stringify({
    name: 'p0-browser-tools', private: true, dependencies: { playwright: '1.61.1' },
  }, null, 2) + '\n')
  if (existsSync(join(TOOLS, 'node_modules', 'playwright', 'package.json'))) {
    console.log('P0 browser tooling already installed')
    return
  }
  console.log('Installing Playwright 1.61.1 under tests/homes/p0/browser-tools')
  const result = run('npm', [
    'install', '--ignore-scripts', '--no-audit', '--no-fund', '--cache', join(HOMES, 'npm-cache'),
  ], { cwd: TOOLS, stdio: 'pipe', env: toolingEnv() })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.status !== 0) throw new Error(`npm install exited ${String(result.status)}`)
}

function installBrowser() {
  const cli = join(TOOLS, 'node_modules', 'playwright', 'cli.js')
  if (!existsSync(cli)) throw new Error('Playwright CLI is missing; run install first')
  const env = { ...toolingEnv(), PLAYWRIGHT_BROWSERS_PATH: BROWSERS, ...(existsSync(LIBS) ? { LD_LIBRARY_PATH: join(LIBS, 'usr', 'lib', 'x86_64-linux-gnu') } : {}) }
  const result = run(process.execPath, [cli, 'install', 'firefox'], { cwd: TOOLS, env, stdio: 'pipe' })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  const installed = existsSync(BROWSERS) && readdirSync(BROWSERS).some(name => name.startsWith('firefox-'))
  if (!installed) throw new Error('Playwright Firefox was not downloaded')
  console.log('Playwright Firefox is available under tests/homes/p0/browser')
}

function installLibs() {
  const ldconfig = run('ldconfig', ['-p'])
  if (ldconfig.status === 0 && /libasound\.so\.2/.test(ldconfig.stdout)) {
    console.log('System libasound2 is available; no local browser libraries needed')
    return
  }
  mkdirSync(DEBS, { recursive: true })
  const names = process.platform === 'linux' ? ['libasound2t64', 'libnspr4', 'libnss3'] : []
  let downloaded = 0
  for (const name of names) {
    const result = run('apt-get', ['download', name], { cwd: DEBS, stdio: 'pipe' })
    if (result.status === 0) downloaded += 1
  }
  if (downloaded === 0) {
    console.warn('No local browser libraries were downloaded; Firefox may still use system libraries')
    return
  }
  mkdirSync(LIBS, { recursive: true })
  for (const file of readdirSync(DEBS)) {
    if (!file.endsWith('.deb')) continue
    const result = run('dpkg-deb', ['-x', join(DEBS, file), LIBS], { stdio: 'pipe' })
    if (result.status !== 0) throw new Error(`dpkg-deb failed for ${file}: ${result.stderr}`)
  }
  console.log('Local browser libraries extracted under tests/homes/p0/browser-libs')
}

const command = process.argv[2] ?? 'install'
try {
  if (command !== 'install') {
    console.error('usage: node scripts/p0-browser.mjs install')
    process.exit(1)
  }
  installTools()
  installLibs()
  if (existsSync(LIBS)) process.env.LD_LIBRARY_PATH = join(LIBS, 'usr', 'lib', 'x86_64-linux-gnu')
  installBrowser()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
