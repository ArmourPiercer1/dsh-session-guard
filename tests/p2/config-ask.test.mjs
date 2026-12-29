import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { decide } from '../../packages/policy/src/decide.ts'
import { readConfig } from '../../packages/session-guard/src/config.ts'
import { previewConfig } from '../../packages/session-guard/src/preview.ts'
import { newHome } from '../p1/support/home.mjs'

const key = name => ({ source: 'fixture', owner: 'guard', name })
const caps = [
  { key: key('read'), executor: 'fs', effects: ['read'], service: 'files' },
  { key: key('write'), executor: 'fs', effects: ['write'], service: 'files' },
  { key: key('edit'), executor: 'fs', effects: ['read', 'write'], service: 'files' },
  { key: key('grep'), executor: 'process', effects: ['read', 'execute'], service: 'search', runtime: { read: [], write: [] } },
  { key: key('bash'), executor: 'terminal', effects: ['read', 'write', 'execute'], service: 'pty', runtime: { read: [], write: [] } },
  { key: key('web_search'), executor: 'web', effects: ['web'], service: 'web-search' },
  { key: key('web_fetch'), executor: 'web', effects: ['web'], service: 'web-fetch' },
]
const context = workspace => ({ subject: { product: 'guard', host: 'p2', session: 's1', generation: 1 }, workspace, revision: 0 })

test('ask policy support and configuration refusal', async t => {
  await t.test('supported asks compile to approval and body snapshots', async () => {
    const workspace = await newHome('p2-ask-policy')
    for (const dir of ['allowed', 'secret', 'build', '.dsh-guard']) mkdirSync(join(workspace, dir))
    writeFileSync(join(workspace, '.dsh-guard', 'policy.yaml'), `version: 1
sandboxBackend: landlock
tools:
  read:
    read:
      allow: [allowed]
      ask: [secret]
  bash:
    read:
      allow: [allowed]
    write:
      allow: [build]
    execute: ask
  grep:
    read:
      allow: [allowed]
    execute: ask
  web_search:
    web: ask
`)
    const config = readConfig(context(workspace), caps)
    const verdict = (snapshot, name, effect, target) => decide(snapshot, {
      context: config.context, key: key(name), effects: [target === undefined ? { effect } : { effect, target }],
    }).verdict
    assert.equal(verdict(config.snapshot, 'read', 'read', 'secret'), 'ask')
    assert.equal(verdict(config.bodySnapshot, 'read', 'read', 'secret'), 'allow')
    assert.equal(verdict(config.snapshot, 'read', 'read', '.dsh-guard/policy.yaml'), 'deny')
    assert.equal(verdict(config.bodySnapshot, 'read', 'read', '.dsh-guard/policy.yaml'), 'deny')
    assert.equal(verdict(config.snapshot, 'bash', 'execute'), 'ask')
    assert.equal(verdict(config.bodySnapshot, 'bash', 'execute'), 'allow')
    assert.equal(verdict(config.snapshot, 'grep', 'execute'), 'ask')
    assert.equal(verdict(config.bodySnapshot, 'grep', 'execute'), 'allow')
    assert.equal(verdict(config.snapshot, 'web_search', 'web'), 'ask')
    assert.equal(verdict(config.bodySnapshot, 'web_search', 'web'), 'allow')
    const preview = previewConfig(config, { bwrap: true, unshare: true })
    assert.match(preview.text, /需批准读取：/)
    assert.match(preview.text, /执行：需要批准/)
    assert.match(preview.text, /Web：需要批准/)
    assert.doesNotMatch(preview.text, /不支持审批/)
    // A hard-protected path may be mentioned in ask rules but can never be
    // approved; the preview must not claim it is approvable.
    const withProtected = await newHome('p2-ask-protected')
    for (const dir of ['allowed', 'secret', '.dsh-guard']) mkdirSync(join(withProtected, dir))
    writeFileSync(join(withProtected, '.dsh-guard', 'policy.yaml'), `version: 1
sandboxBackend: landlock
tools:
  read:
    read:
      allow: [allowed]
      ask: [secret, .dsh-guard]
`)
    const protectedConfig = readConfig(context(withProtected), caps)
    const protectedPreview = previewConfig(protectedConfig, { bwrap: true, unshare: true })
    assert.match(protectedPreview.text, /需批准读取：.*secret/)
    assert.doesNotMatch(protectedPreview.text, /需批准读取：.*\.dsh-guard/)
  })

  await t.test('unsupported ask effects and ambiguous lists are refused at config time', async () => {
    const workspace = await newHome('p2-ask-refusal')
    for (const dir of ['allowed', 'secret', 'build', '.dsh-guard']) mkdirSync(join(workspace, dir))
    const file = join(workspace, '.dsh-guard', 'policy.yaml')
    const invalid = (yaml, pattern) => {
      writeFileSync(file, yaml)
      assert.throws(() => readConfig(context(workspace), caps), pattern)
    }
    invalid(`version: 1
tools:
  grep:
    read:
      allow: [allowed]
      ask: [secret]
`, /field policy\.tools\.grep\.read\.ask:/)
    invalid(`version: 1
tools:
  bash:
    read:
      allow: [allowed]
      ask: [secret]
`, /field policy\.tools\.bash\.read\.ask:/)
    invalid(`version: 1
tools:
  read:
    read:
      allow: [allowed]
      deny: [allowed]
`, /field policy\.tools\.read\.read\.deny:/)
  })
})
