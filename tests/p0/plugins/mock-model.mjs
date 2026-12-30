// P0 test-only scripted model provider. It implements the public LLM adapter
// contract without importing host packages, so a profile can load it from a
// file URL. Only the model boundary is simulated; the host runs real sessions,
// tools, presets, persistence and approvals.
//
// A script is { responses: [...] } (A's sequential form) or { rules: [...] }.
// A rule may match an auxiliary purpose or any text contained in the request
// messages; each matching rule keeps its own cursor, and repeatLast reuses its
// last response. A response may delay before streaming; an aborted signal
// ends the attempt without emitting a completion.
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'

export const name = 'p0-mock-model'
export const inject = ['llm']

function loadScript(path) {
  const parsed = JSON.parse(readFileSync(path, 'utf8'))
  if (!parsed || (!Array.isArray(parsed.responses) && !Array.isArray(parsed.rules))) {
    throw new Error('p0 mock script must contain { responses: [] } or { rules: [] }')
  }
  return parsed
}

function textBlocks(text) {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
  ]
}

function messageText(messages) {
  const parts = []
  for (const message of messages ?? []) {
    for (const block of message?.content ?? []) {
      if (block?.type === 'text') parts.push(block.text)
    }
  }
  return parts.join('\n')
}

function lastUserText(messages) {
  const users = (messages ?? []).filter(message => message?.role === 'user')
  const last = users.at(-1)
  if (last === undefined) return ''
  return (last.content ?? []).filter(block => block?.type === 'text').map(block => block.text).join('\n')
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('p0-mock aborted before delay'))
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('p0-mock aborted during delay'))
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

export function apply(ctx, config) {
  const provider = config.provider ?? 'guard-mock'
  const scriptPath = config.script ?? process.env.P0_MOCK_SCRIPT
  const logPath = config.log ?? process.env.P0_MOCK_LOG
  if (!scriptPath) throw new Error('p0-mock-model requires a script path')
  const reload = config.reload === true
  let scriptText = readFileSync(scriptPath, 'utf8')
  let script = JSON.parse(scriptText)
  const refresh = () => {
    if (!reload) return
    const next = readFileSync(scriptPath, 'utf8')
    if (next === scriptText) return
    scriptText = next
    script = JSON.parse(next)
  }
  const contextWindow = Number(script.contextWindow ?? 100000)
  const cursor = new Map()
  const ruleQueueFor = (rule) => {
    if (rule === undefined) return [script.responses ?? [], false]
    if (!cursor.has(rule)) cursor.set(rule, 0)
    return [rule.responses ?? [], rule.repeatLast === true]
  }
  const selectRule = (options) => {
    if (Array.isArray(script.rules)) {
      const text = messageText(options.messages)
      const lastUser = lastUserText(options.messages)
      for (const rule of script.rules) {
        if (rule.purpose !== undefined && options.purpose !== rule.purpose) continue
        if (rule.contains !== undefined && !text.includes(rule.contains)) continue
        if (rule.lastUserContains !== undefined && !lastUser.includes(rule.lastUserContains)) continue
        return rule
      }
    }
    return undefined
  }
  const nextResponse = (rule, options) => {
    const [responses, repeatLast] = ruleQueueFor(rule)
    if (responses.length === 0) return undefined
    if (rule === undefined) {
      const index = cursor.get('default') ?? 0
      cursor.set('default', index + 1)
      return responses[index]
    }
    const index = cursor.get(rule) ?? 0
    cursor.set(rule, index + 1)
    if (index < responses.length) return responses[index]
    return repeatLast ? responses[responses.length - 1] : undefined
  }
  const log = (entry) => {
    if (!logPath) return
    appendFileSync(logPath, JSON.stringify(entry) + '\n')
  }
  const responseArgs = (response, options) => {
    const args = response.args === undefined ? {} : { ...response.args }
    if (response.argsFromPrompt === undefined) return args
    const all = messageText(options.messages)
    for (const [field, spec] of Object.entries(response.argsFromPrompt)) {
      const source = spec.source === 'lastUser' ? lastUserText(options.messages) : all
      const match = new RegExp(spec.pattern, spec.flags ?? '').exec(source)
      if (match === null) throw new Error(`p0 mock could not capture ${field}`)
      args[field] = match[Number(spec.group ?? 1)]
    }
    return args
  }
  const adapter = {
    providerInfo(id) { return { id, name: id } },
    providerRetryPolicy() { return undefined },
    imageRequestPricing() { return undefined },
    imageRequestTarget(_p, _m, image) {
      return { width: image.width, height: image.height, maxImageBytes: image.bytes, imageTargetBytes: image.bytes }
    },
    listModels(id) {
      return Promise.resolve([{ provider: id, id: 'mock-1', name: 'mock-1', context: { contextWindow } }])
    },
    resolveModel(id, model) {
      return Promise.resolve({ provider: id, id: model, name: model, context: { contextWindow } })
    },
    async prepareCall(id, model, signal) {
      return { model: await this.resolveModel(id, model, signal), stream: (options) => this.stream(options) }
    },
    async *stream(options) {
      refresh()
      const rule = selectRule(options)
      const response = nextResponse(rule, options)
      const toolNames = (options.tools ?? []).map(tool => tool.name)
      const toolSchemaText = JSON.stringify(options.tools ?? [])
      const systemMessageText = (options.messages ?? [])
        .filter(message => message?.role === 'system')
        .flatMap(message => (message?.content ?? []).filter(block => block?.type === 'text').map(block => block.text))
        .join('\n')
      const systemFieldText = typeof options.system === 'string' ? options.system : ''
      log({
        type: 'request', provider: options.provider, model: options.model,
        sessionId: options.sessionId, purpose: options.purpose, toolNames,
        rule: Array.isArray(script.rules) ? script.rules.indexOf(rule) : null,
        messageCount: (options.messages ?? []).length,
        hostToolSchemaCount: (options.tools ?? []).length,
        hostToolSchemaBytes: Buffer.byteLength(toolSchemaText, 'utf8'),
        hostToolSchemaSha256: createHash('sha256').update(toolSchemaText).digest('hex'),
        hostMessageBytes: Buffer.byteLength(JSON.stringify(options.messages ?? []), 'utf8'),
        hostSystemMessageBytes: Buffer.byteLength(systemMessageText, 'utf8'),
        hostSystemFieldBytes: Buffer.byteLength(systemFieldText, 'utf8'),
        delayMs: response?.delayMs ?? 0,
      })
      if (response?.delayMs > 0) await sleep(response.delayMs, options.signal)
      if (response === undefined) {
        yield* textBlocks('[p0-mock: script exhausted]')
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      if (typeof response.text === 'string') {
        yield* textBlocks(response.text)
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      if (response.tool) {
        const callId = response.id ?? `p0-call-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield {
          type: 'block-end', index: 0,
          block: { type: 'tool-call', id: callId, name: response.tool, arguments: JSON.stringify(responseArgs(response, options)) },
        }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      throw new Error(`p0 mock response is neither text nor tool`)
    },
  }
  ctx.effect(() => ctx.llm.registerAdapter([provider], adapter))
}
