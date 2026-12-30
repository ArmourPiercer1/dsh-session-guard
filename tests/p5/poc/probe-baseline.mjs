#!/usr/bin/env node
// POC-ONLY / DO NOT MERGE. Baseline: real Guard preset and reader in the
// in-process real host, without a second provider.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildProduct } from '../../../scripts/build.mjs'
import { callTool, createAgent, mountHost, newHome, toolText, toolsOf, trust } from './host.mjs'

const world = newHome('baseline')
const out = {}
try {
  mkdirSync('.artifacts/poc/build', { recursive: true })
  const build = await buildProduct('guard', '.artifacts/poc/build')
  world.guardRoot = build.root
  const { ctx, routes, origin, guard } = await mountHost(world)
  out.guardExports = Object.keys(guard).sort()
  const agent = await createAgent(ctx, world, 'dsh-guard-v040')
  out.sessionId = agent.session.id
  out.toolsBefore = toolsOf(ctx, agent)
  out.trust = await trust(ctx, routes, origin, agent.session.id)
  out.toolsAfter = toolsOf(ctx, agent)
  const read = await callTool(ctx, agent, 'read', { file_path: 'allowed/data.txt' })
  out.read = { isError: read.isError === true, text: toolText(read) }
  const denied = await callTool(ctx, agent, 'read', { file_path: '.dsh-guard/policy.yaml' })
  out.denied = { isError: denied.isError === true, text: toolText(denied) }
  out.guardOwns = guard.activateGuard ? 'exported' : 'not-exported'
  console.log(JSON.stringify(out, null, 2))
  writeFileSync(join(world.root, 'result.json'), JSON.stringify(out, null, 2))
} catch (error) {
  console.error(error?.stack ?? error)
  process.exitCode = 1
} finally {
  // Keep on failure for diagnosis.
  if (process.exitCode !== 1) world.cleanup()
}
