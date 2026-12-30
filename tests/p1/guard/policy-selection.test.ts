/* v040-scenarios
[{"group":"guard","product":"guard","host":"none","backend":"none","owner":"P6","variant":"policy-selection","evidence":["test:pass"],"tests":[
  ["policy-selection-fallback","Policy discovery selects one file, requires explicit selection for multiple files, and falls back read-only without trust","Missing and multiple policy files use an automatic read-only fallback; selecting a file is explicit and only one active policy is trusted"]]}]
*/
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Capability, Context } from '@dsh-session-guard/policy'
import {
  readConfig,
  readPolicyDocument,
  readPolicySelection,
  readReadonlyFallbackConfig,
  readSelectedConfig,
  writePolicyDocument,
  writePolicySelection,
} from '../../../packages/session-guard/src/config.ts'
import { previewConfig } from '../../../packages/session-guard/src/preview.ts'
import { createGuardTrust } from '../../../packages/session-guard/src/trust.ts'
import { newHome } from '../support/home.mjs'

const readCapability: Capability = {
  key: { source: 'native', owner: 'fixture', name: 'read' },
  service: 'files', executor: 'fs', effects: ['read'],
}
const registry = [readCapability]
const policy = (allowed: string): string => `version: 1\ntools:\n  read:\n    read:\n      allow: [${allowed}]\n`

test('missing and multiple policy files use explicit selection or read-only fallback', async () => {
  const workspace = await newHome('guard-policy-workspace'), home = await newHome('guard-policy-home')
  const context: Context = { subject: { product: 'guard', host: 'policy-test', session: 's1', generation: 1 }, workspace, revision: 1 }
  const control = join(workspace, '.dsh-guard')

  assert.deepEqual(readPolicySelection(workspace), { state: 'missing', files: [], reason: 'missing' })
  const missing = readSelectedConfig(context, registry)
  assert.equal(missing.fallback, 'missing')
  assert.equal(missing.source, '<builtin:readonly>')
  assert.deepEqual(missing.tools, ['read'])
  assert.deepEqual(missing.policyFiles, [])
  assert.match(previewConfig(missing).text, /当前仅可查看|read-only/i)
  assert.throws(() => readConfig(context, registry), /field policy\.source:/)

  mkdirSync(control, { mode: 0o700 })
  writeFileSync(join(control, 'policy.yaml'), policy('src'), { mode: 0o600 })
  assert.deepEqual(readPolicySelection(workspace), { state: 'single', files: ['policy.yaml'], active: 'policy.yaml' })
  assert.equal(readSelectedConfig(context, registry).policyFile, 'policy.yaml')

  writeFileSync(join(control, 'strict.yaml'), policy('docs'), { mode: 0o600 })
  const multiple = readPolicySelection(workspace)
  assert.equal(multiple.state, 'multiple')
  assert.deepEqual(multiple.files, ['policy.yaml', 'strict.yaml'])
  const fallback = readSelectedConfig(context, registry)
  assert.equal(fallback.fallback, 'multiple')
  assert.deepEqual(fallback.policyFiles, ['policy.yaml', 'strict.yaml'])
  assert.match(previewConfig(fallback).text, /多个权限配置文件|multiple/i)
  assert.throws(() => writePolicyDocument(workspace, { exists: true, digest: readPolicyDocument(workspace).digest }, policy('build')), /policy selection required/)

  const selected = writePolicySelection(workspace, 'strict.yaml')
  assert.equal(statSync(join(control, 'policy.active')).mode & 0o777, 0o600)
  assert.equal(selected.state, 'selected')
  assert.equal(selected.active, 'strict.yaml')
  const strict = readSelectedConfig(context, registry)
  assert.equal(strict.fallback, undefined)
  assert.equal(strict.policyFile, 'strict.yaml')
  assert.equal(strict.source.endsWith('/strict.yaml'), true)
  assert.match(strict.source, /strict\.yaml$/)
  assert.equal(readPolicyDocument(workspace).content, policy('docs'))
  const replaced = writePolicyDocument(workspace, { exists: true, digest: readPolicyDocument(workspace).digest }, policy('build'))
  assert.equal(replaced.file, 'strict.yaml')
  assert.equal(readFileSync(join(control, 'strict.yaml'), 'utf8'), policy('build'))
  assert.equal(readFileSync(join(control, 'policy.yaml'), 'utf8'), policy('src'))

  writeFileSync(join(control, 'policy.active'), '', { mode: 0o600 })
  assert.equal(readPolicySelection(workspace).state, 'invalid')
  writeFileSync(join(control, 'policy.active'), 'missing.yaml\n', { mode: 0o600 })
  const invalid = readPolicySelection(workspace)
  assert.equal(invalid.state, 'invalid')
  assert.equal(invalid.reason, 'invalid-selection')
  assert.equal(readSelectedConfig(context, registry).fallback, 'invalid-selection')
  assert.equal(writePolicySelection(workspace, 'policy.yaml').active, 'policy.yaml')
})

test('an unconfigured activation gets a read-only trust without writing the trust store', async t => {
  const workspace = await newHome('guard-fallback-workspace'), home = await newHome('guard-fallback-home')
  const context: Context = { subject: { product: 'guard', host: 'fallback-test', session: 's1', generation: 1 }, workspace, revision: 1 }
  let stops = 0
  const trust = createGuardTrust(home, () => readSelectedConfig(context, registry), () => { stops += 1 }, 'fallback-user')
  t.after(() => { try { trust.close() } catch {} })

  assert.equal(trust.begin(), undefined)
  assert.deepEqual(trust.current().tools, ['read'])
  const details = trust.details()
  assert.equal(details.scope, 'readonly')
  assert.equal(details.fallback, 'missing')
  assert.deepEqual(details.policyFiles, [])
  await assert.rejects(import('node:fs/promises').then(fs => fs.stat(join(home, 'dsh-session-guard'))), { code: 'ENOENT' })

  mkdirSync(join(workspace, '.dsh-guard'), { mode: 0o700 })
  writeFileSync(join(workspace, '.dsh-guard', 'policy.yaml'), policy('src'), { mode: 0o600 })
  assert.throws(() => trust.current(), /changed/)
  const challenge = trust.begin()
  assert.ok(challenge, 'a newly configured policy still requires human confirmation')
  assert.equal(stops, 1)
  trust.confirm(challenge, 'workspace')
  assert.equal(trust.details().scope, 'workspace')
  writeFileSync(join(workspace, '.dsh-guard', 'strict.yaml'), policy('docs'), { mode: 0o600 })
  assert.throws(() => trust.current(), /changed/)
  assert.throws(() => trust.begin(), /configuration changed after a confirmed policy/)
  assert.throws(() => trust.current())
})

test('a deeply nested hundred-path policy remains readable after the larger policy limit', async () => {
  const workspace = await newHome('guard-large-policy'), home = await newHome('guard-large-policy-home')
  const control = join(workspace, '.dsh-guard')
  mkdirSync(control, { mode: 0o700 })
  const paths: string[] = []
  for (let branch = 0; branch < 10; branch += 1) for (let leaf = 0; leaf < 10; leaf += 1) {
    const path = [`group-${branch}`, `member-${leaf}`, 'level-01', 'level-02', 'level-03', 'level-04', 'level-05', 'level-06', 'level-07', 'level-08', 'level-09', 'level-10'].join('/')
    paths.push(path)
    mkdirSync(join(workspace, path), { recursive: true })
  }
  const text = `version: 1\ntools:\n  read:\n    read:\n      allow:\n${paths.map(path => `        - ${path}`).join('\n')}\n`
  writeFileSync(join(control, 'policy.yaml'), text, { mode: 0o600 })
  assert.ok(Buffer.byteLength(text) > 4096, 'the stress policy exceeds the old 4 KiB limit')
  const context: Context = { subject: { product: 'guard', host: 'policy-test', session: 'large', generation: 1 }, workspace, revision: 1 }
  const config = readConfig(context, registry)
  assert.deepEqual(config.tools, ['read'])
  assert.equal(JSON.stringify(config.snapshot).includes(paths[0]), true)
  writePolicySelection(workspace, 'policy.yaml')
  assert.equal(readPolicyDocument(workspace).digest, readConfig(context, registry).digest)
})

test('a fresh activation that adopts workspace trust does not later widen read through fallback', async t => {
  const workspace = await newHome('guard-auto-workspace'), home = await newHome('guard-auto-home')
  const context: Context = { subject: { product: 'guard', host: 'fallback-test', session: 'auto', generation: 1 }, workspace, revision: 1 }
  mkdirSync(join(workspace, '.dsh-guard'), { mode: 0o700 })
  writeFileSync(join(workspace, '.dsh-guard', 'policy.yaml'), policy('src'), { mode: 0o600 })
  const first = createGuardTrust(home, () => readSelectedConfig(context, registry), () => {}, 'auto-user')
  const challenge = first.begin(); assert.ok(challenge)
  first.confirm(challenge, 'workspace')
  first.close()
  const second = createGuardTrust(home, () => readSelectedConfig(context, registry), () => {}, 'auto-user')
  t.after(() => { try { second.close() } catch {} })
  assert.equal(second.begin(), undefined)
  assert.equal(second.details().scope, 'workspace')
  assert.equal(second.current().fallback, undefined)
  writeFileSync(join(workspace, '.dsh-guard', 'strict.yaml'), policy('docs'), { mode: 0o600 })
  assert.throws(() => second.current(), /changed/)
  assert.throws(() => second.begin(), /configuration changed after a confirmed policy/)
})

test('a reloaded activation cannot auto fallback after a confirmed workspace policy', async t => {
  const workspace = await newHome('guard-reload-workspace'), home = await newHome('guard-reload-home')
  const context: Context = { subject: { product: 'guard', host: 'fallback-test', session: 'reload', generation: 1 }, workspace, revision: 1 }
  const control = join(workspace, '.dsh-guard')
  mkdirSync(control, { mode: 0o700 })
  writeFileSync(join(control, 'policy.yaml'), policy('src'), { mode: 0o600 })
  const first = createGuardTrust(home, () => readSelectedConfig(context, registry), () => {}, 'reload-user')
  const challenge = first.begin(); assert.ok(challenge)
  first.confirm(challenge, 'workspace')
  first.close()

  writeFileSync(join(control, 'strict.yaml'), policy('docs'), { mode: 0o600 })
  const second = createGuardTrust(home, () => readSelectedConfig(context, registry), () => {}, 'reload-user')
  t.after(() => { try { second.close() } catch {} })
  assert.equal(readSelectedConfig(context, registry).fallback, 'multiple')
  assert.throws(() => second.begin(), /configuration changed after a confirmed policy/)
  assert.throws(() => second.current())

  rmSync(control, { recursive: true, force: true })
  const third = createGuardTrust(home, () => readSelectedConfig(context, registry), () => {}, 'reload-user')
  t.after(() => { try { third.close() } catch {} })
  assert.equal(readSelectedConfig(context, registry).fallback, 'missing')
  assert.throws(() => third.begin(), /configuration changed after a confirmed policy/)
  assert.throws(() => third.current())
})
