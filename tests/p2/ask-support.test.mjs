import test from 'node:test'
import assert from 'node:assert/strict'
import { ASK_EFFECTS, askEffectsFor } from '../../packages/policy/src/index.ts'
import { approvalEffectsFor, approvalSummaryFor, sanitizeApprovalText } from '../../packages/dsh-adapter/src/approval-input.ts'

const samples = {
  read: { file_path: 'secret/data.txt' },
  write: { file_path: 'build/data.txt' },
  edit: { file_path: 'build/data.txt' },
  grep: { pattern: 'needle', path: 'allowed' },
  glob: { pattern: '**/*.txt', path: 'allowed' },
  bash: { command: 'printf hello', description: 'ignored description' },
  web_search: { queries: ['guard'] },
  web_fetch: { url: 'http://127.0.0.1/marker' },
}

test('every ask-capable tool has an argument-to-effect mapping', () => {
  for (const [name, effects] of Object.entries(ASK_EFFECTS)) {
    const sample = samples[name]
    assert.ok(sample, `a new ask tool ${name} must also update the adapter's argument mapping and this test sample`)
    const mapped = approvalEffectsFor(name, sample)
    assert.ok(mapped, `adapter must understand ask tool ${name}`)
    assert.deepEqual(mapped.map(item => item.effect).sort(), [...effects].sort(), `adapter effects differ for ${name}`)
  }
})

test('ask argument mapping is fail-closed on unknown tools and incomplete arguments', () => {
  assert.equal(askEffectsFor('unknown'), undefined)
  assert.equal(approvalEffectsFor('unknown', { file_path: 'x' }), undefined)
  assert.equal(approvalEffectsFor('read', {}), undefined)
})

test('human approval summaries expose the exact command, path and url and sanitize controls', () => {
  assert.match(approvalSummaryFor('bash', { command: "printf 'P2_SHELL_APPROVED' > build/x", description: 'not the command' }), /P2_SHELL_APPROVED/)
  assert.match(approvalSummaryFor('read', { file_path: 'secret/data.txt' }), /secret\/data\.txt/)
  assert.match(approvalSummaryFor('web_fetch', { url: 'http://127.0.0.1/marker' }), /127\.0\.0\.1\/marker/)
  assert.match(approvalSummaryFor('web_search', { queries: ['first', 'second'] }), /first.*second/)
  assert.doesNotMatch(sanitizeApprovalText('bad\nline\u0007'), /\u0007/)
  assert.match(sanitizeApprovalText('bad\nline'), /\\n/)
  assert.match(sanitizeApprovalText('safe\u202Eoverride'), /\[U\+202E\]/)
  const long = sanitizeApprovalText('y'.repeat(1700))
  assert.match(long, /\[truncated; 1700 chars total\]/)
  assert.ok(long.length < 1700)
  assert.match(sanitizeApprovalText('a'.repeat(2000)), /truncated; 2000 chars total/)
})
