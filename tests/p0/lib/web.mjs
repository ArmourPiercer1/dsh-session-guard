// Isolated Web-profile server and browser helpers for P0. Ports stay in the
// 3181-3199 test band; the launch token is used in-memory and redacted from
// every persisted log/report.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { assertHostInstall, HOST_BIN, REPO_ROOT } from './host.mjs'
import { isolatedEnv } from './world.mjs'

const PORT_BAND = { low: 3181, high: 3199 }
const BROWSER_TOOLS = join(REPO_ROOT, 'tests', 'homes', 'p0', 'browser-tools')
const BROWSER_PATH = join(REPO_ROOT, 'tests', 'homes', 'p0', 'browser')
const BROWSER_LIBS = join(REPO_ROOT, 'tests', 'homes', 'p0', 'browser-libs', 'usr', 'lib', 'x86_64-linux-gnu')

export function redact(text) {
  return String(text).replace(/([?&]token=)[^\s"'<>]+/gu, '$1<redacted>')
}

export async function leasePort() {
  for (let port = PORT_BAND.low; port <= PORT_BAND.high; port += 1) {
    const free = await new Promise(resolve => {
      const server = createServer()
      server.once('error', () => resolve(false))
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
    })
    if (free) return port
  }
  throw new Error(`no free port in ${PORT_BAND.low}-${PORT_BAND.high}`)
}

function initWebProfile(world) {
  if (existsSync(join(world.home, 'profiles', 'web', 'package.json'))) return
  const env = isolatedEnv(world)
  const result = spawnSync(process.execPath, [HOST_BIN, '--profile', 'web', '--help'], {
    cwd: world.workspace, env, encoding: 'utf8', timeout: 120_000,
  })
  if (result.error) throw new Error(`web profile initialization failed to spawn: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`web profile initialization exited ${String(result.status)}:\n${redact(result.stderr ?? '')}`)
}

export async function startWeb({ world, patchPath, evidenceDir, label, scriptPath, modelLog, port }) {
  assertHostInstall()
  initWebProfile(world)
  const chosen = port ?? await leasePort()
  const stdoutPath = join(evidenceDir, `${label}-web.stdout.log`)
  const stderrPath = join(evidenceDir, `${label}-web.stderr.log`)
  writeFileSync(stdoutPath, '')
  writeFileSync(stderrPath, '')
  const env = isolatedEnv(world, {
    ...(scriptPath === undefined ? {} : { P0_MOCK_SCRIPT: scriptPath }),
    ...(modelLog === undefined ? {} : { P0_MOCK_LOG: modelLog }),
  })
  const child = spawn(process.execPath, [
    HOST_BIN, '--profile', 'web', '--patch', patchPath, '--no-open', '--port', String(chosen),
  ], { cwd: world.workspace, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let raw = ''
  let stdoutText = ''
  let stderrText = ''
  let launchUrl
  let settled = false
  let rejectReady = () => {}
  const timer = setTimeout(() => {
    if (settled) return
    settled = true
    child.kill('SIGKILL')
    rejectReady(new Error(`web did not become ready on port ${chosen}:\n${redact(raw).slice(-4000)}`))
  }, 90_000)
  const ready = new Promise((resolve, reject) => {
    rejectReady = reject
    const pump = (kind, chunk) => {
      const text = String(chunk)
      raw += text
      if (kind === 'stdout') stdoutText += redact(text)
      else stderrText += redact(text)
      if (kind === 'stdout') writeFileSync(stdoutPath, stdoutText)
      else writeFileSync(stderrPath, stderrText)
      const match = /dsh web: (http:\/\/[^\s]+)/u.exec(raw)
      if (!settled && match?.[1] !== undefined) {
        settled = true
        clearTimeout(timer)
        launchUrl = match[1]
        resolve(launchUrl)
      }
    }
    child.stdout.on('data', chunk => pump('stdout', chunk))
    child.stderr.on('data', chunk => pump('stderr', chunk))
    child.on('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('exit', (code, signal) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`web exited before readiness (code=${String(code)} signal=${String(signal)}):\n${redact(raw).slice(-4000)}`))
    })
  })
  try {
    await ready
  } catch (error) {
    if (child.exitCode === null) child.kill('SIGKILL')
    throw error
  }
  const exitPromise = new Promise(resolve => {
    if (child.exitCode !== null) resolve({ code: child.exitCode, signal: null })
    else child.once('exit', (code, signal) => resolve({ code, signal }))
  })
  async function stop() {
    if (child.exitCode === null) {
      child.kill('SIGTERM')
      const exited = await Promise.race([exitPromise, new Promise(resolve => setTimeout(() => resolve(null), 10_000))])
      if (exited === null) {
        child.kill('SIGKILL')
        await exitPromise
      }
    }
    return exitPromise
  }
  return {
    port: chosen, launchUrl, child, stdoutPath, stderrPath,
    redactedOutput: () => redact(raw),
    stop,
    exit: exitPromise,
  }
}

export function playwrightRequire() {
  if (!existsSync(join(BROWSER_TOOLS, 'node_modules', 'playwright', 'package.json'))) {
    throw new Error(`P0 browser tooling is not installed at ${BROWSER_TOOLS}. Run: node scripts/p0-browser.mjs install`)
  }
  process.env.PLAYWRIGHT_BROWSERS_PATH = BROWSER_PATH
  const { createRequire } = process.getBuiltinModule('node:module')
  return createRequire(join(BROWSER_TOOLS, 'package.json'))('playwright')
}

export async function launchFirefox(evidenceDir = join(REPO_ROOT, 'tests', 'homes', 'p0', 'browser-home')) {
  const { firefox } = playwrightRequire()
  if (existsSync(BROWSER_LIBS)) process.env.LD_LIBRARY_PATH = BROWSER_LIBS
  mkdirSync(join(evidenceDir, '.cache'), { recursive: true })
  mkdirSync(join(evidenceDir, '.config'), { recursive: true })
  const env = {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: evidenceDir,
    XDG_CACHE_HOME: join(evidenceDir, '.cache'),
    XDG_CONFIG_HOME: join(evidenceDir, '.config'),
    TMPDIR: join(evidenceDir, 'tmp'),
    LANG: 'C.UTF-8',
    ...(existsSync(BROWSER_LIBS) ? { LD_LIBRARY_PATH: BROWSER_LIBS } : {}),
  }
  mkdirSync(env.TMPDIR, { recursive: true })
  try {
    return await firefox.launch({ headless: true, env, timeout: 30_000 })
  } catch (error) {
    throw new Error(`Firefox launch failed: ${error.message.slice(0, 2000)}`)
  }
}
