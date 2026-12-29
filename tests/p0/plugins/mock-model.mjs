// P0 test-only scripted model provider. It implements the public LLM adapter
// contract without importing host packages, so a profile can load it from a
// file URL. Only the model boundary is simulated; the host runs real sessions,
// tools, presets, persistence and approvals.
import { appendFileSync, readFileSync } from 'node:fs'

export const name = 'p0-mock-model'
export const inject = ['llm']

function loadScript(path) {
  const parsed = JSON.parse(readFileSync(path, 'utf8'))
  if (!parsed || !Array.isArray(parsed.responses)) throw new Error('p0 mock script must contain { responses: [] }')
  return parsed
}

function textBlocks(text) {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
  ]
}

export function apply(ctx, config) {
  const provider = config.provider ?? 'guard-mock'
  const scriptPath = config.script ?? process.env.P0_MOCK_SCRIPT
  const logPath = config.log ?? process.env.P0_MOCK_LOG
  if (!scriptPath) throw new Error('p0-mock-model requires a script path')
  const script = loadScript(scriptPath)
  let cursor = 0
  const log = (entry) => {
    if (!logPath) return
    appendFileSync(logPath, JSON.stringify(entry) + '\n')
  }
  const adapter = {
    providerInfo(id) { return { id, name: id } },
    providerRetryPolicy() { return undefined },
    imageRequestPricing() { return undefined },
    imageRequestTarget(_p, _m, image) {
      return { width: image.width, height: image.height, maxImageBytes: image.bytes, imageTargetBytes: image.bytes }
    },
    listModels(id) {
      return Promise.resolve([{ provider: id, id: 'mock-1', name: 'mock-1', context: { contextWindow: 100000 } }])
    },
    resolveModel(id, model) {
      return Promise.resolve({ provider: id, id: model, name: model, context: { contextWindow: 100000 } })
    },
    async prepareCall(id, model, signal) {
      return { model: await this.resolveModel(id, model, signal), stream: (options) => this.stream(options) }
    },
    async *stream(options) {
      const index = cursor++
      const response = script.responses[index]
      const toolNames = (options.tools ?? []).map(tool => tool.name)
      log({
        type: 'request', index, provider: options.provider, model: options.model,
        sessionId: options.sessionId, purpose: options.purpose, toolNames,
        messageCount: (options.messages ?? []).length,
      })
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
        const callId = response.id ?? `p0-call-${index + 1}`
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield {
          type: 'block-end', index: 0,
          block: { type: 'tool-call', id: callId, name: response.tool, arguments: JSON.stringify(response.args ?? {}) },
        }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      throw new Error(`p0 mock response ${index} is neither text nor tool`)
    },
  }
  ctx.effect(() => ctx.llm.registerAdapter([provider], adapter))
}
