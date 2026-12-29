// Pinned real-host facts for P0. The installation is verified before any
// experiment runs; nothing here reads or writes the operator's daily DSH home.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)))
export const HOST_VERSION = '0.3.0-rc.1'
export const HOST_SOURCE_COMMIT = 'bb6cdc38265d7e445b9ae6e18ff025cc918a9b87'
export const HOST_INSTALL = join(REPO_ROOT, 'tests', 'homes', 'p0', 'install')
const HOST_LOCK_SHA256 = 'e290539aed8e5ffb702e5401bc75044ff42c2c8bb46dd9856d9d91b6bbe8f592'
const HOST_BIN_SHA256 = 'd35e3bd512c438ff509e4b0d0a39fc63d07076d340ea9d6a2a848c3a7c7e74ce'
export const HOST_BIN = join(HOST_INSTALL, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
export const PLUGIN_DIR = join(REPO_ROOT, 'tests', 'p0', 'plugins')

export function pluginFile(name) {
  return join(PLUGIN_DIR, name)
}

export function pluginUrl(name) {
  return pathToFileURL(pluginFile(name)).href
}

export function assertHostInstall(install = HOST_INSTALL) {
  const bin = join(install, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  if (!existsSync(bin)) {
    throw new Error(
      `P0 host is not installed at ${install}. Run: node scripts/p0-host.mjs install`,
    )
  }
  const manifest = JSON.parse(readFileSync(join(install, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), 'utf8'))
  if (manifest.version !== HOST_VERSION) {
    throw new Error(`P0 host version is ${manifest.version}, expected ${HOST_VERSION} (source ${HOST_SOURCE_COMMIT})`)
  }
  const lockPath = join(install, 'package-lock.json')
  if (!existsSync(lockPath)) throw new Error(`P0 host lock is missing at ${lockPath}; run: node scripts/p0-host.mjs install`)
  if (hash(lockPath) !== HOST_LOCK_SHA256) {
    throw new Error(`P0 host lock digest does not match the pinned host-lock (${HOST_LOCK_SHA256})`)
  }
  if (hash(bin) !== HOST_BIN_SHA256) {
    throw new Error(`P0 host bin digest does not match the pinned build (${HOST_BIN_SHA256})`)
  }
  return { bin, manifest, install }
}

function hash(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export function readLock(install = HOST_INSTALL) {
  return JSON.parse(readFileSync(join(install, 'package-lock.json'), 'utf8'))
}
