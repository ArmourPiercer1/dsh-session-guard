import test from 'node:test';
import assert from 'node:assert/strict';
import { packageViolations } from '../../scripts/boundaries.mjs';

const allowed = (file, src) => assert.deepEqual(packageViolations(file, src), [], `${file}: expected allowed`);
const denied = (file, src) => assert.ok(packageViolations(file, src).length > 0, `${file}: expected violation`);

test('package boundaries', async (t) => {
  await t.test('allows internal layer edges and public host peers', () => {
    allowed('packages/policy/src/a.ts', "import { createHash } from 'node:crypto';\n");
    allowed('packages/execution/src/a.ts', "import { p } from '@dsh-session-guard/policy';\nimport { f } from 'node:fs';\n");
    allowed('packages/dsh-adapter/src/a.ts', "import { e } from '@dsh-session-guard/execution';\nimport { p } from '@dsh-session-guard/policy';\n");
    allowed('packages/session-guard/src/a.ts', "import { a } from '@dsh-session-guard/dsh-adapter';\nimport { parseDocument } from 'yaml';\nawait import('@deepseek-ai/dsh-home-paths');\n");
    allowed('packages/session-guard/src/a.ts', "import { x } from './b.ts';\n");
  });
  await t.test('rejects Team, wrong edges, escapes, hidden builtins and computed imports', () => {
    denied('packages/policy/src/a.ts', "import type { X } from '@dsh-session-guard/execution';\n");
    denied('packages/execution/src/a.ts', "import { X } from '@dsh-session-guard/dsh-adapter';\n");
    denied('packages/session-guard/src/a.ts', "import '@dsh-agent-team/policy';\n");
    denied('packages/session-guard/src/a.ts', "import '../../outside.ts';\n");
    denied('packages/session-guard/src/a.ts', "import '@deepseek-ai/dsh-tool-fs-search';\n");
    denied('packages/policy/src/a.ts', "import fs from 'node:fs';\n");
    denied('packages/dsh-adapter/src/a.ts', "const x = require('@dsh-session-guard/policy');\n");
    denied('packages/execution/src/a.ts', "const x = 'p';\nawait import(x);\n");
    denied('packages/unknown/src/a.ts', "export const x = 1;\n");
  });
});
