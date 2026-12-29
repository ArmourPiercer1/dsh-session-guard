// Pinned real-host facts for P0. The installation is verified before any
// experiment runs; nothing here reads or writes the operator's daily DSH home.
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)))
export const HOST_VERSION = '0.3.0-rc.1'
export const HOST_SOURCE_COMMIT = 'bb6cdc38265d7e445b9ae6e18ff025cc918a9b87'
export const HOST_INSTALL = join(REPO_ROOT, 'tests', 'homes', 'p0', 'install')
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
  return { bin, manifest, install }
}

export function readLock(install = HOST_INSTALL) {
  return JSON.parse(readFileSync(join(install, 'package-lock.json'), 'utf8'))
}
