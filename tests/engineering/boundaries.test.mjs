import test from 'node:test';
import assert from 'node:assert/strict';
import { violations } from '../../scripts/boundaries.mjs';

const allowed = (file, src) => assert.deepEqual(violations(file, src), [], `${file}: expected allowed`);
const denied = (file, src) => assert.ok(violations(file, src).length > 0, `${file}: expected violation`);

test('boundaries', async (t) => {
  await t.test('allows layer edges and type-only imports', () => {
    allowed('src/execution/a.ts', "import { p } from '../policy/p.ts';\n");
    allowed('src/execution/a.ts', "import type { P } from '../policy/p.ts';\nexport type { P } from '../policy/p.ts';\n");
    allowed('src/adapter/a.ts', "import { e } from '../execution/e.ts';\nimport { p } from '../policy/p.ts';\n");
    allowed('src/approval/a.ts', "import { p } from '../policy/p.ts';\n");
    allowed('src/officer/a.ts', "import { a } from '../adapter/a.ts';\n");
    allowed('src/service/a.ts', "import '../adapter/a.ts';\nimport '../approval/a.ts';\nimport '../officer/o.ts';\n");
    allowed('src/ui/a.ts', "import '../contract/c.ts';\n");
    allowed('src/policy/a.ts', "import { createHash } from 'node:crypto'")
    allowed('src/adapter/a.ts', "await import('@deepseek-ai/dsh-home-paths')")
    denied('src/contract/a.ts', "type Leak = import('../service/store.ts').T")
    denied('src/adapter/a.ts', "import '@dsh-agent-team/policy'")
    denied('src/adapter/a.ts', "export * from '@deepseek-ai/dsh-scope/src/index.ts'")
    denied('src/new/a.ts', 'export const x = 1')
    allowed('src/contract/a.ts', 'export type X = { a: string };\n');
  });

  await t.test('rejects forbidden type imports and exports', () => {
    denied('src/policy/a.ts', "import type { X } from '../execution/a.ts';\n");
    denied('src/policy/a.ts', "export type { X } from '../execution/a.ts';\n");
    denied('src/contract/a.ts', "import type { X } from '../policy/p.ts';\n");
  });

  await t.test('rejects dynamic, require, package, escape, and builtin use', () => {
    denied('src/policy/a.ts', "const x = 'p';\nimport(x);\n");
    denied('src/execution/a.ts', "const p = require('../policy/p.ts');\n");
    denied('src/adapter/a.ts', "import '@deepseek-ai/dsh-team';\n");
    denied('src/adapter/a.ts', "import '@deepseek-ai/dsh-tools/src/foo';\n");
    denied('src/execution/a.ts', "import '../../../../outside.ts';\n");
    denied('src/policy/a.ts', "import fs from 'node:fs';\n");
  });

  await t.test('rejects wrong edges and ignores import-like strings', () => {
    denied('src/execution/a.ts', "import '../adapter/a.ts';\n");
    denied('src/ui/a.ts', "import '../service/s.ts';\n");
    allowed('src/policy/a.ts', "export const text = \"import x from '../execution/a.ts'\";\n");
  });
});
