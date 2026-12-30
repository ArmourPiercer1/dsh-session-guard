/* v040-scenarios
[{"group":"guard","product":"guard","host":"none","backend":"none","owner":"P6","variant":"external-tools","evidence":["test:pass"],"tests":[
  ["external-tools-policy","Opaque external tool modes are explicit, per-Agent availability-aware and preview-bound","External tool names and modes are validated; availability and definition fingerprints only appear in preview text, not the preview digest or policy identity"]]}]
*/
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Capability, Context } from '@dsh-session-guard/policy'
import {
  externalToolFingerprint,
  readConfig,
  withExternalAvailability,
  type GuardConfig,
} from '../../../packages/session-guard/src/config.ts'
import { previewConfig } from '../../../packages/session-guard/src/preview.ts'
import { newHome } from '../support/home.mjs'

const readCapability: Capability = {
  key: { source: 'native', owner: 'fixture', name: 'read' },
  service: 'files', executor: 'fs', effects: ['read'],
}
const registry = [readCapability]

async function fixture(policy: string): Promise<{ config: GuardConfig; context: Context }> {
  const workspace = await newHome('guard-external-workspace')
  mkdirSync(join(workspace, '.dsh-guard'), { mode: 0o700 })
  writeFileSync(join(workspace, '.dsh-guard', 'policy.yaml'), policy, { mode: 0o600 })
  const context: Context = { subject: { product: 'guard', host: 'external-test', session: 's1', generation: 1 }, workspace, revision: 1 }
  return { config: readConfig(context, registry), context }
}
const base = "version: 1\ntools:\n  read:\n    read:\n      allow: [src]\n"

test('external tool modes are explicit, sorted, availability-aware and fingerprint-bound', async () => {
  const { config } = await fixture(base + "externalTools:\n  plugin_b: ask\n  plugin_a: allow\n")
  assert.deepEqual(config.externals.map(entry => [entry.name, entry.mode, entry.available]), [['plugin_a', 'allow', false], ['plugin_b', 'ask', false]])
  const available = withExternalAvailability(config, [
    { name: 'plugin_a', fingerprint: externalToolFingerprint({ name: 'plugin_a', description: 'A', parameters: {} }) },
    { name: 'plugin_b', fingerprint: externalToolFingerprint({ name: 'plugin_b', description: 'B', parameters: {} }) },
  ])
  assert.deepEqual(available.externals.map(entry => [entry.name, entry.mode, entry.available]), [['plugin_a', 'allow', true], ['plugin_b', 'ask', true]])
  assert.match(previewConfig(available).text, /外部工具/)
  assert.match(previewConfig(available).text, /plugin_a：允许/)
  const oldDigest = previewConfig(available).digest
  const changed = withExternalAvailability(config, [
    { name: 'plugin_a', fingerprint: externalToolFingerprint({ name: 'plugin_a', description: 'A changed', parameters: {} }) },
    { name: 'plugin_b', fingerprint: externalToolFingerprint({ name: 'plugin_b', description: 'B', parameters: {} }) },
  ])
  // Availability/fingerprint are catalog observations, not policy identity:
  // MCP/plugin jitter must not invalidate enforced native trust.
  assert.equal(previewConfig(changed).digest, oldDigest)
  assert.equal(previewConfig(config).digest, oldDigest)
  assert.match(previewConfig(config).text, /plugin_a：允许（当前不可用）/)
})

test('external tool policy rejects reserved names, bad modes and invalid definitions', async () => {
  await assert.rejects(fixture(base + "externalTools:\n  read: allow\n"), /policy\.externalTools\.read/)
  for (const reserved of ['skill', 'read_script', 'structured_output', 'team_status', 'wait_agent']) {
    await assert.rejects(fixture(base + `externalTools:\n  ${reserved}: allow\n`), /policy\.externalTools\./)
  }
  await assert.rejects(fixture(base + "externalTools:\n  plugin_a: permit\n"), /policy\.externalTools\.plugin_a/)
  await assert.rejects(fixture(base + "externalTools:\n  - plugin_a\n"), /policy\.externalTools/)
  await assert.rejects(fixture(base + "externalTools:\n  'bad/name': allow\n"), /policy\.externalTools/)
  assert.throws(() => externalToolFingerprint(null), /externalTools/)
  assert.throws(() => externalToolFingerprint({ name: 'Bad Name' }), /externalTools/)
})

test('external tool limits bound total entries and each MCP server', async () => {
  const tooMany = Array.from({ length: 257 }, (_, index) => `  tool_${index}: allow`).join('\n')
  await assert.rejects(fixture(base + `externalTools:\n${tooMany}\n`), /at most 256 external tools/)
  const perServer = Array.from({ length: 17 }, (_, index) => `  mcp__srv__tool_${index}: allow`).join('\n')
  await assert.rejects(fixture(base + `externalTools:\n${perServer}\n`), /at most 16 tools per MCP server/)
  const boundary = Array.from({ length: 16 }, (_, index) => `  mcp__srv__tool_${index}: allow`).join('\n')
  const { config } = await fixture(base + `externalTools:\n${boundary}\n`)
  assert.equal(config.externals.length, 16)
})

test('skill policy is explicit, per-skill and preview-bound', async () => {
  const { config } = await fixture(base + "skills:\n  skill-allow: allow\n  skill-ask: ask\n  skill-deny: deny\n")
  assert.deepEqual(config.skills.map(entry => [entry.name, entry.mode]), [['skill-allow', 'allow'], ['skill-ask', 'ask'], ['skill-deny', 'deny']])
  assert.match(previewConfig(config).text, /工作区技能/)
  assert.match(previewConfig(config).text, /skill-allow：允许/)
  assert.match(previewConfig(config).text, /skill-deny：拒绝/)
  const firstDigest = previewConfig(config).digest
  const { config: changed } = await fixture(base + "skills:\n  skill-allow: allow\n  skill-ask: allow\n  skill-deny: deny\n")
  assert.notEqual(previewConfig(changed).digest, firstDigest)
  const { config: noSkills } = await fixture(base)
  assert.deepEqual(noSkills.skills, [])
  await assert.rejects(fixture(base + "skills:\n  BadName: allow\n"), /policy\.skills/)
  await assert.rejects(fixture(base + "skills:\n  skill-allow: permit\n"), /policy\.skills\.skill-allow/)
  await assert.rejects(fixture(base + "skills:\n  - skill-allow\n"), /policy\.skills/)
})
