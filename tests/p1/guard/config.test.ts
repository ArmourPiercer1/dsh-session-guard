/* v040-scenarios
[{"group":"guard","product":"guard","host":"none","backend":"none","owner":"R3.1","variant":"config","evidence":["test:pass"],"tests":[["config-trust","R3.1 可信配置绑定工作区与人工确认","有效策略绑定真实工作区与受保护目录，并拒绝伪造、取消、并发、过期、迁移、重启和确认后的变化"]]}]
*/
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { decide, type Capability, type Context, type Effect } from '@dsh-session-guard/policy'
import { openSession } from '../../../packages/execution/src/session.ts'
import { PolicyConflict, readConfig, readConfigCandidate, readPolicyDocument, writePolicyDocument, type GuardConfig } from '../../../packages/session-guard/src/config.ts'
import { previewConfig } from '../../../packages/session-guard/src/preview.ts'
import { createGuardTrust, type Challenge } from '../../../packages/session-guard/src/trust.ts'
import { newHome } from '../support/home.mjs'

const key = (name: string) => ({ source: 'native', owner: 'fixture', name })
const refused = (action: () => unknown): void => { assert.throws(action, Error) }
const verdict = (cfg: GuardConfig, name: string, effect: Effect): string =>
  decide(cfg.snapshot, { context: cfg.context, key: key(name), effects: [effect] }).verdict
const requireChallenge = (value: Challenge | undefined): Challenge => { assert.ok(value); return value }

test('R3.1 可信配置绑定工作区与人工确认', async t => {
  const workspace = await newHome('guard-workspace')
  const privateHome = await newHome('guard-private')
  assert.notEqual(workspace, privateHome)
  const control = join(workspace, '.dsh-guard')
  const file = join(control, 'policy.yaml')
  for (const name of ['src', 'docs', 'build', '.dsh-guard']) mkdirSync(join(workspace, name))
  const runtime = { read: ['/runtime/bin/helper'], write: [] }
  const caps: Capability[] = [
    { key: key('read'), executor: 'fs', effects: ['read'], service: 'files' },
    { key: key('grep'), executor: 'process', effects: ['read', 'execute'], service: 'search', runtime },
    { key: key('bash'), executor: 'terminal', effects: ['read', 'write', 'execute'], service: 'pty', runtime },
    { key: key('web_search'), executor: 'web', effects: ['web'], service: 'search-web' },
    { key: key('web_fetch'), executor: 'web', effects: ['web'], service: 'fetch-web' },
  ]
  const ctx = (session = 's1', generation = 1, ws = workspace, revision = 0): Context => ({
    subject: { product: 'guard', host: 'host-a', session, generation }, workspace: ws, revision,
  })

  assert.throws(() => readConfig(ctx(), caps), /field policy\.source:/)
  const policyYaml = `version: 1
sandboxBackend: landlock
tools:
  read:
    read:
      allow: [src, docs]
  grep:
    read:
      allow: [src, docs]
  bash:
    read:
      allow: [src, build]
    write:
      allow: [build]
  web_search:
    web: allow
  web_fetch:
    web: deny
`
  const changedYaml = policyYaml
    .replace('web_search:\n    web: allow', 'web_search:\n    web: deny')
    .replace('web_fetch:\n    web: deny', 'web_fetch:\n    web: allow')
  assert.notEqual(changedYaml, policyYaml)
  const invalid = (yaml: string, field: RegExp): void => { writeFileSync(file, yaml); assert.throws(() => readConfig(ctx(), caps), field) }
  invalid('version: 1\ntools: {\n', /field policy:/)
  invalid('version: 1\ntools:\n  read:\n    read:\n      allow: [src]\n    extra: deny\n', /field policy\.tools\.read:/)
  invalid('version: 1\ntools:\n  grep:\n    read:\n      allow: [src]\n      ask: [docs]\n', /field policy\.tools\.grep\.read\.ask:/)
  invalid('version: 1\ntools:\n  read:\n    read:\n      default: ask\n', /field policy\.tools\.read\.read\.default:/)
  invalid('version: 1\ntools:\n  read:\n    write:\n      allow: [build]\n', /field policy\.tools\.read\.write:/)
  invalid(`version: 1\ntools:\n  read:\n    read:\n      allow: [src, ${JSON.stringify(privateHome)}]\n`, /field policy\.tools\.read\.read\.allow\[1\]:/)

  writeFileSync(file, policyYaml)
  const config = readConfig(ctx(), caps)
  assert.equal(config.source, file); assert.equal(config.snapshot.backend, 'landlock')
  assert.deepEqual(config.tools, ['bash', 'grep', 'read', 'web_fetch', 'web_search'])
  assert.ok(config.rootId.length > 0 && config.sourceId.length > 0); assert.match(config.digest, /^[0-9a-f]{64}$/)

  const candidate = readConfigCandidate(ctx(), caps, policyYaml)
  assert.deepEqual(candidate.tools, config.tools)
  assert.equal(candidate.digest, config.digest)
  assert.match(candidate.sourceId, /^pending:/)
  assert.equal(verdict(candidate, 'web_search', { effect: 'web' }), 'allow')
  refused(() => readConfigCandidate(ctx(), caps, 'version: 1\ntools: {\n'))
  const changedCandidate = readConfigCandidate(ctx(), caps, changedYaml)
  assert.equal(verdict(changedCandidate, 'web_search', { effect: 'web' }), 'deny')
  assert.equal(verdict(changedCandidate, 'web_fetch', { effect: 'web' }), 'allow')
  assert.notEqual(changedCandidate.digest, config.digest)
  let candidateActivated = false
  const candidateTrust = createGuardTrust(privateHome, () => readConfigCandidate(ctx(), caps, policyYaml), () => { candidateActivated = true }, 'candidate-only')
  assert.throws(() => candidateTrust.begin(), /candidate policy source cannot be trusted/)
  assert.equal(candidateActivated, false)
  candidateTrust.close()
  const emptyWorkspace = await newHome('guard-candidate')
  const noFileCandidate = readConfigCandidate(ctx('s9', 1, emptyWorkspace, 0), caps, policyYaml)
  assert.deepEqual(noFileCandidate.tools, config.tools)

  const alias = join(workspace, 'workspace-alias'); symlinkSync(workspace, alias, 'dir')
  assert.throws(() => readConfig(ctx('s1', 1, alias), caps), /field context\.workspace:/)
  const linkedControl = join(workspace, 'linked-control'); mkdirSync(linkedControl); symlinkSync(control, join(linkedControl, '.dsh-guard'), 'dir')
  assert.throws(() => readConfig(ctx('s1', 1, linkedControl), caps), /field policy\.source:/)
  const linkedPolicy = join(workspace, 'linked-policy'); mkdirSync(linkedPolicy); mkdirSync(join(linkedPolicy, '.dsh-guard')); symlinkSync(file, join(linkedPolicy, '.dsh-guard', 'policy.yaml'))
  assert.throws(() => readConfig(ctx('s1', 1, linkedPolicy), caps), /field policy\.source:/)

  const allowedFile = join(workspace, 'src', 'template.txt'); writeFileSync(allowedFile, 'template-content')
  const preview = previewConfig(config)
  assert.match(preview.digest, /^[0-9a-f]{64}$/)
  for (const part of [file, workspace, '.dsh-guard', join(workspace, 'src'), join(workspace, 'docs'), join(workspace, 'build'), '/runtime/bin/helper'])
    assert.ok(preview.text.includes(part))
  const buildOut = join(workspace, 'build', 'out')
  assert.equal(verdict(config, 'read', { effect: 'read', target: allowedFile }), 'allow')
  assert.equal(verdict(config, 'read', { effect: 'read', target: buildOut }), 'deny')
  assert.equal(verdict(config, 'read', { effect: 'read', target: file }), 'deny')
  assert.equal(verdict(config, 'bash', { effect: 'write', target: buildOut }), 'allow')
  assert.equal(verdict(config, 'bash', { effect: 'write', target: file }), 'deny')
  assert.equal(verdict(config, 'bash', { effect: 'execute' }), 'allow'); assert.equal(verdict(config, 'grep', { effect: 'execute' }), 'allow')
  assert.equal(verdict(config, 'web_search', { effect: 'web' }), 'allow'); assert.equal(verdict(config, 'web_fetch', { effect: 'web' }), 'deny')

  assert.match(readFileSync(file, 'utf8'), /^version: 1/)
  const reader = openSession(config.context, config.snapshot)
  try {
    const opened = reader.read({ context: config.context, key: key('read'), service: 'files', callId: 'allowed-read', target: allowedFile, deadline: Date.now() + 60_000 })
    if (!opened.ok) assert.fail(`allowed read refused: ${opened.reason}`)
    assert.equal(opened.value, 'template-content')
    const sealed = reader.read({ context: config.context, key: key('read'), service: 'files', callId: 'policy-read', target: file, deadline: Date.now() + 60_000 })
    assert.equal(sealed.ok, false)
  } finally { reader.close() }

  let stops = 0
  let liveReader: ReturnType<typeof openSession> | undefined
  const trust = createGuardTrust(privateHome, () => readConfig(ctx(), caps), () => { liveReader?.close(); stops += 1 }, 'alice')
  const discarded = requireChallenge(trust.begin()); trust.cancel()
  refused(() => trust.confirm(discarded, 'workspace')); refused(() => trust.current())
  const older = requireChallenge(trust.begin()), newer = requireChallenge(trust.begin())
  assert.notEqual(older.token, newer.token)
  refused(() => trust.confirm({ ...newer }, 'workspace')); refused(() => trust.confirm({ ...newer, token: '0'.repeat(64) }, 'workspace')); refused(() => trust.confirm(older, 'workspace'))
  trust.confirm(newer, 'workspace')
  const active = trust.current()
  assert.equal(stops, 0); assert.equal(active.context.subject.session, 's1')
  assert.equal(verdict(active, 'web_search', { effect: 'web' }), 'allow'); assert.equal(verdict(active, 'web_fetch', { effect: 'web' }), 'deny')
  const activePreview = previewConfig(active)
  assert.equal(activePreview.digest, newer.digest); assert.equal(activePreview.text, newer.preview)
  refused(() => trust.confirm(newer, 'workspace')); assert.equal(stops, 0)
  assert.equal(trust.begin(), undefined); assert.equal(trust.current().context.subject.session, 's1')
  const activated = openSession(active.context, active.snapshot)
  liveReader = activated
  let reads = 0
  const read = trust.bind((callId: string) => {
    reads++
    return activated.read({context: active.context, key: key('read'), service: 'files', callId, target: allowedFile, deadline: Date.now() + 60_000})
  })
  assert.deepEqual(read('initial'), {ok: true, value: 'template-content'})
  writeFileSync(file, changedYaml)
  refused(() => read('changed'))
  assert.equal(reads, 1)
  assert.equal(activated.read({context: active.context, key: key('read'), service: 'files', callId: 'closed', target: allowedFile, deadline: Date.now() + 60_000}).ok, false)
  refused(() => trust.current()); assert.equal(stops, 1)
  refused(() => trust.current()); assert.equal(stops, 1)
  const stale = requireChallenge(trust.begin())
  writeFileSync(file, changedYaml + '# edited during confirmation\n')
  refused(() => trust.confirm(stale, 'workspace')); assert.equal(stops, 1)
  refused(() => trust.current())
  writeFileSync(file, changedYaml)
  const changed = requireChallenge(trust.begin()); trust.confirm(changed, 'workspace')
  const changedConfig = trust.current()
  refused(() => read('stale'))
  assert.equal(reads, 1)
  assert.equal(stops, 1)
  assert.equal(verdict(changedConfig, 'web_search', { effect: 'web' }), 'deny'); assert.equal(verdict(changedConfig, 'web_fetch', { effect: 'web' }), 'allow')
  const replacement = join(control, 'policy.next.yaml')
  writeFileSync(replacement, changedYaml); renameSync(replacement, file)
  refused(() => trust.current()); assert.equal(stops, 2)
  const recreated = requireChallenge(trust.begin()); trust.confirm(recreated, 'workspace')
  const inodeConfig = trust.current(), inodePreview = previewConfig(inodeConfig)
  assert.equal(verdict(inodeConfig, 'web_fetch', { effect: 'web' }), 'allow')
  trust.cancel(); assert.equal(stops, 3); refused(() => trust.current())
  trust.close(); assert.equal(stops, 3)
  let restartedStops = 0
  const restarted = createGuardTrust(privateHome, () => readConfig(ctx('s2', 2), caps), () => { restartedStops += 1 }, 'alice')
  assert.equal(restarted.begin(), undefined)
  const reused = restarted.current()
  assert.equal(reused.context.subject.session, 's2'); assert.equal(previewConfig(reused).digest, inodePreview.digest)
  assert.equal(verdict(reused, 'web_search', { effect: 'web' }), 'deny'); assert.equal(verdict(reused, 'web_fetch', { effect: 'web' }), 'allow')
  writeFileSync(file, policyYaml)
  refused(() => restarted.current()); assert.equal(restartedStops, 1)
  const pending = requireChallenge(restarted.begin())
  let rivalStops = 0
  const rival = createGuardTrust(privateHome, () => readConfig(ctx('rival', 9), caps), () => { rivalStops += 1 }, 'alice')
  const rivalPending = requireChallenge(rival.begin())
  refused(() => rival.confirm(pending, 'workspace')); refused(() => restarted.confirm(rivalPending, 'workspace'))
  refused(() => restarted.current())
  restarted.cancel(); rival.cancel()
  refused(() => restarted.confirm(pending, 'workspace')); refused(() => rival.confirm(rivalPending, 'workspace'))
  assert.equal(restartedStops, 1); assert.equal(rivalStops, 0); rival.close()
  t.mock.timers.enable({ apis: ['Date'] })
  const expiring = requireChallenge(restarted.begin())
  t.mock.timers.tick(300_001)
  refused(() => restarted.confirm(expiring, 'workspace'))
  t.mock.timers.reset()
  assert.equal(restartedStops, 1); refused(() => restarted.current()); restarted.close()
  const document = readPolicyDocument(workspace)
  assert.equal(document.exists, true); assert.equal(document.content, policyYaml); assert.ok(document.digest)
  assert.throws(() => writePolicyDocument(workspace, { exists: true, digest: '0'.repeat(64) }, changedYaml), PolicyConflict)
  const written = writePolicyDocument(workspace, { exists: true, digest: document.digest }, changedYaml)
  assert.equal(written.exists, true); assert.equal(readPolicyDocument(workspace).content, changedYaml)
  assert.throws(() => writePolicyDocument(workspace, { exists: false }, policyYaml), PolicyConflict)
  const empty = await newHome('guard-policy-file')
  assert.equal(readPolicyDocument(empty).exists, false)
  assert.equal(writePolicyDocument(empty, { exists: false }, policyYaml).exists, true)
  assert.equal(readPolicyDocument(empty).content, policyYaml)
})
