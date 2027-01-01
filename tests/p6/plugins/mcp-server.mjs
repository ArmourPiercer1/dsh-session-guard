// Minimal stdio MCP server for isolated tests. It speaks newline-delimited
// JSON-RPC 2.0 and exposes one echo tool plus a server-specific tool. No
// dependencies and no network listener. An optional P6_MCP_CONTROL JSON file
// lets a test choose a different tool catalog per process or make the next
// start fail; it is test infrastructure only.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'

const label = process.argv[2] ?? 'server'
const requestTools = Number(process.env.P6_MCP_TOOL_COUNT ?? 1)
const log = process.env.P6_MCP_LOG
const controlPath = process.env.P6_MCP_CONTROL
let control = {}
if (controlPath && existsSync(controlPath)) {
  try { control = JSON.parse(readFileSync(controlPath, 'utf8')) } catch { control = {} }
}
const variant = control.variant === 'tools-b' ? 'tools-b' : 'default'
if (log) appendFileSync(log, JSON.stringify({ event: 'start', label, pid: process.pid, variant, fail: control.fail === true }) + '\n')
if (control.fail === true) process.exit(7)
const echoTool = {
  name: 'echo',
  description: `Echo text from ${label}.`,
  inputSchema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } }, required: ['text'] },
}
const labelTool = {
  name: 'label',
  description: `Return the ${label} label.`,
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
}
const freshTool = {
  name: 'fresh',
  description: `Fresh tool added by the reconnected ${label} server.`,
  inputSchema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } }, required: ['text'] },
}
const tools = variant === 'tools-b' ? [
  { ...echoTool, description: `Echo text from ${label} after reconnect (definition changed).` },
  freshTool,
] : [
  echoTool,
  labelTool,
  ...Array.from({ length: Math.max(0, requestTools - 2) }, (_, index) => ({
    name: `extra_${index}`,
    description: `Server ${label} extra ${index}.`,
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  })),
]
function send(message) { process.stdout.write(JSON.stringify(message) + '\n') }
function result(id, value) { send({ jsonrpc: '2.0', id, result: value }) }
function error(id, code, message) { send({ jsonrpc: '2.0', id, error: { code, message } }) }
function respond(message) {
  if (message.method === undefined) return
  if (message.method === 'initialize') {
    if (log) appendFileSync(log, JSON.stringify({ event: 'initialize', label, pid: process.pid, variant }) + '\n')
    result(message.id, {
      protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: label, version: '0.0.1' },
      instructions: `P6 test MCP server ${label}.`,
    })
    return
  }
  if (message.method === 'notifications/initialized' || message.id === undefined) return
  if (message.method === 'ping') { result(message.id, {}); return }
  if (message.method === 'tools/list') {
    if (log) appendFileSync(log, JSON.stringify({ event: 'list', label, count: tools.length, names: tools.map(tool => tool.name) }) + '\n')
    result(message.id, { tools })
    return
  }
  if (message.method === 'tools/call') {
    const name = message.params?.name
    const args = message.params?.arguments ?? {}
    if (log) appendFileSync(log, JSON.stringify({ event: 'call', label, name, args }) + '\n')
    if (name === 'echo') {
      result(message.id, { content: [{ type: 'text', text: `P6_MCP_ECHO:${label}:${String(args.text ?? '')}` }] })
      return
    }
    if (name === 'label') {
      result(message.id, { content: [{ type: 'text', text: `P6_MCP_LABEL:${label}` }] })
      return
    }
    if (name === 'fresh') {
      result(message.id, { content: [{ type: 'text', text: `P6_MCP_FRESH:${label}:${String(args.text ?? '')}` }] })
      return
    }
    if (tools.some(tool => tool.name === name)) {
      result(message.id, { content: [{ type: 'text', text: `P6_MCP_EXTRA:${label}:${name}` }] })
      return
    }
    error(message.id, -32602, `unknown tool ${String(name)}`)
    return
  }
  error(message.id, -32601, `unknown method ${String(message.method)}`)
}
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    try { respond(JSON.parse(line)) } catch (cause) { if (log) appendFileSync(log, JSON.stringify({ event: 'error', label, message: String(cause) }) + '\n') }
  }
})
process.stdin.on('end', () => process.exit(0))
