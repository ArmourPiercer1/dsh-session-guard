import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const ROOT = join(fileURLToPath(new URL('../../..', import.meta.url)), 'tests', 'homes', 'p1')
const issued = new Map()

export async function newHome(purpose) {
  assert.match(purpose, /^[a-z][a-z0-9-]{0,40}$/, 'bad test purpose')
  await mkdir(ROOT, { recursive: true, mode: 0o700 })
  const home = join(ROOT, `${purpose}-${randomUUID()}`)
  await mkdir(home, { mode: 0o700 })
  issued.set(home, await lstat(home))
  return home
}

export async function requireHome(home) {
  assert.equal(dirname(home), ROOT, 'expected direct child of tests/homes/p1')
  const stat = await lstat(home)
  const wasIssued = issued.get(home)
  assert(wasIssued && wasIssued.ino === stat.ino && wasIssued.dev === stat.dev, 'unissued or replaced test home')
  assert(stat.isDirectory() && await realpath(home) === home, 'test home must be a real directory')
  assert(stat.uid === process.getuid() && (stat.mode & 0o077) === 0, 'expected a private test directory')
  return home
}
