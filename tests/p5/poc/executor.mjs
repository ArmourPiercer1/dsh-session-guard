#!/usr/bin/env node
// POC-ONLY / DO NOT MERGE. Tests whether a second isolated fs provider is
// admitted beside Guard and whether its tool can execute outside Guard.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildProduct } from '../../../scripts/build.mjs'
import { callTool, createAgent, mountHost, newHome, toolText, trust } from './host.mjs'

const checks = []
const check = (id, ok, detail = '') => {
  const item = { id, ok: ok === true, detail: String(detail).slice(0, 900) }
  checks.push(item); console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${id}${item.detail ? ` — ${item.detail}` : ''}`)
}
mkdirSync('.artifacts/poc/build', { recursive: true })
const build = await buildProduct('guard', '.artifacts/poc/build')
const world = newHome('executor')
world.guardRoot = build.root
const url = name => pathToFileURL(join(process.cwd(), 'tests', 'p5', 'poc', name)).href
const result = { checks }
try {
  const guardConfig = {
    pocDual: {
      id: 'poc-dual', name: 'PoC second executor',
      plugins: [{
        id: 'poc-executor-group', name: 'cordis:group', group: true,
        isolate: { fs: true, managedBinding: true },
        config: [{ id: 'poc-executor', name: url('team-executor.mjs') }],
      }],
      tools: ['team_exec'],
    },
  }
  const { ctx, routes, origin } = await mountHost(world, { guardConfig, preset: 'poc-dual' })
  const agent = await createAgent(ctx, world, 'poc-dual')
  try {
    await trust(ctx, routes, origin, agent.session.id)
    const exec = await callTool(ctx, agent, 'team_exec', {})
    result.exec = { isError: exec.isError === true, text: toolText(exec) }
    check('second-isolated-executor-admitted', true, 'trust succeeded')
    check('second-executor-uses-own-fs', exec.isError !== true && toolText(exec) === 'second-execution-accessor', toolText(exec))
    const read = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
    check('guard-own-read-still-works', read.isError !== true, toolText(read))
  } catch (error) {
    result.error = error?.message ?? String(error)
    check('second-isolated-executor-refused', /managed|binding|fs|preset/i.test(result.error), result.error)
  }
} catch (error) {
  result.mountError = error?.message ?? String(error)
  check('second-isolated-executor-mount-refused', /isolate|fs|service|preset/i.test(result.mountError), result.mountError)
} finally {
  world.cleanup()
}
writeFileSync(join('.artifacts', 'poc', 'executor-result.json'), JSON.stringify(result, null, 2) + '\n')
console.log(JSON.stringify({ outcome: checks.every(item => item.ok) ? 'observed' : 'unexpected', checks }, null, 2))
if (checks.some(item => !item.ok)) process.exitCode = 1
