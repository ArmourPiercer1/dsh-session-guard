// One isolated P0 world: an empty DSH home, a local temporary workspace, and a
// fixed process environment. The operator's daily instance and credentials are
// never part of the environment this creates.
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assertHostInstall, HOST_BIN, REPO_ROOT } from './host.mjs'

export const EVIDENCE_ROOT = join(REPO_ROOT, 'tests', 'homes', 'p0', 'evidence')
export const WORLDS_ROOT = join(REPO_ROOT, 'tests', 'homes', 'p0', 'worlds')

export function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

export function createEvidenceDir(label, stampValue = stamp()) {
  const dir = join(EVIDENCE_ROOT, `${label}-${stampValue}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

export function isolatedEnv(world, extra = {}) {
  // Allow-list only. In particular no DEEPSEEK_* credentials, NODE_OPTIONS,
  // npm tokens, or the operator's real HOME reach the host process.
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: world.fakeHome,
    DSH_HOME: world.home,
    DSH_AGENTS_HOME: world.agents,
    TMPDIR: world.tmp,
    DSH_TELEMETRY_DISABLED: '1',
    LANG: 'C.UTF-8',
    TZ: 'UTC',
    ...extra,
  }
}

export function createWorld({ label, keep = false }) {
  assertHostInstall()
  const id = `${label}-${stamp()}-${process.pid}`
  const root = join(WORLDS_ROOT, id)
  const world = {
    id,
    root,
    home: join(root, 'home'),
    fakeHome: join(root, 'fake-home'),
    agents: join(root, 'agents'),
    tmp: join(root, 'tmp'),
    workspace: join(root, 'workspace'),
    allowedRoot: join(root, 'workspace', 'allowed'),
    trigger: join(root, 'trigger'),
    keep,
    cleanup() {
      if (keep) return false
      rmSync(root, { recursive: true, force: true })
      return true
    },
    initProfile() {
      const env = isolatedEnv(world)
      const result = spawnSync(process.execPath, [HOST_BIN, '--profile', 'sdk-preset', '--help'], {
        cwd: world.workspace, env, encoding: 'utf8', timeout: 60_000,
      })
      if (result.error) throw new Error(`profile initialization failed to spawn: ${result.error.message}`)
      if (result.status !== 0) {
        throw new Error(`profile initialization exited ${String(result.status)}:\n${result.stderr}`)
      }
      return world
    },
  }
  mkdirSync(world.home, { recursive: true })
  mkdirSync(world.fakeHome, { recursive: true })
  mkdirSync(world.agents, { recursive: true })
  mkdirSync(world.tmp, { recursive: true })
  mkdirSync(world.allowedRoot, { recursive: true })
  writeFileSync(join(world.allowedRoot, 'data.txt'), 'allowed-line\n')
  world.initProfile()
  return world
}

export function writePatch(path, text) {
  writeFileSync(path, text.endsWith('\n') ? text : text + '\n')
  return path
}

export function writeMockScript(path, responses) {
  writeFileSync(path, JSON.stringify({ responses }) + '\n')
  return path
}
