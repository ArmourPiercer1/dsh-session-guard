import { posix } from 'node:path'
import { isBuiltin } from 'node:module'
import ts from 'typescript'

// Direct dependencies only. The composition root wires interfaces together.
const layers = new Map(Object.entries({
  contract: [],
  policy: ['contract'],
  execution: ['contract', 'policy'],
  adapter: ['contract', 'policy', 'execution'],
  approval: ['contract', 'policy'],
  officer: ['contract', 'adapter'],
  service: ['contract', 'policy', 'execution', 'adapter', 'approval', 'officer'],
  ui: ['contract'],
}))

// Add individual public exports only after testing the pinned host.
const peers = {
  policy: new Set(['node:crypto']),
  adapter: new Set(['@deepseek-ai/dsh-home-paths', '@deepseek-ai/dsh-tool-fs-search',
    '@deepseek-ai/dsh-scope', '@deepseek-ai/dsh-skill', '@deepseek-ai/dsh-tool-skill']),
  ui: new Set(['@deepseek-ai/dsh-client-ui-slots/client', '@deepseek-ai/dsh-client-ui-sidebar-right/client']),
  service: new Set(['yaml']),
}

const packages = new Map(Object.entries({
  policy: { uses: [] },
  execution: { uses: ['policy'] },
  'dsh-adapter': { uses: ['policy', 'execution', 'approval'] },
  approval: { uses: [] },
  officer: { uses: ['dsh-adapter'] },
  'session-guard': { uses: ['policy', 'execution', 'dsh-adapter', 'approval', 'officer'] },
}))
const packageBuiltins = new Map(Object.entries({
  policy: new Set(['node:crypto']),
  execution: 'all',
  'dsh-adapter': 'all',
  approval: 'all',
  officer: 'all',
  'session-guard': 'all',
}))
const packagePeers = new Map(Object.entries({
  policy: new Set(),
  execution: new Set(),
  'dsh-adapter': new Set(),
  approval: new Set(),
  officer: new Set(),
  'session-guard': new Set(['yaml', '@deepseek-ai/dsh-home-paths']),
}))

export function packageViolations(file, text) {
  const errors = []
  const match = /^packages\/([^/]+)\/src\/(.+)$/.exec(file)
  if (!match || !packages.has(match[1]) || !file.endsWith('.ts') || posix.normalize(file) !== file)
    return [file + ': unknown package source']
  const pkg = match[1], allowedPackages = packages.get(pkg).uses, peers = packagePeers.get(pkg), builtins = packageBuiltins.get(pkg)
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  if (ast.parseDiagnostics.length) errors.push(file + ': invalid syntax')
  const report = (node, reason) => {
    const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast))
    errors.push(file + ':' + (line + 1) + ': ' + reason)
  }
  function check(node, spec) {
    if (!spec || !ts.isStringLiteral(spec)) return report(node, 'computed import')
    const id = spec.text
    if (/^\.\.?\//.test(id)) {
      const target = posix.normalize(posix.join(posix.dirname(file), id))
      if (target.startsWith(`packages/${pkg}/src/`) && target.endsWith('.ts') && !/[\\%?#]/.test(id)) return
      report(node, 'disallowed relative dependency ' + id)
      return
    }
    if (id.startsWith('node:') && isBuiltin(id) && (builtins === 'all' || builtins.has(id))) return
    if (id.startsWith('@dsh-session-guard/')) {
      const dependency = id.slice('@dsh-session-guard/'.length)
      if (dependency === pkg || allowedPackages.includes(dependency)) return
      report(node, 'disallowed package dependency ' + id)
      return
    }
    if (peers.has(id)) return
    report(node, 'disallowed dependency ' + id)
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier))
      check(node, node.moduleSpecifier)
    if (ts.isImportTypeNode(node)) check(node, node.argument.literal)
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      check(node, node.arguments[0])
    if (ts.isImportEqualsDeclaration(node) || (ts.isIdentifier(node) && node.text === 'require'))
      report(node, 'use explicit ESM imports')
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return errors
}

export function violations(file, text) {
  const errors = []
  const layer = file.split('/')[1]
  if (!file.startsWith('src/') || !layers.has(layer) || posix.normalize(file) !== file)
    return [file + ': unknown layer']
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  if (ast.parseDiagnostics.length) errors.push(file + ': invalid syntax')
  const report = (node, reason) => {
    const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast))
    errors.push(file + ':' + (line + 1) + ': ' + reason)
  }
  function check(node, spec) {
    if (!spec || !ts.isStringLiteral(spec)) return report(node, 'computed import')
    const id = spec.text
    if (/^\.\.?\//.test(id)) {
      const target = posix.join(posix.dirname(file), id)
      const [root, dependency] = target.split('/')
      if (root === 'src' && !/[\\%?#]/.test(id) && /\.tsx?$/.test(target)
        && (dependency === layer || layers.get(layer).includes(dependency))) return
    } else if (id.startsWith('node:') && isBuiltin(id)
      && !['policy', 'contract', 'ui'].includes(layer)) return
    else if (peers[layer]?.has(id)) return
    report(node, 'disallowed dependency ' + id)
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier))
      check(node, node.moduleSpecifier)
    if (ts.isImportTypeNode(node)) check(node, node.argument.literal)
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      check(node, node.arguments[0])
    if (ts.isImportEqualsDeclaration(node) || (ts.isIdentifier(node) && node.text === 'require'))
      report(node, 'use explicit ESM imports')
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return errors
}
