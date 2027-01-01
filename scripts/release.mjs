#!/usr/bin/env node
// Prepare the Guard release asset from an exact annotated tag commit.
// The tag must match the package version, HEAD must be that tag, the tree must
// be clean, and two independent builds must agree before the asset is sealed.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { buildProduct } from './build.mjs'

const args = process.argv.slice(2)
const at = args.indexOf('--tag')
const tag = at === -1 ? process.env.GITHUB_REF_NAME : args[at + 1]
const allowUntagged = args.includes('--allow-untagged')
assert.ok(tag !== undefined && /^v[0-9]+\.[0-9]+\.[0-9]+$/.test(tag), 'release tag must be vMAJOR.MINOR.PATCH')
const pkg = JSON.parse(readFileSync('packages/session-guard/package.json', 'utf8'))
assert.equal(pkg.version, tag.slice(1), 'package version must match release tag')
const git = (...command) => execFileSync('git', command, { encoding: 'utf8' }).trim()
assert.equal(git('status', '--porcelain'), '', 'release requires a clean worktree')
if (!allowUntagged) {
  assert.equal(git('cat-file', '-t', tag), 'tag', 'release tag must be annotated')
  assert.equal(git('describe', '--tags', '--exact-match', 'HEAD'), tag, 'HEAD must be the release tag')
  console.log(`release tag ${tag} on ${git('rev-parse', 'HEAD')}`)
}
const parent = resolve('.artifacts/release'); rmSync(parent, { recursive: true, force: true }); mkdirSync(parent, { recursive: true })
const first = await buildProduct('guard', parent)
const second = await buildProduct('guard', parent)
assert.equal(first.hash, second.hash, 'two release builds must have the same digest')
const native = statSync(join(first.root, 'dist', 'dsh-tool-guard')).mode & 0o777
assert.equal(native, 0o500, 'native launcher must be sealed 0500')
const out = resolve('dist/release'); rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true })
const file = `dsh-session-guard-${pkg.version}.tgz`
copyFileSync(first.archive, join(out, file)); chmodSync(join(out, file), 0o400)
const sha = createHash('sha256').update(readFileSync(join(out, file))).digest('hex')
assert.equal(sha, first.hash, 'copied release asset digest mismatch')
writeFileSync(join(out, 'SHA256SUMS'), `${sha}  ${file}\n`)
writeFileSync(join(out, 'release.json'), JSON.stringify({
  product: 'dsh-session-guard', version: pkg.version, tag,
  commit: git('rev-parse', 'HEAD'), archive: file, sha256: sha,
  buildHashes: [first.hash, second.hash], nativeLauncherMode: '0500',
  node: process.version, dsh: pkg.engines?.dsh, platform: process.platform, arch: process.arch,
}, null, 2) + '\n')
console.log(`Release asset: ${join(out, file)}`)
console.log(`SHA-256: ${sha}`)
