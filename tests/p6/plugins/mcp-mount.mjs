// P6 test-only Web-profile plugin: mount a number of real stdio MCP servers
// through the host installation's public mcp-client plugin.
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const name = 'p6-mcp-mount'

export async function apply(ctx, config = {}) {
  const logPath = config.log
  const log = entry => { if (logPath) appendFileSync(logPath, JSON.stringify({ at: Date.now(), ...entry }) + '\n') }
  log({ event: 'start', clientPath: config.clientPath, serverPath: config.serverPath, toolCounts: config.toolCounts })
  const count = Number(config.count ?? 0)
  const clientPath = config.clientPath
  const serverPath = config.serverPath
  if (!Number.isSafeInteger(count) || count < 0 || !clientPath || !serverPath) throw new Error('invalid mcp mount config')
  let mcp
  try { mcp = await import(pathToFileURL(clientPath).href) } catch (error) { log({ event: 'import-error', message: String(error) }); throw error }
  for (let index = 0; index < count; index += 1) {
    const serverName = `${config.prefix ?? 'poc'}${index}`
    const options = mcp.Config({
      transport: 'stdio', serverName, command: process.execPath, args: [serverPath, serverName],
      env: {
        P6_MCP_TOOL_COUNT: String(config.toolCounts?.[index] ?? config.toolCount ?? 2),
        ...(config.serverLog === undefined ? {} : { P6_MCP_LOG: config.serverLog }),
      }, cwd: config.cwd,
      toolCallTimeoutMs: 5000, startupTimeoutMs: 5000, closeTimeoutMs: 2000,
      failOnStartupError: false, reconnect: { enabled: false },
    })
    try {
      await ctx.plugin({ name: mcp.name, inject: mcp.inject, apply: mcp.apply }, options)
      log({ event: 'mounted', serverName, count: config.toolCounts?.[index] ?? config.toolCount ?? 2 })
    } catch (error) { log({ event: 'mount-error', serverName, message: String(error) }); throw error }
  }
  await new Promise(resolve => setTimeout(resolve, 1500))
  const tools = ctx.get?.('tools')
  log({ event: 'tools', names: tools?.getAll?.().map(tool => tool.name).filter(name => name.startsWith('mcp__')) ?? [] })
}
