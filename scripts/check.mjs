import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { violations, packageViolations } from './boundaries.mjs'

const files = new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  { encoding: 'utf8' }).split('\0').filter(Boolean))
const errors = []
const read = file => readFileSync(file, 'utf8')
for (const file of ['AGENTS.md', 'HANDOFF.md', 'README.md', 'docs/forks.md']) {
  if (!files.has(file) || !read(file).trim()) errors.push('Missing ' + file)
}
let count = 0
for (const file of files) {
  if (lstatSync(file).isSymbolicLink()) { errors.push('Unexpected symlink ' + file); continue }
  if (/\.[cm]?[jt]sx?$/.test(file) && !/^(scripts|tests|src|packages)\//.test(file))
    errors.push('Unclassified code ' + file)
  if (file.startsWith('src/')) {
    if (!/\.tsx?$/.test(file)) errors.push('Unclassified source ' + file)
    else { count++; errors.push(...violations(file, read(file))) }
  }
  if (file.startsWith('packages/') && /\.[cm]?[jt]sx?$/.test(file)) {
    if (!/\.ts$/.test(file)) errors.push('Unclassified package source ' + file)
    else { count++; errors.push(...packageViolations(file, read(file))) }
  }
  if (file.endsWith('.md')) {
    for (const [, link] of read(file).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(https?:|#)/.test(link)) continue
      const path = posix.join(posix.dirname(file), link.split('#')[0])
      if (!files.has(path)) errors.push(file + ': missing ' + path)
    }
  }
}
const pkg = JSON.parse(read('package.json'))
for (const key of ['dependencies', 'optionalDependencies', 'devDependencies', 'peerDependencies']) {
  for (const [name, value] of Object.entries(pkg[key] ?? {})) {
    if (/dsh-agent-team/i.test(name + ' ' + value) || /^(file|workspace|link):/.test(value))
      errors.push('Repository-dependent package ' + name)
  }
}
for (const key of ['preinstall','install','postinstall','prepare'])
  if (pkg.scripts?.[key]) errors.push('Unexpected installation hook ' + key)
if (pkg.version === '0.0.0' && (!pkg.private || pkg.dsh || pkg.exports || pkg.main))
  errors.push('Bootstrap must not advertise an installable plugin')
if (errors.length) throw Error(errors.join('\n'))
console.log('Checked ' + count + ' runtime sources. Engineering checks only. No release authorization.')
