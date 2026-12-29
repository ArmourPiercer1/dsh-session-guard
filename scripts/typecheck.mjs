#!/usr/bin/env node
// Strict type check for the Guard source packages. This is deliberately
// independent of the host's build: host packages remain public peers, and no
// host source tree is needed to check our own types.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

function files(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...files(full))
    else if (entry.isFile() && full.endsWith('.ts')) out.push(full)
  }
  return out
}

const rootNames = ['packages/policy/src', 'packages/execution/src', 'packages/dsh-adapter/src', 'packages/approval/src', 'packages/officer/src', 'packages/session-guard/src']
  .flatMap(dir => files(dir))
const options = {
  strict: true, noEmit: true, allowImportingTsExtensions: true,
  target: ts.ScriptTarget.ES2024,
  module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
  verbatimModuleSyntax: true, types: ['node'], noUncheckedIndexedAccess: true,
  skipLibCheck: true, forceConsistentCasingInFileNames: true,
  noImplicitOverride: true, allowJs: false,
}
const program = ts.createProgram({ rootNames, options })
const problems = ts.getPreEmitDiagnostics(program)
if (problems.length) {
  console.error(ts.formatDiagnosticsWithColorAndContext(problems, {
    getCanonicalFileName: name => name, getCurrentDirectory: () => process.cwd(), getNewLine: () => '\n',
  }))
  process.exitCode = 1
} else {
  console.log(`typecheck ok: ${rootNames.length} source files`)
}
